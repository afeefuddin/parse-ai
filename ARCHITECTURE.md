# Architecture

How parse.ai is built and why. The [README](README.md) covers what it does and how to run it.

## Overview

```mermaid
flowchart LR
  browser["Browser"]
  web["web · Next.js"]
  api["api · Express"]
  subgraph worker["worker"]
    proc["processor"]
    rec["reconciler · every 15 s"]
  end
  pg[("Postgres<br/>system of record")]
  redis[("Redis<br/>job signals only")]
  s3[("MinIO / S3<br/>PDF bytes")]
  llm["LLM"]

  browser -- "page" --> web
  browser -- "fetch (CORS)" --> api
  api -- "state" --> pg
  api -- "stream PDF" --> s3
  api -. "enqueue {versionId}" .-> redis
  redis -. "job" .-> proc
  proc -- "claim, heartbeat, commit" --> pg
  proc -- "get PDF" --> s3
  proc --> llm
  rec -- "expired leases, queued versions" --> pg
  rec -. "re-enqueue" .-> redis
```

- **`web`** serves the review UI. The browser calls the API directly.
- **`api`** handles uploads, reads, reviews and retries. It never calls the LLM.
- **`worker`** is the only process that parses PDFs or calls the LLM, and the only one that moves a version out of `queued`.

Shared code lives in `packages/`: `contracts` (field definitions, API types, queue constants), `db` (Prisma schema and migrations) and `extraction` (PDF text, the LLM call, evidence checks, normalization, comparison). `extraction` does no I/O, so the riskiest logic is the easiest to test.

## Where state lives

**Postgres is the only source of truth. Redis carries a hint, "look at version X now", and nothing else.**

| Store      | Holds                                                                      | If lost                                                         |
| ---------- | -------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Postgres   | Documents, versions, claims and leases, parsed text, values, reviews, runs | Data loss; this is what to back up                              |
| MinIO / S3 | PDFs at `documents/{documentId}/{versionId}.pdf`                           | Re-extraction fails visibly; parsed text stays in Postgres      |
| Redis      | BullMQ jobs whose payload is only `{ versionId }`                          | Nothing; the reconciler rebuilds the queue within one 15 s pass |

The worker reads everything it needs from Postgres when it claims, so a stale, duplicated or replayed job is at worst a no-op.

## Data model

```mermaid
erDiagram
  Document ||--|{ DocumentVersion : has
  DocumentVersion ||--o{ ExtractionRun : "one per attempt"
  DocumentVersion ||--o{ ExtractedValue : "one per field"
  ExtractionRun ||--o{ ExtractedValue : produced
  ExtractedValue ||--o{ Review : "append-only"
  DocumentVersion }o--o| DocumentVersion : baseVersion
  ExtractedValue }o--o| ExtractedValue : previousValue
  Review |o--o| Review : carriedFrom
```

- **`DocumentVersion`** is the unit of extraction: status, S3 key, **its own parsed text**, the claim fields (`attempts`, `attemptsAtLastRetry`, `leaseExpiresAt`), `enqueuedAt`, and `baseVersion`, the version it was compared against.
- **`ExtractionRun`** is one row per claimed attempt, with provider, model, prompt, raw response, error and outcome. It is the debug log.
- **`ExtractedValue`** is the validated LLM output for one field, never updated after insert. A gap is a row with `isGap` and a reason. `changeKind` and `previousValue` record the comparison with the base version.
- **`Review`** is an approval or a correction, append-only. The highest `seq` is the current one. A carried-over review points at the review it copied.

There is no "superseded by" link: only the newest version is ever in flight, so a superseded version N was always replaced by N+1.

**Invariants and what enforces them**

| Invariant                                                 | Enforced by                                                  |
| --------------------------------------------------------- | ------------------------------------------------------------ |
| One value per field per version                           | `UNIQUE (versionId, field)`                                  |
| Version numbers unique per document                       | `UNIQUE (documentId, number)`, allocated under document lock |
| Run numbers unique per version                            | `UNIQUE (versionId, attempt)`                                |
| A review is carried over at most once                     | `UNIQUE (carriedFromReviewId)`                               |
| `extracting` exactly when there is a lease                | `CHECK document_versions_lease_check`                        |
| Retry baseline never exceeds attempts                     | `CHECK document_versions_retry_baseline_check`               |
| Gap has a reason only; a value has both forms and offsets | `CHECK extracted_values_shape_check`                         |
| A correction has a value; an approval has none            | `CHECK reviews_action_shape_check`                           |
| A carried review names its source; a manual one doesn't   | `CHECK reviews_carry_source_check`                           |
| Only the current, extracted version is reviewable         | API check under the document lock                            |

The lease check matters: the reconciler finds stuck work with `status = 'extracting' AND leaseExpiresAt < now`, so an `extracting` row without a lease would be stuck forever.

## Version lifecycle

```mermaid
stateDiagram-v2
  [*] --> queued : upload
  queued --> extracting : claim
  extracting --> extracted : commit
  extracting --> failed : parse / LLM / config error
  extracting --> queued : lease expired or worker shutdown, attempts left
  extracting --> failed : lease expired, no attempts left
  failed --> queued : Retry
  queued --> superseded : newer version uploaded
  extracting --> superseded : newer version uploaded
  extracted --> [*]
  superseded --> [*]
```

`extracted` and `superseded` are final; to change an extraction, upload a new version.

**Attempts.** A version gets 3 automatic attempts (crash, lease expiry, LLM error). `attempts` counts every claim and never resets, because it is also the ownership token: a frozen worker holding attempt 1 must never match a later claim. Clicking **Retry** sets `attemptsAtLastRetry = attempts`, so the budget used is `attempts - attemptsAtLastRetry`.

## Upload and extraction

```mermaid
sequenceDiagram
  participant U as Browser
  participant A as API
  participant S as MinIO
  participant P as Postgres
  participant R as Redis
  participant W as Worker
  participant L as LLM

  U->>A: POST /documents (multipart)
  A->>S: stream PDF
  A->>P: tx: create version (queued)
  A-->>R: add job {versionId} (best effort, 2 s cap)
  A->>U: 201 queued
  R-->>W: job
  W->>P: CAS queued → extracting, attempts + 1, lease 30 s
  loop every 10 s
    W->>P: renew lease if still owned
  end
  W->>S: get PDF, parse, store text
  W->>L: structured-output prompt
  W->>W: validate evidence, normalize
  W->>P: tx: lock version, re-check owner, insert values, carry reviews, → extracted
```

1. **Upload streams to S3** (`apps/api/src/upload.ts`). The content type and the first bytes (`%PDF-`) are checked before anything is written. A declared size over 10 MB is refused before reading; otherwise the stream is cut at 10 MB and the partial object deleted. At most one 5 MB part is in memory per upload.
2. **Bytes before rows.** The object is written before the version row, so a committed version always points at a file. If validation or the transaction fails, the object is deleted.
3. **Enqueue after commit, best effort.** If Redis is down the upload still returns 201; the reconciler enqueues anything left `queued`.
4. **Claim by compare-and-set** on the row as read. Only one worker can win.
5. **Ownership token.** Every later write carries `status = 'extracting' AND attempts = N`. If the version is reclaimed or superseded, the worker's writes match nothing.
6. **Parse once.** Text is stored before the LLM call, so retries skip parsing and failures keep the text.
7. **Commit** in one transaction under a row lock: re-check ownership, find the base version, insert values and carried reviews, mark the run `succeeded` and the version `extracted`.

## Concurrency

| Actor         | Writes                            | Guard                                               |
| ------------- | --------------------------------- | --------------------------------------------------- |
| Upload        | new version; supersedes in-flight | Document row lock                                   |
| Retry         | `failed → queued`                 | Document row lock; current version must be `failed` |
| Review        | new review                        | Document row lock; current, extracted version only  |
| Worker claim  | `queued → extracting`             | Compare-and-set                                     |
| Worker writes | lease, text, failure, release     | Ownership token                                     |
| Worker commit | values, reviews, `→ extracted`    | Version row lock + ownership token                  |
| Reconciler    | `extracting → queued / failed`    | Compare-and-set including `leaseExpiresAt < now`    |

- **No deadlock.** The API locks document, then versions. The commit locks only its version row. Locks are always taken in that order.
- **Supersede during extraction.** The upload marks the old version `superseded` under the document lock. The worker's next heartbeat or its commit re-check sees that and writes nothing; the run is recorded `abandoned`.
- **Carry-over can't race a reviewer.** Once version N exists, older versions are read-only (only the latest is reviewable), so the base's reviews can't change while N commits.
- **No duplicate values:** the claim CAS, the commit re-check and `UNIQUE (versionId, field)` each prevent it independently.
- **Concurrent uploads** get `max + 1` under the document lock, so they become N and N+1.

## Failure and recovery

Lease 30 s, heartbeat 10 s, reconcile every 15 s and at worker start, 3 attempts.

| What happens                       | Recovery                                                                                          | Measured |
| ---------------------------------- | ------------------------------------------------------------------------------------------------- | -------- |
| Worker `kill -9` mid-extraction    | Lease expires; the reconciler re-queues and re-enqueues; the run is marked `abandoned`            | 38 s     |
| `docker compose restart`           | Same as above                                                                                     | 36 s     |
| Worker SIGTERM                     | Aborts in-flight work, hands claims back to `queued` and re-enqueues them at once                 | ~9 s     |
| Redis `FLUSHALL`                   | Nothing lived there; the reconciler re-enqueues queued versions, leases cover in-flight ones      | 37 s     |
| Redis down during upload           | Enqueue times out after 2 s; the upload still returns 201                                         | —        |
| Bad PDF, LLM error, missing config | Becomes `failed` with a readable reason; the run keeps the technical error and prompt             | —        |
| Repeated crashes                   | Each claim spends an attempt; after 3 the version is `failed`, so a poison document stops looping | —        |

After a crash, recovery takes 20–45 s: the lease runs out 20–30 s after the last heartbeat, and the next reconcile pass follows within 15 s. Only infrastructure errors escape the processor as exceptions; everything expected becomes a row.

## Evidence

For every field the prompt (`packages/extraction/src/prompt.ts`) asks for the value as written and the **complete labelled line** as evidence, e.g. `Total Due: $5,230.29`. It forbids inference and runs at temperature 0. Each field must pass, in order (`extract.ts`):

1. Found, with a non-empty value.
2. An evidence quote is present.
3. The quote appears **verbatim** in this version's text (whitespace collapsed; case and punctuation must match).
4. The value appears inside its own quote.
5. The value normalizes to its type: ISO date, `{ amount, currency }`, or a number.

The first failure becomes the gap reason. For a value that passes, the stored quote is sliced from the document text at the matched offsets, so the UI highlight always lines up.

## Re-extraction and carry-over

The **base** is the newest lower-numbered version that is `extracted`. Each field is compared with the base (`packages/extraction/src/carryover.ts`):

| Base    | New   | Result                                                         |
| ------- | ----- | -------------------------------------------------------------- |
| missing | any   | `new`                                                          |
| gap     | gap   | `unchanged` if the reasons match                               |
| value   | value | `unchanged` if the quotes and the normalized values both match |
| other   |       | `changed`                                                      |

Position is ignored, so text moving doesn't force a re-review, but any edit to the cited line does. An `unchanged` field gets a copy of the base value's latest review (`origin = carried_over`). A `changed` field starts pending and links to its previous value so the UI can show both. Copying one small row per field keeps each value's history self-contained and makes reads a plain join.

## Reviews

- A correction sits beside the LLM value; the effective value is the latest correction, else the LLM value.
- "Latest" means highest `seq`, never a timestamp: `now()` is the transaction start and timestamps can tie.
- Corrections are normalized with the extractor's rules; one that can't be is rejected with 400.
- Progress buckets (`pending`, `approved`, `corrected`, `carried_over`) come from the latest review; gaps are counted separately.

## Web

- **Direct API calls.** The client uses port 4000 on the host that served the page, so one build works on localhost, a LAN or Tailscale; `NEXT_PUBLIC_API_URL` overrides it at build time. The API answers CORS itself, allowing its own host by default or the list in `CORS_ORIGINS`.
- **Polling only while something moves.** TanStack Query refetches every 2 s while a visible version is `queued` or `extracting`.
- **Errors keep the page.** A failed background refetch doesn't replace cached data, so an open correction isn't lost.

## Configuration

| Variable                                   | Default            | Used by     | Purpose                                            |
| ------------------------------------------ | ------------------ | ----------- | -------------------------------------------------- |
| `LLM_PROVIDER`                             | —                  | worker      | `anthropic`, `openai`, `openai-compatible`, `mock` |
| `LLM_MODEL`, `LLM_API_KEY`, `LLM_BASE_URL` | —                  | worker      | Model and credentials                              |
| `LLM_TIMEOUT_MS`                           | 120000             | worker      | Upper bound for one LLM call, retries included     |
| `LEASE_MS` / `HEARTBEAT_MS`                | 30000 / 10000      | worker      | Claim lease and renewal interval                   |
| `RECONCILE_INTERVAL_MS`                    | 15000              | worker      | Reconciler period                                  |
| `MAX_ATTEMPTS`                             | 3                  | worker      | Automatic attempts per Retry                       |
| `WORKER_CONCURRENCY`                       | 2                  | worker      | Parallel jobs per worker                           |
| `DATABASE_URL`, `REDIS_URL`, `S3_*`        | compose            | api, worker | Infrastructure                                     |
| `CORS_ORIGINS`                             | API's own host     | api         | Browser origins allowed to call the API            |
| `NEXT_PUBLIC_API_URL`                      | `<page host>:4000` | web (build) | Where the browser finds the API                    |

## Observability

- **Structured logs** (pino), one event per state change: `extraction_claimed`, `extraction_finished`, `lease_expired_requeued`, `lease_expired_failed`, `heartbeat_failed`, `enqueue_failed`, `reconcile_finished`, `worker_stopping`. Lines carry `versionId`, `workerId` and the job id.
- **`ExtractionRun` is the audit trail.** Every attempt, including failed and abandoned ones, keeps its exact prompt and raw response, so "why is this a gap?" is a query.
- **`GET /healthz`** checks the database; compose gates the web container on it.

## Trade-offs

| Decision                                       | Benefit                                                     | Cost                                                             |
| ---------------------------------------------- | ----------------------------------------------------------- | ---------------------------------------------------------------- |
| Postgres owns all state; Redis only signals    | A Redis flush or crash loses nothing                        | Up to 15 s extra delay when a push to Redis is missed            |
| Leases instead of trusting process exit        | Correct for `kill -9`, partitions and hung workers          | A crashed extraction shows "Extracting" for 20–45 s              |
| Attempt budget in Postgres, BullMQ retries off | One source of truth; poison documents stop after 3          | A clean shutdown still spends an attempt                         |
| Supersede in-flight versions                   | The newest PDF wins; no work on versions nobody will review | An in-flight LLM call is cancelled at the next heartbeat         |
| Append-only values and reviews                 | Full audit trail; history and carry-over for free           | Tables only grow                                                 |
| Parsed text stored per version                 | Evidence for version N never depends on re-parsing          | Large documents would need the text in object storage            |
| Reconciler re-enqueues every queued version    | Simple and idempotent (deterministic job ids)               | Linear in queued versions; at scale, batch by `enqueuedAt`       |

Authentication, reviewer identity and scaling are covered in the README's [Known limitations](README.md#known-limitations-and-next-steps) and [Scaling](README.md#scaling-to-10000-documents) sections.
