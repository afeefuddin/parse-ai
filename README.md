# parse.ai

**LLM extraction from PDFs, where every value has to cite its source and a person signs off on it.**

Upload a PDF and parse.ai extracts typed fields from it with an LLM. Each value must quote the passage it came from, and the quote has to appear in the document word for word. If it doesn't, the field is stored as a gap with a reason. Nothing guessed is kept. A reviewer checks each value next to its quote and approves or corrects it. When a revised version of the document arrives, reviews whose evidence didn't change carry over, and only the values that changed go back to the reviewer.

- **Values with evidence.** Each value is shown with the passage it came from, highlighted in the document text.
- **Gaps, not guesses.** A missing field, or a quote that doesn't match the text, becomes a visible gap with a reason.
- **Review that survives revisions.** Approvals and corrections carry over when a value's evidence is unchanged, and changed values show what they were before.
- **Background extraction that can't get stuck.** Uploads return immediately. Extraction survives worker crashes, restarts and a full Redis flush, and always ends `extracted` or visibly `failed` with a Retry button.
- **Works with any LLM provider.** Anthropic, OpenAI or any OpenAI-compatible endpoint, chosen through environment variables. Every run keeps its exact prompt and raw response for debugging.

For how it's built and why (state ownership, the version lifecycle, concurrency control, failure recovery and carry-over), see **[ARCHITECTURE.md](ARCHITECTURE.md)**.

**Stack:** Turborepo + pnpm · Next.js 16 · Express 5 · Postgres + Prisma 7 · Redis + BullMQ · S3 (MinIO) · Vercel AI SDK · TypeScript throughout.

---

## Quick start

```sh
cp .env.example .env      # set LLM_PROVIDER / LLM_MODEL / LLM_API_KEY (optionally LLM_BASE_URL)
docker compose up --build
```

| Service       | URL                                                  |
| ------------- | ---------------------------------------------------- |
| Review UI     | http://localhost:3000                                |
| API           | http://localhost:4000                                |
| MinIO console | http://localhost:59001 (`minioadmin` / `minioadmin`) |

One command starts Postgres, Redis and MinIO, runs the migrations, seeds version 1 of the three sample documents in `fixtures/`, and starts the API, worker and web app. Seeding is idempotent, so restarting is safe.

### What to click first

1. Open **Invoice — Meridian Office Supplies**. All five values are pending, each beside its quote, and the selected quote is highlighted in the document text.
2. Approve a few values and correct one, for example the vendor name's capitalisation.
3. Click **Upload new version** and choose `fixtures/documents/invoice-001.v2.pdf`. A few seconds later **exactly two values** need review, `due_date` and `total_amount`, each showing its previous value and review. The other three are marked _carried over_, including your correction.
4. Open the **market report**. `median_household_income` is shown as a gap with its reason, because the report doesn't state it.
5. Use the version switcher to view v1. It's still there, read-only, with its own text and reviews.

### Configuration

| Variable                                                                  | Purpose                                                                                                                                           |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LLM_PROVIDER`                                                            | `anthropic` · `openai` · `openai-compatible` · `mock` (a deterministic offline extractor, used by the tests and for trying the app without a key) |
| `LLM_MODEL`                                                               | Model id, e.g. `claude-sonnet-5-5`                                                                                                                |
| `LLM_API_KEY`                                                             | Provider key                                                                                                                                      |
| `LLM_BASE_URL`                                                            | Optional base-URL override (proxies or gateways); required for `openai-compatible`                                                                |
| `LEASE_MS`, `RECONCILE_INTERVAL_MS`, `MAX_ATTEMPTS`, `WORKER_CONCURRENCY` | Worker tuning (defaults 30 s, 15 s, 3, 2)                                                                                                         |

A missing or invalid LLM configuration is reported, not crashed on: affected documents show **failed · LLM not configured** and can be retried once it's fixed.

---

## Repository layout

```
apps/
  api/        Express API: uploads, reads, reviews, retry
  worker/     BullMQ consumer + reconciler: the only place the LLM is called
  web/        Next.js review UI
packages/
  contracts/  Field definitions, API types, zod request schemas, queue constants
  extraction/ PDF→text, evidence matching, normalization, LLM call, carry-over comparison (pure)
  db/         Prisma schema, migrations, client
  config/     Shared tsconfig + eslint
fixtures/     Sample PDFs, manifest, expected fields per document type
```

| Workspace             | Why it's a separate workspace                                                                                                                                            |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `packages/contracts`  | The single definition of the HTTP and queue contract. The API, worker and UI all compile against it, so changing it once updates every side. Its only dependency is zod. |
| `packages/extraction` | The most important logic, kept **pure**: no database, Redis or S3. That makes it the most heavily tested package, and its tests run in milliseconds.                     |
| `packages/db`         | One owner for the schema and migrations.                                                                                                                                 |
| `apps/api`            | The request path only. It never waits on the LLM.                                                                                                                        |
| `apps/worker`         | Scales and restarts independently of the API, so a slow LLM can't hold up requests.                                                                                      |
| `apps/web`            | Reaches the API through a runtime `/api/*` proxy route, so there's no CORS setup and no API URL fixed at build time.                                                     |

`turbo.json` runs `build`, `typecheck`, `lint` and `test` in dependency order, with Prisma's `db:generate` first. `test:integration` is never cached and runs against real services. The Dockerfile builds the monorepo once. The API, worker, migration and seed services share one image, and the web app ships Next's standalone output.

---

## Data model

```
Document 1─* DocumentVersion 1─* ExtractionRun           one row per attempt: prompt, raw response, error, outcome
                   │      └──1─* ExtractedValue 1─* Review   append-only
                   ├─ baseVersion  → version it was compared against for carry-over
                   └─ supersededBy → newer version that replaced it before it finished
ExtractedValue.previousValue → same field in the base version
Review.carriedFrom           → the review it was copied from
```

- **A version is the unit of extraction.** It holds its status (`queued · extracting · extracted · failed · superseded`), its S3 key and sha256, **its own parsed text**, and the claim fields `attempts`, `leaseExpiresAt` and `attemptsAtLastRetry`. Review and highlighting for version N always use version N's text, even after N+1 exists.
- **`ExtractedValue` is the LLM's output and is never changed.** `@@unique([versionId, field])` guarantees, at the database level, that a version never gets a field twice. A gap is a row with `isGap = true`, a null value and a `gapReason`.
- **Corrections are stored beside the LLM value, not over it.** `Review` rows are append-only: `approved`, or `corrected` with the corrected value and an optional note. Their origin is `manual` or `carried_over`. The latest review wins, ordered by a database sequence (`seq`) rather than a timestamp, so the API and the worker always pick the same one. The effective value is the latest correction if there is one, otherwise the LLM value. So the original output, every review and every carry-over stay auditable, and reviewing again just adds a row.
- **The database enforces the invariants the code relies on**, through `CHECK` constraints:
  - a version is `extracting` exactly when it holds a lease, so the reconciler can always see it;
  - the retry baseline never exceeds the attempt count;
  - a gap carries only a reason, and a value carries both forms plus evidence offsets;
  - a correction carries its value and an approval carries none;
  - a carried-over review always names its source.
- **Each value has two forms:** `rawValue` exactly as written (`March 1, 2025`) and `normalizedValue` by field type (`2025-03-01`). Money is `{ amount: "5230.29", currency: "USD" }`, a decimal string so floats are never involved. Numbers and percents are plain numbers.
- **Progress buckets don't overlap:** `pending` (not yet reviewed, including unreviewed gaps), `approved`, `corrected` and `carried_over`. Gaps are also counted separately.

---

## How extraction is coordinated

**Postgres is the system of record. Redis only coordinates: a job just says "look at version X now."** The payload is `{ versionId }`, and the worker reads everything else from Postgres. Redis can be wiped completely: the only thing lost is the job list, and the reconciler rebuilds it from Postgres.

1. **Upload.** The PDF goes to S3, a transaction creates the version as `queued`, and then the API enqueues a job. A failed enqueue doesn't fail the request. Uploads respond in about 80 ms.
2. **Claim.** A conditional update moves the version from `queued` to `extracting`, increments `attempts`, sets a 30 s lease and opens an `ExtractionRun`. If no row matches, the job was a duplicate, stale or superseded, and it's acknowledged and dropped. Job ids are `versionId__attempt`. BullMQ's own retries are off, because the attempt budget lives in Postgres: 3 attempts, reset by Retry.
3. **Heartbeat.** The worker renews the lease every 10 s while it still owns the claim. If the claim has gone (the version was superseded, or the reconciler took it back), the worker stops and writes nothing.
4. **Commit.** One transaction locks the version row (`FOR UPDATE`) and re-checks that it is still `extracting` under this attempt. It then inserts the values, carries reviews over, records the prompt and raw response, and marks the version `extracted`. Duplicate values are ruled out three ways: by the claim, by the re-check and by the unique index.
5. **Failure is a state.** Parse errors, LLM errors and missing configuration set the version to `failed` with a readable reason, and the run keeps the error and prompt. **Retry** is allowed only from `failed`. It re-queues the version with a fresh attempt budget.
6. **Reconciler.** It runs at worker start and every 15 s, and uses conditional updates so it is safe to run from several workers at once. It does two things:
   - An `extracting` version whose lease has expired goes back to `queued`, or to `failed` ("interrupted N times") once its budget is spent.
   - Every `queued` version is re-enqueued. If its job already exists in Redis, this does nothing.

| Failure                                     | What happens                                                                                                                                 |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `docker compose restart` / worker `kill -9` | The lease expires, the reconciler re-queues the version and it completes. A clean SIGTERM hands claims back immediately.                     |
| Redis `FLUSHALL`                            | Nothing lived in Redis. Queued versions are re-enqueued within one reconcile cycle, and in-flight versions recover when their lease expires. |
| Postgres down                               | Nothing can be claimed or committed. When Postgres returns, any stuck claims expire and are retried.                                         |
| Same version extracted twice                | The claim, the re-check at commit and the unique index each block it. The second run is dropped.                                             |

---

## Evidence, gaps and carry-over

- **Prompt.** For each field the model returns `found`, the value _exactly as written_, the evidence as the _complete labelled line_ (e.g. `Total Due: $5,230.29`), and a reason when the field isn't found. It must never infer or calculate a value. Output is structured, with one key per field so none can be missed, at temperature 0. The schema avoids nullable members because providers' strict structured-output modes limit how many union-typed parameters a schema can have.
- **Hallucination check.** The quote must appear word for word in this version's parsed text. Only whitespace is collapsed first, because PDF text extraction changes spacing. The value must also appear inside its own quote and must normalize to its field type. If any check fails, the field is stored as a gap with the reason, never as a guess. The stored quote is the document's own passage, together with its position for highlighting.
- **What "unchanged" means.** A field is unchanged when the collapsed evidence quote **and** the normalized value both match the base version, or when both versions are gaps with the same reason. Where the text sits in the document is deliberately ignored, so lines added elsewhere in a revision don't matter. Quoting the whole labelled line keeps repeated values apart: `2025-09-14` appears twice in the revised invoice, but `Issue Date: 2025-09-14` appears once.
- **Carry-over.** An unchanged value gets a copy of the base value's latest review, marked `carried_over`. A changed value starts as `pending` and links to its previous value, so the UI can show the old value and its review.
- **Base version.** The newest earlier version that was _extracted_. Superseded and failed versions are never used as a base.

---

## API

| Method & path                    | Description                                                                                                                                             |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /documents`                | Multipart `file` (PDF, ≤ 10 MB), `type` (`invoice` · `lease` · `market_report`), optional `title`. Returns 201 `queued` straight away.                  |
| `POST /documents/:id/versions`   | Upload a new version. Any older version still in progress is superseded.                                                                                |
| `GET /documents`                 | List with status, current version and review progress.                                                                                                  |
| `GET /documents/:id`             | Current version with status, values, evidence, reviews, previous values and progress, plus the version history.                                         |
| `GET /documents/:id/versions/:n` | Any version, including older ones, with its own text, values and reviews.                                                                               |
| `GET /documents/:id/progress`    | `{ pending, approved, corrected, carried_over, gaps, total }`                                                                                           |
| `POST /documents/:id/retry`      | Re-queue a `failed` current version (409 otherwise).                                                                                                    |
| `POST /values/:id/review`        | `{ "action": "approve", "note"? }` or `{ "action": "correct", "value", "note"? }`. Only on the current extracted version; older versions are read-only. |
| `GET /healthz`                   | Database health check.                                                                                                                                  |

Errors are always `{ "error": { "code", "message", "details"? } }`.

---

## Design decisions

| Decision                                         | Choice                                                                                                                                              | Rationale                                                                                                                                                                                                   |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Corrections                                      | Stored beside the LLM value; append-only reviews; latest wins                                                                                       | The original output, carry-over and audit trail stay intact, and reviewing again is just another row.                                                                                                       |
| New version while the previous one is extracting | **Supersede.** The older version becomes `superseded` and its work is discarded. The UI says extraction didn't run because a newer version arrived. | The newest PDF is the one that counts. Rejecting it pushes the problem back to the user, and queueing it spends LLM calls on a version nobody will review.                                                  |
| What "unchanged" means                           | Collapsed quote and normalized value both match; position ignored                                                                                   | Holds up when text moves around, yet any edit to the cited line forces a re-review.                                                                                                                         |
| Parsed text                                      | Stored per version in Postgres                                                                                                                      | Each version's review and highlighting never depend on re-parsing, and retries skip parsing.                                                                                                                |
| PDF storage                                      | S3 API (MinIO locally)                                                                                                                              | The database holds only keys, and the code path is the same as in production.                                                                                                                               |
| Older versions                                   | Read-only                                                                                                                                           | Carry-over always has one unambiguous base.                                                                                                                                                                 |
| Re-running a successful extraction               | Not allowed; Retry only from `failed`                                                                                                               | Fixing a bad extraction means uploading a new version, which keeps "never duplicate values" simple to guarantee.                                                                                            |
| UI updates                                       | Poll every 2 s, **only while something on screen is queued or extracting**                                                                          | Each document changes status only a few times, over seconds. Polling is stateless, survives API restarts and costs nothing when idle; server-sent events would add connection handling for no visible gain. |
| LLM integration                                  | Vercel AI SDK; provider, model and base URL set through the environment                                                                             | Claude, OpenAI or any compatible gateway run through the same code. The exact prompt and raw response are kept for every run.                                                                               |
| Recovery                                         | Automatic, up to 3 attempts, then `failed` with Retry                                                                                               | A version either completes or is visibly retryable. It never stays stuck in `extracting`.                                                                                                                   |

---

## Testing

```sh
pnpm install
pnpm turbo build typecheck lint test        # unit tests, no services needed
docker compose up -d postgres redis minio
pnpm turbo test:integration                 # API + worker against real Postgres/Redis/MinIO (isolated test databases)
pnpm --filter @parse/extraction test:live   # optional: the configured real LLM against the sample PDFs
```

- **`packages/extraction`:** evidence matching and offsets, rejection of made-up quotes, normalization rules, gap handling for every failure path, and a revised invoice changing exactly two fields.
- **`apps/api`:** upload validation, uploads still succeeding with Redis down, supersede, version numbering under concurrent uploads, retry rules, review history and progress buckets.
- **`apps/worker`:** claiming, duplicate and concurrent runs, supersede during extraction, carry-over (including corrections), reconciler recovery, and process-level resilience tests that SIGKILL the worker, flush Redis and stop the worker gracefully.

---

## Known limitations and next steps

- **Authentication and reviewer identity:** not implemented yet. Next step is SSO plus a `reviewerId` on `Review`.
- **Browser end-to-end tests:** not included. Coverage today is unit tests plus integration tests against real services.
- **The `mock` provider** only recognises the sample documents' wording. It's a test and demo tool.
- **Graceful shutdown still uses up an attempt,** so three clean restarts during one extraction leave the version `failed` (and retryable). Planned fix: refund the attempt when a worker hands a claim back voluntarily.
- **A superseded version's LLM call already in flight runs to completion** and its result is discarded. Planned fix: pass an abort signal to the SDK call.
- **Orphaned S3 objects** from uploads whose database transaction failed aren't cleaned up. Planned fix: a lifecycle rule or a periodic sweep.
- **A quote that appears more than once** is highlighted at its first occurrence.

## Scaling to 10,000 documents

- **Reconciler:** re-enqueue only `queued` versions with an old `enqueuedAt`, in batches. This needs an index on `(status, enqueuedAt)`; only `(status, leaseExpiresAt)` exists today, because nothing filters on `enqueuedAt` yet.
- **Document list:** paginate it, and compute progress with one `GROUP BY` (or a counter on the version) instead of loading every value.
- **LLM throughput and cost:**
  - a per-provider rate limiter in BullMQ;
  - more worker replicas (claims are already safe across processes);
  - batch APIs for backfills;
  - token and cost totals on `ExtractionRun`.
- **Longer documents:** extract page by page or in chunks, match evidence per page, and move large `parsedText` to object storage.
- **Operations:**
  - metrics for queue depth, claim age and failure reasons;
  - alerts on versions that stay `extracting` too long;
  - a transactional outbox if enqueue latency ever matters more than the 15 s reconcile interval.
