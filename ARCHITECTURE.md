# Architecture

This is the deep dive behind the [README](README.md). The README says what the system does and how to run it; this document explains how it is built, why each piece is where it is, and which mechanism guarantees each behaviour. File references point at the code that implements each claim.

**Contents**

1. [System overview](#1-system-overview)
2. [Where state lives](#2-where-state-lives)
3. [Workspaces and dependencies](#3-workspaces-and-dependencies)
4. [Data model](#4-data-model)
5. [Version lifecycle](#5-version-lifecycle)
6. [The extraction pipeline](#6-the-extraction-pipeline)
7. [Concurrency control](#7-concurrency-control)
8. [Failure handling and recovery](#8-failure-handling-and-recovery)
9. [Evidence and hallucination defence](#9-evidence-and-hallucination-defence)
10. [Re-extraction and carry-over](#10-re-extraction-and-carry-over)
11. [Reviews](#11-reviews)
12. [Web app](#12-web-app)
13. [Configuration](#13-configuration)
14. [Observability](#14-observability)
15. [Build and runtime](#15-build-and-runtime)
16. [How it is tested](#16-how-it-is-tested)
17. [Trade-offs and known limits](#17-trade-offs-and-known-limits)

---

## 1. System overview

```mermaid
flowchart LR
  browser["Browser"]
  subgraph web["web · Next.js"]
    ui["Review UI"]
    proxy["/api/* proxy route"]
  end
  subgraph api["api · Express"]
    routes["HTTP routes"]
  end
  subgraph worker["worker · BullMQ consumer"]
    proc["processor"]
    rec["reconciler · every 15 s"]
  end
  pg[("Postgres<br/>system of record")]
  redis[("Redis<br/>job signals only")]
  s3[("MinIO / S3<br/>PDF bytes")]
  llm["LLM provider"]

  browser --> ui
  ui --> proxy --> routes
  routes -- "read / write state" --> pg
  routes -- "put PDF" --> s3
  routes -. "enqueue {versionId}" .-> redis
  redis -. "job" .-> proc
  proc -- "claim, heartbeat, commit" --> pg
  proc -- "get PDF" --> s3
  proc -- "prompt" --> llm
  rec -- "reap leases, find queued" --> pg
  rec -. "re-enqueue" .-> redis
```

Three processes do the work:

- **`web`** renders the review UI and forwards `/api/*` to the API at request time.
- **`api`** handles uploads, reads, reviews and retries. It never calls the LLM and never waits on one.
- **`worker`** is the only process that parses PDFs or calls the LLM, and the only one that moves a version out of `queued`.

Dotted arrows are the only traffic through Redis. Everything else goes through Postgres.

## 2. Where state lives

The one rule that shapes everything else: **Postgres is the only source of truth. Redis carries a hint, "look at version X now", and nothing else.**

| Store                    | Holds                                                                                                                                        | If it is lost                                                                           |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Postgres                 | Documents, versions and their status, claims and leases, parsed text, values, reviews, every extraction run with its prompt and raw response | Data loss: this is the store to back up                                                 |
| MinIO / S3               | PDF bytes, keyed `documents/{documentId}/{versionId}.pdf`                                                                                    | Re-extraction of affected versions fails visibly; text already parsed stays in Postgres |
| Redis                    | BullMQ jobs whose payload is only `{ versionId }`                                                                                            | Nothing. The reconciler rebuilds the job list from Postgres within one 15 s cycle       |
| Browser (TanStack Query) | A cache of API responses                                                                                                                     | Refetched                                                                               |

A job carries no state the worker trusts. It doesn't carry the attempt, the document type or the file location: the worker reads all of that from Postgres when it claims. So a stale, duplicated or replayed job can at worst cause a no-op claim attempt.

Redis does run with `--appendonly yes --maxmemory-policy noeviction` (`docker-compose.yml`), so it rarely loses jobs in practice, but correctness never depends on that.

## 3. Workspaces and dependencies

```mermaid
flowchart TD
  contracts["packages/contracts<br/>fields, API types, zod schemas, queue constants"]
  extraction["packages/extraction<br/>pure: PDF text, LLM call, evidence, normalize, compare"]
  db["packages/db<br/>Prisma schema, migrations, client"]
  apiApp["apps/api"]
  workerApp["apps/worker"]
  webApp["apps/web"]

  extraction --> contracts
  apiApp --> contracts
  apiApp --> db
  apiApp --> extraction
  workerApp --> contracts
  workerApp --> db
  workerApp --> extraction
  webApp --> contracts
```

- **`contracts` is the shared vocabulary.** Field definitions per document type, HTTP DTOs, request schemas, and the queue's name, job id format and job options. A change there breaks the compile of every side that disagrees.
- **`extraction` has no I/O dependencies:** no database, Redis or S3 client. It takes text and configuration and returns values, which is why the riskiest logic has the most tests and they run in milliseconds. The API imports it for one thing: `normalizeValue`, so a correction is normalized by exactly the rules the extractor uses.
- **The web app depends only on `contracts`.** It talks to the API over HTTP like any other client.

## 4. Data model

```mermaid
erDiagram
  Document ||--|{ DocumentVersion : has
  DocumentVersion ||--o{ ExtractionRun : "one per attempt"
  DocumentVersion ||--o{ ExtractedValue : "one per field"
  ExtractionRun ||--o{ ExtractedValue : produced
  ExtractedValue ||--o{ Review : "append-only"
  DocumentVersion |o--o| DocumentVersion : "supersededBy"
  DocumentVersion }o--o| DocumentVersion : "baseVersion"
  ExtractedValue }o--o| ExtractedValue : "previousValue"
  Review }o--o| Review : "carriedFrom"
```

Schema: `packages/db/prisma/schema.prisma`. Migrations: `packages/db/prisma/migrations/`.

**What each table is for**

- **`Document`**: identity and type. Everything that changes lives on versions.
- **`DocumentVersion`**: the unit of extraction. It holds:
  - the status;
  - the S3 key, sha256 and size;
  - **its own parsed text**;
  - the claim fields `attempts`, `attemptsAtLastRetry` and `leaseExpiresAt`;
  - `enqueuedAt`;
  - two links: `supersededBy`, the newer version that replaced it, and `baseVersion`, what it was compared against.
- **`ExtractionRun`**: one row per claimed attempt, with its worker id, provider, model, prompt, raw response, error and outcome (`running · succeeded · failed · abandoned`). This is the debug log, and it is never deleted.
- **`ExtractedValue`**: the LLM's validated output for one field of one version, **never updated after insert**. A gap is a row with `isGap = true` and a reason. `changeKind` and `previousValueId` record the comparison with the base version.
- **`Review`**: an approval or a correction, **append-only**. `origin` is `manual` or `carried_over`, and a carried review names the review it copied. `seq` (a database sequence) defines "latest".

**Invariants, and what enforces each one**

| Invariant                                                                     | Enforced by                                                            |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| A version has at most one value per field                                     | `UNIQUE (versionId, field)`                                            |
| Version numbers are unique per document                                       | `UNIQUE (documentId, number)`, numbers allocated under a document lock |
| A run number is unique per version                                            | `UNIQUE (versionId, attempt)`                                          |
| A version is `extracting` exactly when it has a lease                         | `CHECK document_versions_lease_check`                                  |
| The retry baseline never exceeds the attempt count                            | `CHECK document_versions_retry_baseline_check`                         |
| A gap has a reason and nothing else; a value has both forms and valid offsets | `CHECK extracted_values_shape_check`                                   |
| A correction carries its value; an approval carries none                      | `CHECK reviews_action_shape_check`                                     |
| A carried-over review names its source, and a manual one doesn't              | `CHECK reviews_carry_source_check`                                     |
| Only the current, extracted version can be reviewed                           | API check under the document lock (`routes/values.ts`)                 |
| Values and reviews are never updated or deleted                               | Code convention: no code path issues an update or delete on them       |

The lease check matters more than it looks. The reconciler finds stuck work by querying for `status = 'extracting' AND leaseExpiresAt < now`, so a version that was `extracting` with no lease would be invisible to it forever. The database refuses to store that state.

## 5. Version lifecycle

```mermaid
stateDiagram-v2
  [*] --> queued : upload (API)
  queued --> extracting : claim (worker)
  extracting --> extracted : commit (worker)
  extracting --> failed : parse, LLM or config error (worker)
  extracting --> queued : lease expired with attempts left (reconciler), or graceful shutdown (worker)
  extracting --> failed : lease expired, no attempts left (reconciler)
  queued --> failed : attempt budget already spent (worker)
  failed --> queued : Retry (API)
  queued --> superseded : newer version uploaded (API)
  extracting --> superseded : newer version uploaded (API)
  extracted --> [*]
  superseded --> [*]
```

- `extracted` and `superseded` are final. A successful extraction is never re-run; fixing one means uploading a new version.
- **Retry** is the only way out of `failed`. It sets `attemptsAtLastRetry = attempts`, which restores the full budget of 3 attempts without renumbering runs.
- The document's status shown in the list is its **current version's** status, where current means the highest version number.

## 6. The extraction pipeline

```mermaid
sequenceDiagram
  autonumber
  participant U as Browser
  participant A as API
  participant S as MinIO
  participant P as Postgres
  participant R as Redis
  participant W as Worker
  participant L as LLM

  U->>A: POST /documents (PDF)
  A->>S: put PDF bytes
  A->>P: tx: create Document + Version (queued)
  A-->>R: add job {versionId}, id versionId__1 (best effort, 2 s cap)
  A->>U: 201 queued (~100 ms)
  R-->>W: job
  W->>P: CAS queued→extracting, attempts+1, lease 30 s
  W->>P: insert ExtractionRun (running)
  loop every 10 s while working
    W->>P: renew lease if still owned
  end
  W->>S: get PDF (first attempt only)
  W->>P: store parsedText (if still owned)
  W->>L: structured-output prompt, temperature 0
  L-->>W: one entry per field
  W->>W: validate evidence + normalize → values or gaps
  W->>P: tx: lock version row, re-check owner, insert values,<br/>carry reviews, run=succeeded, version=extracted
```

**Step by step** (`apps/api/src/routes/documents.ts`, `apps/worker/src/processor.ts`):

1. **Bytes before rows.** The PDF is written to S3 before the transaction that creates the version, so a committed version always points at an object that exists. If the transaction fails, an unreferenced object is left behind, which is harmless.
2. **Enqueue after commit, best effort.** The push to Redis happens after the transaction commits. It is capped at 2 s and its failure is logged, not returned to the user. A version left `queued` with no job is picked up by the reconciler. Measured upload latency is about 80–130 ms.
3. **Claim by compare-and-set.** The worker reads the version and issues `UPDATE … WHERE id, status = 'queued', attempts, attemptsAtLastRetry` all equal what it read. Only one claimant can match. Zero rows means another worker claimed it, it was superseded or retried, or the job was stale, and the job is acknowledged and dropped.
4. **Ownership token.** From then on, every write the worker makes carries `status = 'extracting' AND attempts = <my attempt>`. If the reconciler reclaims the version, or an upload supersedes it, the token stops matching and the worker's writes do nothing.
5. **Parse once.** The parsed text is stored before the LLM call, so a failed LLM call keeps the text for debugging and retries skip parsing.
6. **LLM call.** One structured-output request. The schema has one required key per field, so a response that passes the schema is complete by construction (`packages/extraction/src/extract.ts`).
7. **Validate.** Every field goes through the evidence and normalization checks in [section 9](#9-evidence-and-hallucination-defence). Anything that fails becomes a gap with a reason; nothing is dropped and nothing is guessed.
8. **Commit.** One transaction:
   - locks the version row with `SELECT … FOR UPDATE`;
   - re-checks the ownership token;
   - finds the base version;
   - inserts all values and any carried-over reviews;
   - marks the run `succeeded` with its prompt and raw response;
   - sets the version to `extracted`.

## 7. Concurrency control

### Who can write a version, and how they coordinate

| Actor                    | Writes                                         | Guard                                                                                |
| ------------------------ | ---------------------------------------------- | ------------------------------------------------------------------------------------ |
| API upload of version N  | creates N; supersedes older in-flight versions | Document row lock (`SELECT … FROM documents FOR UPDATE`) for numbering and supersede |
| API retry                | `failed → queued`                              | Document row lock; only if the current version is `failed`                           |
| API review               | inserts a review                               | Document row lock; only on the current, extracted version                            |
| Worker claim             | `queued → extracting`                          | Compare-and-set on the row as read                                                   |
| Worker heartbeat / parse | lease, `parsedText`                            | Ownership token                                                                      |
| Worker commit            | values, reviews, `→ extracted`                 | Version row lock plus ownership token                                                |
| Worker failure / release | `→ failed` / `→ queued`                        | Ownership token                                                                      |
| Reconciler               | `extracting → queued/failed`                   | Compare-and-set including `leaseExpiresAt < now` (a fresh heartbeat wins)            |

### Why there's no deadlock

The API always locks the **document** row, and its supersede then updates version rows. The worker's commit locks only the **version** row and never the document row. Lock acquisition therefore always runs document → version, never the other way, so the two can't wait on each other.

### The supersede race

Suppose a newer version arrives while version N−1's LLM call is still running:

- The upload sets N−1 to `superseded` under the document lock.
- N−1's next heartbeat matches zero rows, so the worker aborts and records the run as `abandoned`.
- If the worker reaches its commit before the next heartbeat, the commit's row lock waits for the upload transaction. The re-check then sees `superseded` and writes nothing.

Either way no values are written for a superseded version. This was tested live: a superseded version ends with zero values.

### Why carry-over can't race a reviewer

Carry-over copies the base version's latest reviews at commit time, without a document lock. That is safe because creating version N (under the document lock) makes every older version read-only: the review endpoint only accepts the highest version number. So from the moment N exists, nobody can add a review to the base, and the snapshot the commit reads can't change underneath it.

### Three independent guards against duplicate values

1. The claim's compare-and-set: only one worker owns an attempt.
2. The commit's re-check under the row lock: only the owner of the current attempt commits.
3. `UNIQUE (versionId, field)`. If inserts were ever skipped as duplicates, the commit throws and rolls back rather than committing a partial set.

### Concurrent uploads

Version numbers are computed as `max + 1` under the document lock, so two simultaneous uploads become N and N+1, and N is superseded. The API integration tests cover this.

## 8. Failure handling and recovery

**Timing** (`apps/worker/src/config.ts`): lease 30 s, heartbeat 10 s, reconcile every 15 s (and at worker start), 3 attempts per budget.

| What happens                                   | Mechanism                                                                                                                                                        | Measured outcome on this build                                        |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Worker `kill -9` mid-extraction                | No more heartbeats, so the lease expires. The next reconcile sets the version back to `queued`, marks the run `abandoned` ("lease expired") and re-enqueues.     | Extracted after 38 s with 5/5 values; runs `1:abandoned, 2:succeeded` |
| `docker compose restart`                       | As above. The worker's graceful hand-back also runs, but usually can't write because Postgres is stopping at the same moment.                                    | Extracted after 36 s                                                  |
| Worker restart alone (SIGTERM)                 | Stops fetching jobs, aborts in-flight work, hands each claim back (`→ queued`) and re-enqueues it at once. Forced exit after 10 s.                               | Resumes in about 9 s                                                  |
| Redis `FLUSHALL` + restart                     | No state lived in Redis. Queued versions are re-enqueued by the next reconcile; in-flight ones recover through lease expiry.                                     | Extracted after 37 s; every existing value, review and run intact     |
| Redis flushed while a job exists only in Redis | The version is still `queued` in Postgres, so the reconciler re-enqueues it.                                                                                     | Extracted                                                             |
| Redis down during an upload                    | The enqueue times out after 2 s; the upload still returns 201 `queued`.                                                                                          | Covered by an API integration test                                    |
| Postgres down                                  | Nothing can be claimed or committed; jobs that throw are logged. Once Postgres is back, leases expire and versions are retried.                                  | Tested earlier with Postgres `kill -9`: recovered in about 36 s       |
| Unreadable PDF / LLM error / no LLM config     | Caught per stage (`storage`, `parse`, `extract`) and turned into `failed` with a readable reason. The run keeps the technical error and the prompt.              | "PDF could not be parsed: …", "LLM request failed: Unauthorized"      |
| Crashing repeatedly                            | Each claim spends one attempt. After 3, the reconciler or the next claim marks the version `failed` ("interrupted 3 times"), so a poison document stops looping. | Covered by worker integration tests                                   |

**Worst-case recovery time after a crash** is roughly 20–45 s. The lease expires 20–30 s after the crash, depending on when the last heartbeat landed, and the next reconcile pass follows within 15 s. The re-queue and re-enqueue happen in the same pass, so a free worker starts straight away.

**What "failure is a state" means in the code.** Only infrastructure errors, such as Postgres being unreachable, escape the processor as exceptions. The lease and the reconciler recover those. Everything expected becomes a row.

## 9. Evidence and hallucination defence

The prompt (`packages/extraction/src/prompt.ts`) asks, for every field, for:

- `found`;
- the value exactly as written;
- the **complete labelled line** as evidence, e.g. `Total Due: $5,230.29`;
- a reason when the field isn't found.

It forbids inferring or calculating values and runs at temperature 0. The output schema deliberately has no nullable members. Providers' strict structured-output modes cap the number of union-typed parameters (Anthropic allows 16), and three nullable strings per field went over it at six fields.

Each field passes these checks in order; the first failure becomes the gap reason (`validateField` in `extract.ts`):

1. `found` is true and the value isn't empty; otherwise the model's reason, or "Not found in document".
2. An evidence quote is present.
3. **The quote appears verbatim in this version's parsed text.** Only whitespace is collapsed first, since PDF extraction changes spacing; case and punctuation must match (`evidence.ts`).
4. The value appears inside its own quote, which stops a real quote being paired with an invented value.
5. The value normalizes to its field type: ISO date, `{ amount, currency }` with the amount as a decimal string, or a number.

For a value that passes, the stored quote is **sliced from the document text** at the matched offsets rather than copied from the model's output, so the highlight in the UI always lines up with the text. A database check over every stored value confirmed that all quotes appear in their own version's text and every offset points at its quote.

## 10. Re-extraction and carry-over

**Base version.** At commit, the base is the newest version with a lower number whose status is `extracted`. Superseded and failed versions are skipped, so a version that never ran can't become a base.

**The comparison** (`packages/extraction/src/carryover.ts`):

| Base    | New   | Result                                                                                      |
| ------- | ----- | ------------------------------------------------------------------------------------------- |
| missing | any   | `new`                                                                                       |
| gap     | gap   | `unchanged` if the reasons are equal, else `changed`                                        |
| gap     | value | `changed`                                                                                   |
| value   | gap   | `changed`                                                                                   |
| value   | value | `unchanged` if the collapsed quotes **and** the normalized values are equal, else `changed` |

Position in the document is deliberately ignored, so text moving around in a revision doesn't force a re-review. Comparing the whole labelled line, not just the value, means an edit to the cited line forces a re-review even when the value itself didn't change. It also keeps repeated values apart: `2025-09-14` appears twice in the revised invoice, but `Issue Date: 2025-09-14` only once.

**Carrying a review over.** An `unchanged` value whose base value has a latest review gets a copy of that review (approval or correction, with its note), with `origin = carried_over` and `carriedFromReviewId` pointing at the source. A `changed` value starts with no review and links to its previous value, so the UI can show the old value and its review side by side. Nothing from earlier versions is modified.

**Verified on this build with the fixtures.** On a fresh copy of the invoice, vendor name was corrected and the other four fields approved, then the revised invoice was uploaded. Due date and total came back `pending`, each with its previous value and review. Invoice number and issue date carried over as approvals, and vendor name carried over as a correction.

## 11. Reviews

- **Corrections live beside the LLM value, not over it.** The effective value is the latest review's correction if the latest review is a correction; otherwise it is the LLM's value (`apps/api/src/dto.ts`).
- **"Latest" means the highest `seq`, never a timestamp.** `now()` in Postgres is the transaction start time, which can come before the document lock was acquired, and millisecond timestamps can tie. The API and the worker both order by `seq`, so they always agree on which review is current.
- **Corrections are normalized with the extractor's own rules**, so a correction that can't be normalized is rejected with 400 and a reason.
- **Only the current, extracted version is reviewable.** Older versions return 409 `version_not_reviewable`. That keeps carry-over's base stable ([section 7](#why-carry-over-cant-race-a-reviewer)).
- **Progress buckets don't overlap:** `pending`, `approved`, `corrected` and `carried_over`, decided by the latest review's action and origin. Gaps are counted separately as well.

## 12. Web app

- **Proxy, not CORS.** The browser only talks to the Next.js server. `app/api/[...path]/route.ts` forwards to `API_INTERNAL_URL`, which is read at request time, so one image works against any API address, and multipart uploads stream through without being buffered. If the API is down, the proxy returns a 502 with a structured error.
- **Polling only while something is moving.** TanStack Query polls every 2 s, but only while a visible document or version is `queued` or `extracting`, and stops otherwise (`lib/queries.ts`). Status changes a handful of times per document over a few seconds, so server-sent events would add connection handling for no visible gain.
- **A failed background refresh keeps the page.** The full-page error only appears when there's no cached data, so an open correction isn't lost to a transient refetch error.
- **The review workbench.** Values sit on the left, grouped so that anything needing attention comes first. The version's own parsed text sits on the right, with every quote underlined and the selected one highlighted and scrolled into view inside its pane. On wide screens the page is exactly one viewport tall: the values column scrolls and the text pane stays fixed. After a review, the next pending value below is selected, unless the reviewer has already moved focus elsewhere.

## 13. Configuration

| Variable                                   | Default                 | Used by           | Purpose                                                                            |
| ------------------------------------------ | ----------------------- | ----------------- | ---------------------------------------------------------------------------------- |
| `LLM_PROVIDER`                             | —                       | worker            | `anthropic`, `openai`, `openai-compatible` or `mock`                               |
| `LLM_MODEL`, `LLM_API_KEY`, `LLM_BASE_URL` | —                       | worker            | Model and credentials; a missing value fails the version with "LLM not configured" |
| `LEASE_MS`                                 | 30000                   | worker            | Claim lease length                                                                 |
| `HEARTBEAT_MS`                             | 10000                   | worker            | Lease renewal interval; must be below `LEASE_MS`                                   |
| `RECONCILE_INTERVAL_MS`                    | 15000                   | worker            | Reconciler period                                                                  |
| `MAX_ATTEMPTS`                             | 3                       | worker            | Attempts per budget (Retry restores it)                                            |
| `WORKER_CONCURRENCY`                       | 2                       | worker            | Jobs processed in parallel per worker                                              |
| `DATABASE_URL`, `REDIS_URL`, `S3_*`        | compose                 | api, worker, seed | Infrastructure                                                                     |
| `API_INTERNAL_URL`                         | `http://localhost:4000` | web               | Where the proxy forwards to                                                        |

## 14. Observability

- **Structured logs (pino), one event per state change.** Events include `extraction_claimed`, `extraction_finished` (with outcome, attempt and duration), `lease_expired_requeued`, `lease_expired_failed`, `heartbeat_failed`, `enqueue_failed`, `reconcile_finished` and `worker_stopping`. Each line carries the `versionId`, `workerId` and job id.
- **`ExtractionRun` is the audit trail.** Every attempt has a row, including abandoned and failed ones, with the exact prompt and raw response. Answering "why is this value a gap?" or "why did this version fail?" is a query, not a log search.
- **Health:** `GET /healthz` checks the database; compose uses it to gate the web container.

## 15. Build and runtime

**Turborepo pipeline** (`turbo.json`):

- `db:generate` runs before anything that imports the Prisma client.
- `build`, `typecheck`, `lint` and `test` run in dependency order.
- `test:integration` is never cached and declares the infrastructure variables it reads.

**docker compose** start order:

```mermaid
flowchart LR
  pg[postgres] --> migrate
  migrate --> seed
  migrate --> api
  migrate --> worker
  redis --> seed
  redis --> worker
  minio --> seed
  minio --> api
  minio --> worker
  api -- healthy --> web
```

- `migrate` applies Prisma migrations and exits.
- `seed` loads version 1 of each fixture and exits. It is idempotent because documents keep their manifest ids, so re-running it skips what already exists.
- The API, worker, migrate and seed services share one image. The web app ships Next's standalone output.
- Long-running services restart `unless-stopped`.

## 16. How it is tested

Tests are aimed at what is most likely to break:

| Risk                                        | Tests                                                                                                                                                   |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The LLM invents or paraphrases evidence     | `packages/extraction`: invented quotes, a value missing from its own quote, null values, `found=false`, normalization failures — each must become a gap |
| Matching and offsets drift with PDF spacing | `evidence.test.ts`, plus the real sample PDFs                                                                                                           |
| Carry-over flags the wrong fields           | Unit tests, including the revised invoice changing exactly two fields; worker integration tests that carry corrections over                             |
| Duplicate or concurrent runs                | Worker integration: concurrent claims, stale jobs, supersede during extraction                                                                          |
| Crash and Redis-loss recovery               | Worker integration tests that SIGKILL a real worker process, run `FLUSHALL` and do graceful stops                                                       |
| API contract and validation                 | API integration: upload validation, Redis down during upload, concurrent version numbering, retry rules, review rules, progress                         |
| UI logic                                    | Web unit tests for value formatting, grouping and ordering, progress text, relative times and highlight splitting                                       |

Current totals: 187 unit tests and 57 integration tests (`pnpm turbo test`, `pnpm turbo test:integration`). Every behaviour the brief lists was also exercised live against the full compose stack with a real LLM.

## 17. Trade-offs and known limits

| Decision                                              | Benefit                                                                 | Cost                                                                                                                        |
| ----------------------------------------------------- | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Postgres owns all state; Redis only signals           | A Redis flush or crash loses nothing; recovery is a single query        | Up to one reconcile interval (15 s) of extra delay when a push to Redis is missed                                           |
| Leases instead of trusting process exit               | Correct even for `kill -9`, network partitions or a hung worker         | A crashed extraction waits for the lease to expire, so it shows "Extracting" for about 20–45 s                              |
| Attempt budget in Postgres, BullMQ retries off        | One source of truth for attempts; poison documents stop after 3         | A clean shutdown still spends an attempt (planned fix: refund on voluntary release)                                         |
| Supersede in-flight versions                          | The newest PDF always wins; no LLM spend on versions nobody will review | An LLM call already in flight runs to completion and its result is discarded (planned fix: pass an abort signal to the SDK) |
| Append-only values and reviews                        | Full audit trail; carry-over and history come for free                  | Tables only grow                                                                                                            |
| Store parsed text per version                         | Review and evidence for version N never depend on re-parsing            | Text lives in Postgres; for large documents it would move to object storage                                                 |
| Bytes written to S3 before the database row           | A version never points at a missing file                                | Failed uploads can leave orphaned objects (planned fix: a lifecycle rule or sweep)                                          |
| Reconciler re-enqueues every queued version each pass | Simple, and idempotent because job ids are deterministic                | Linear in the number of queued versions; at scale, batch by `enqueuedAt` (needs an index)                                   |

Authentication, reviewer identity and scaling to 10,000 documents are covered in the README's [Known limitations](README.md#known-limitations-and-next-steps) and [Scaling](README.md#scaling-to-10000-documents) sections.
