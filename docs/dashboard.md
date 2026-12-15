# job-radar dashboard

A public portfolio page showing the results of each run. Status: steps 1-5 and 7 of the [implementation steps](#implementation-steps) are written; step 6 (the page) is in progress.

## Summary

- **Frontend:** Next.js with `output: 'export'` in `web/` at the repo root, with its own `package.json` and lockfile (no npm workspaces).
- **Hosting:** private S3 bucket behind CloudFront with Origin Access Control, on the default `*.cloudfront.net` domain.
- **Static export limits:** no Server Actions, request-dependent route handlers, ISR, rewrites/redirects/headers or default image optimization ([Next.js static exports](https://nextjs.org/docs/app/guides/static-exports)).
- **Data:** the browser fetches `data/dashboard.json`, so new data needs no rebuild.
- **Cost:** about $0.00–0.02 a month inside the always-free tiers; see [Cost](#cost). The budget is $1 a month.

## Architecture

```text
crawler ──logs──┐
processor ─logs─┴─ subscription filter ─> dashboard Lambda (Node) ─> S3 data/dashboard.json
                                            ▲ read JOB, RUN, DAY, TOTAL,      │
                                            │      LAST_RUN                   │
                                            │ write RUN, DAY, TOTAL, LAST_RUN │
processor ─PutItem JOB (TTL 21 d)─> DynamoDB job-radar-dashboard              │
                                   browser <── CloudFront <── S3 (site + data) <───┘
```

## Decisions

| Decision | Why |
| --- | --- |
| A third Lambda builds the JSON | One writer; a dashboard failure never affects the pipeline |
| Timings come from the `platform.report` log line | A function cannot measure its own cold start and duration accurately, and a crash would record nothing |
| Run counts come from existing log lines | The crawler needs no change and no new permissions |
| The processor writes jobs to DynamoDB, not S3 | Its bundle is about 874 KB of a 1024 KB budget; the DynamoDB client is already in it |
| `JOB`, `RUN` and `DAY` rows expire after 21 days; all-time numbers live in one `TOTAL` row | Reading a `DAY` row per date kept forever would grow every rebuild without bound (about 90 RCU after a year). With a 21-day window the reads per rebuild are constant (about 56 RCU, covered by burst capacity). TTL deletes use no write capacity |
| `TOTAL` counters are added once per `RUN` row, in a transaction with a `counted_at` mark on that row | Log deliveries are at-least-once and the dashboard Lambda's async retry replays them. A plain `ADD` would count a run twice, and `TOTAL` cannot be recomputed once the `RUN` rows expire |
| `LAST_RUN` and `TOTAL.lambdas` are recomputed from `RUN` rows on every rebuild and stored | The last run's numbers arrive in several log lines (crawler, then one or more batches); recomputing is order-independent. Stored, the last run survives when its `RUN` rows expire |
| `lambdas` covers the last 7 days, the skills chart the last 21 days | min/max/avg over a rolling window cannot be kept by adding; they are computed from the rows still in the table |
| Only today and yesterday (UTC) are recomputed; older `DAY` rows are final | A recompute sets the row from source rows (`PutItem`, never `ADD`), so a repeated log delivery cannot count twice. The 2-day window stays well inside the TTL, so a day is never recomputed from rows that have partly expired |

## Data sources

| Data | Source |
| --- | --- |
| fetched, matched, enqueued, failed boards | crawler log `run finished` / `run failed` (`crawler/internal/run/run.go`): `runId`, `dryRun`, `fetched`, `matched`, `enqueued`, `failed` |
| written, AI scored, tokens, cost | processor log `batch finished` / `batch failed` (`src/handler.ts`): `received`, `written`, `aiScored`, `inputTokens`, `outputTokens`, `llmCostUsd`, `runIds`, `byRun` (`written` and `aiScored` per run) |
| cold start, duration, status | `platform.report`: `record.requestId`, `record.metrics.initDurationMs` (cold starts only), `record.metrics.durationMs`, `record.status` |
| job details and advice | processor, written after the sheet append |
| skills | the `skills: …` entry of `match.reasons` |

## DynamoDB table `job-radar-dashboard`

Hash key `kind`, range key `id`, provisioned 10 RCU / 5 WCU, TTL attribute `expires_at` (the same name as in `job-radar-seen`).

| Row (`kind` / `id`) | Written by | Holds | Expires |
| --- | --- | --- | --- |
| `JOB` / `jobKey()` from `src/seen.ts` | processor, `PutItem` after the sheet append (`src/dashboard/jobs.ts`) | `date` (UTC date written), `written_at` (timestamp, orders the newest jobs), company, title, location, url, source, keyword score, AI score, recommendation, advice, skills | 21 days after writing (`DASHBOARD_JOB_TTL_DAYS`) |
| `RUN` / `<function>#<requestId>` | dashboard Lambda, `UpdateItem` | the numbers from the function's log line and its `platform.report`; `date` and `expires_at` set with `if_not_exists`; `counted_at` once the line was added to `TOTAL` | 21 days after the first write |
| `DAY` / `<UTC date>` | dashboard Lambda, `PutItem` (today and yesterday only) | see below | 21 days after the date |
| `TOTAL` / `all` | dashboard Lambda: counters with `ADD` in the counting transaction; `lambdas` with `SET` on a rebuild | counters `fetched`, `matched`, `enqueued`, `written`, `ai_scored`, `failed_boards`, `input_tokens`, `output_tokens`, `cost_usd`; `lambdas` (JSON, last 7 days) and `lambdas_at` | never |
| `LAST_RUN` / `latest` | dashboard Lambda, conditional `PutItem` on a rebuild | `finished_at`; `data` (JSON): `runId`, `finishedAt`, `status`, `counts`, `usage` | never |

Where each part of the page comes from: `totals` and `ai.total` from the `TOTAL` counters; `lambdas` from `TOTAL.lambdas` as just recomputed; `lastRun` and `ai.lastRun` from `LAST_RUN`, or from the `RUN` rows for a newer run that crashed without a summary line; `recentJobs` and `skills` from `JOB` rows; `daily` from `DAY` rows.

### Counting into `TOTAL`

After a log line is merged into its `RUN` row, and only if the merge applied (not stale), the line is added to `TOTAL` in one `TransactWriteItems`:

1. `UpdateItem` on the `RUN` row: `SET counted_at = :now`, condition `attribute_not_exists(counted_at) AND line_at = :at`;
2. `UpdateItem` on `TOTAL` / `all`: `ADD` the line's numbers.

Both happen or neither does. A cancelled transaction (`ConditionalCheckFailed` on item 1) means the row was already counted: a repeated delivery, a retry of the dashboard Lambda, or a line the row does not hold. Any other cancellation is an error, never "already counted".

The transactions all update `TOTAL`, so they can conflict with each other and with a merge into the `RUN` row being counted, and the AWS SDK retries neither error. An invocation therefore merges all its lines first and then counts them one at a time; a conflict with another invocation is retried twice with jitter. If that fails, the invocation throws and Lambda's retry of the delivery counts what is missing. If every retry fails too, the next rebuild counts it: each rebuild first adds the unexpired `RUN` rows whose line counts but that have no `counted_at`, with the same transaction. A failure there is a warning and does not hold up the page.

What a line adds (`contribution()` in `src/dashboard/rows.ts`, used for `TOTAL` and `DAY`):

| Line | Adds |
| --- | --- |
| crawler `run finished`, `dryRun: false` | `fetched`, `matched`, `enqueued`, `failed_boards` |
| crawler `run failed` | nothing: Lambda retries the run with the same request id, and the retry's `run finished` is counted |
| processor `batch finished`, `received > 0` | `written`, `ai_scored`, `input_tokens`, `output_tokens`, `cost_usd` |
| processor `batch failed` | `input_tokens`, `output_tokens`, `cost_usd` only: the tokens were spent, the jobs are counted when SQS delivers the batch again |
| a report alone, smoke tests | nothing |

`cost_usd` is added as a DynamoDB number (decimal, exact); round it when building the page. `TOTAL` is never written with `PutItem`: that would wipe the counters.

### `LAST_RUN` and `TOTAL.lambdas`

Both are recomputed on every rebuild from the unexpired `RUN` rows and written only when they changed.

- `LAST_RUN` is the newest crawler run that is not a dry run, success or failed, plus its share of every processor batch whose `runIds` contains it (see the `DAY` paragraph for how mixed batches are split). `status` follows the crawler only. `finishedAt` is the later of the crawler's line and its report, so a run does not look older once its line arrives after its report. It keeps `usage` for `ai.lastRun`. Written with condition `attribute_not_exists(finished_at) OR finished_at <= :max`, where `:max` is the later `finishedAt` of the new run and of the row this rebuild read, so a slower rebuild never puts an older run back. While the stored run's own line is in a `RUN` row, the `RUN` rows decide, even for an earlier `finishedAt` (a failed attempt gives way to an earlier successful one). Without it the stored run stays unless a newer one exists, which is how the last run survives after its `RUN` rows expire.
- Only a run whose summary line has arrived is stored in `LAST_RUN`. A failed report alone is a crash, or a smoke test whose `dryRun` line is still on its way; stored, it would replace a run that cannot be computed again once its `RUN` rows have expired. The page still shows such a run as the last one, from its `RUN` row, when it is newer than `LAST_RUN`.
- `TOTAL.lambdas` is, per function, `invocations`, `failed` and `last`, `min`, `max`, `avg` of cold-start and duration seconds over the counted `RUN` rows with `date >= today − 6` (UTC), in the `dashboard.v1` shape. Written with `SET lambdas = :l, lambdas_at = :now` only.

`RUN` rows are merged with `UpdateItem`, so log lines can arrive in any order and a repeated delivery does not count twice. The summary line and the report set different attributes; `date` is the UTC date of the first log event that arrives. Lambda's async retry of the crawler reuses the request id, so both attempts share one row, and a late delivery of the first attempt must not overwrite the retry:

- The report keeps the newest one (condition `attribute_not_exists(report_at) OR report_at <= :at`). A warm report removes the older attempt's `init_duration_ms`.
- A successful summary line is final: it replaces a failed line, newer or older, and nothing but its own repeat is applied after it. A failed line is replaced by a newer failed one. A failed line that was counted (a failed batch adds its tokens) is final too. Lambda can also deliver an event twice without an error; `TOTAL` counts a row once, so the row must keep the line that was counted, or `DAY` and `TOTAL` would disagree.

A retried crawler run therefore counts as one invocation, with the retry's outcome and timing.

Which `RUN` rows count: one with its summary line, except smoke tests; one with only a report whose `status` is not `success` (a crash, timeout or init failure logs no line). A successful report alone waits for its line. An invocation failed if its line is `run failed` / `batch failed` or its report status is not `success`. A failed batch adds its tokens and cost, but not its `written` or `aiScored`: SQS delivers it again and the retry counts them. A crawler `run failed` line counts as a failed invocation, but adds no `fetched`, `matched`, `enqueued` or `failedBoards` to `DAY` or `TOTAL`. `LAST_RUN` still shows that run's own numbers, with `status: failed`.

### `DAY`

A `DAY` row is one JSON attribute `data` (`DayRowSchema` in `src/dashboard/rows.ts`) plus `expires_at` (the date + 21 days). It holds the day's `counts` and `usage`, and for each function `invocations`, `failed`, and the `sum`, `count`, `min`, `max` and `last` of cold-start and duration milliseconds. `counts` and `usage` add up the same lines by the same rules as [`TOTAL`](#counting-into-total), so the daily chart and the totals agree. It is the source of one `daily` entry. A date with nothing to count gets no row, and a row stored for today or yesterday is deleted when its date turns out to have nothing to count (a failed smoke test whose report came before its line).

The run split used by `LAST_RUN`: a run's counts and usage include every batch whose `runIds` contains the run, whatever its date. From a batch that mixes runs (a manual run or a DLQ redrive next to the scheduled one) the run gets its own `written` and `aiScored` from `byRun`, and the batch's tokens and cost split by its share of AI-scored jobs (equally if the batch scored none): tokens are logged per batch, not per job.

TTL deletes run in the background, usually within a few days of `expires_at`, so every read drops rows with `expires_at <= now`.

## Rules for building the JSON

Each invocation merges its log events into `RUN` rows, and adds each applied summary line to `TOTAL` ([Counting into `TOTAL`](#counting-into-total)). A delivery without a line the dashboard reads (only warnings or `platform.start`, an unknown log group, a control message) stops there: it cannot change the page. Lines older than the `RUN` row holds still rebuild: the delivery can be Lambda's retry after an attempt that wrote older numbers to `DAY` and then failed. For every other delivery, and for a `{}` event:

1. Read the ETag of `data/dashboard.json` (`HeadObject`; none before the first upload). Query the `JOB` and `RUN` partitions with `ConsistentRead` (an eventually consistent read could miss the rows this invocation just merged) and the `DAY` partition eventually consistent, plus today's and yesterday's `DAY` rows with `ConsistentRead` (`id >= <yesterday>`), which are used instead of what the eventually consistent query returned for these dates, also when a row is missing: a lagging replica can still show a deleted one. `GetItem` `TOTAL` and `LAST_RUN` with `ConsistentRead`. Drop expired rows. Count missed lines ([Counting into `TOTAL`](#counting-into-total)); if there were any, read `TOTAL` again.
2. Recompute and write only what differs from the consistent read (a lagging replica could show a row as correct after a concurrent rebuild overwrote it with older numbers):
   - the `DAY` rows for today and yesterday (UTC), `PutItem` (about 2 WCU each, shared with the processor's `JOB` writes), or `DeleteItem` when there is nothing to count;
   - `LAST_RUN`, conditional `PutItem`;
   - `TOTAL.lambdas`, `SET`.
3. Map the rows to the page: `totals` and `ai.total` from the `TOTAL` counters; `lambdas` from the recomputed 7-day stats; `lastRun` and `ai.lastRun` from `LAST_RUN` (recomputed or stored), or from a newer crash; `daily` one entry per `DAY` row, the recomputed rows replacing what the query returned (an average is sum / count); `skills` from the unexpired `JOB` rows.
4. `recentJobs` is the newest 30 unexpired `JOB` rows.
5. Upload with an S3 conditional write (`If-Match` on the ETag read in step 1, `If-None-Match: *` for the first upload). On `412 Precondition Failed` another rebuild finished first: run steps 1–5 once more. The function also gets `reserved_concurrent_executions = var.reserved_concurrency`, like the crawler, so where the account allows it rebuilds never overlap.

Reads per rebuild stay constant, whatever the table's age (at a few jobs a day): `JOB` about 38 RCU and `RUN` about 12 (strongly consistent, 21 days of rows), `DAY` about 4, `TOTAL` and `LAST_RUN` 1 each, about 56 RCU in all. 10 RCU plus burst capacity (up to 300 s of unused capacity) covers the few rebuilds of a run.

Further rules:

- Exclude deploy smoke tests: crawler `dryRun: true`, processor `received: 0`.
- "Last run" is one crawler run plus its share of every processor batch whose `runIds` contains it.
- Merge skill aliases: `node.js`/`nodejs`, `postgres`/`postgresql`, `react`/`reactjs`, `next.js`/`nextjs`, `rest api`/`rest apis`.
- Upload with `Cache-Control: max-age=300`.
- Times are in seconds, cost in USD. `null` means "no value yet".
- Cut public text to `DASHBOARD_LIMITS` (`src/contracts.ts`), counted in code points: job company, title and location 300, advice 1000, `runId` 128. Validate the document with `DashboardV1Schema` before uploading.

## Limits

- Totals start from zero at deployment and cannot be rebuilt: the `RUN` rows they come from expire, so a counting bug stays in `TOTAL` for good.
- A failed crawler run adds nothing to `fetched`, `matched`, `enqueued` and `failedBoards`, in `totals` and in `daily`, but the jobs it did enqueue still add to `written`.
- `recentJobs` covers at most the last 21 days: it can hold fewer than 30 jobs, and is empty after 3 weeks without a run (the totals and the last run stay).
- `daily` and `skills` cover the last 21 days; `lambdas` the last 7 days (all zero and `null` after a week without a run). The windows move only on a rebuild, so the daily rebuild of step 4 keeps them current when there are no runs.
- A crawler run that crashed without a summary line is shown as the last run for at most 21 days, while its `RUN` row lives. After that, without a newer run, the page shows the last run that did log a line.
- A day's statistics are final once it is older than yesterday: a log line that arrives later is stored in its `RUN` row and added to `TOTAL`, but not to its `DAY` row.
- `fetched` and `matched` count the same posting again on later days (jobs stay eligible for 7 days). Label them "postings scanned" and "matches". Only `written` counts unique new jobs.
- Only `skillKeywords` from `profile.json` can appear in the skills chart.
- A crawler run that Lambda retried counts as one invocation: both attempts share a request id, and the logs carry no attempt number.
- The last run's tokens and cost are an estimate when one batch held jobs of several runs (split by AI-scored jobs); the daily and total usage are exact.
- The schedule is off by default (`schedule_enabled = false`), so the page updates only after manual runs until it is enabled.

## Cost

Target: at most $1 a month. Estimate for eu-north-1 at about 1,000 rebuilds a month (a daily run causes a handful), with the always-free tiers:

| Service | Usage | Cost a month |
| --- | --- | --- |
| DynamoDB | 10 RCU / 5 WCU here plus `job-radar-seen` 1 / 5, under 1 MB stored | $0: the always-free 25 RCU, 25 WCU and 25 GB are per account and region, shared by all tables |
| Lambda (dashboard) | about 1,000 invocations of about 1 s at 256 MB | $0: always-free 1M requests and 400,000 GB-s |
| CloudWatch Logs | the dashboard function's own logs, a few MB; subscription filters | $0: 5 GB ingestion free |
| CloudWatch alarm | the dashboard function's errors (4th alarm) | $0: 10 alarms free |
| S3 | about 2 MB; one `HeadObject` and one `PutObject` per rebuild, the site sync per deploy | under $0.01 |
| CloudFront | portfolio traffic | $0: always-free 1 TB and 10M requests |

Total: about $0.00–0.02 a month. Not included: the Claude API, a pipeline cost capped by `LLM_MAX_JOBS`.

The one risk to the target is DynamoDB: if other tables in the account and region already use the free capacity, this table's provisioned 10 RCU / 5 WCU cost about $3.3 a month. Then switch it to on-demand (about $0.01 a month at this traffic). An AWS Budget of $1 with an email alert catches either case early. Check prices on AWS's pricing pages before relying on these numbers.

## Privacy

The page is public. It publishes score, recommendation and advice. It does **not** publish `gaps`, the resume or the sheet URL. Advice can still mention weaknesses in the resume, and visitors will see which jobs are being matched.

## JSON schema: `dashboard.v1`

The schema is [`contracts/dashboard.v1.schema.json`](../contracts/dashboard.v1.schema.json), with fixtures in `contracts/fixtures/dashboard.v1.*.json`. The Node side is `DashboardV1Schema` in `src/contracts.ts`. Changes follow [`contracts/README.md`](../contracts/README.md).

## Example

```json
{
  "contract": "dashboard",
  "version": 1,
  "generatedAt": "2026-12-03T07:02:10Z",
  "totals": { "fetched": 4200, "matched": 12, "enqueued": 12, "written": 5, "aiScored": 5, "failedBoards": 2 },
  "lastRun": {
    "runId": "example-run-id",
    "finishedAt": "2026-12-03T07:02:05Z",
    "status": "success",
    "counts": { "fetched": 4200, "matched": 12, "enqueued": 12, "written": 5, "aiScored": 5, "failedBoards": 2 }
  },
  "lambdas": {
    "crawler": {
      "invocations": 1,
      "failed": 0,
      "coldStartSec": { "last": 0.12, "min": 0.12, "max": 0.12, "avg": 0.12 },
      "durationSec": { "last": 48.3, "min": 48.3, "max": 48.3, "avg": 48.3 }
    },
    "processor": {
      "invocations": 1,
      "failed": 0,
      "coldStartSec": { "last": 0.85, "min": 0.85, "max": 0.85, "avg": 0.85 },
      "durationSec": { "last": 9.4, "min": 9.4, "max": 9.4, "avg": 9.4 }
    }
  },
  "ai": {
    "lastRun": { "inputTokens": 12000, "outputTokens": 900, "costUsd": 0.00165 },
    "total": { "inputTokens": 12000, "outputTokens": 900, "costUsd": 0.00165 }
  },
  "recentJobs": [
    {
      "date": "2026-12-03",
      "source": "greenhouse",
      "company": "example-co",
      "title": "Backend Engineer",
      "location": "London",
      "url": "https://example.com/jobs/1",
      "keywordScore": 80,
      "aiScore": 72,
      "recommendation": "tailor_resume",
      "advice": "Move the AWS and TypeScript experience to the top.",
      "skills": ["typescript", "aws"]
    }
  ],
  "skills": [
    { "name": "typescript", "jobs": 4 },
    { "name": "aws", "jobs": 3 }
  ],
  "daily": [
    {
      "date": "2026-12-03",
      "counts": { "fetched": 4200, "matched": 12, "enqueued": 12, "written": 5, "aiScored": 5, "failedBoards": 2 },
      "usage": { "inputTokens": 12000, "outputTokens": 900, "costUsd": 0.00165 },
      "crawler": {
        "invocations": 1,
        "failed": 0,
        "coldStartSec": { "last": 0.12, "min": 0.12, "max": 0.12, "avg": 0.12 },
        "durationSec": { "last": 48.3, "min": 48.3, "max": 48.3, "avg": 48.3 }
      },
      "processor": {
        "invocations": 1,
        "failed": 0,
        "coldStartSec": { "last": 0.85, "min": 0.85, "max": 0.85, "avg": 0.85 },
        "durationSec": { "last": 9.4, "min": 9.4, "max": 9.4, "avg": 9.4 }
      }
    }
  ]
}
```

The values are made up. The same document is the fixture `contracts/fixtures/dashboard.v1.valid-example.json`.

## Implementation steps

Steps 1-5 make the data appear in S3 (first PR); steps 6-8 add the page (second PR).

- [x] **1. Contract.** `contracts/dashboard.v1.schema.json`, valid and invalid fixtures, Zod schema in `src/contracts.ts`, cases in `test/contracts.test.ts`.
- [x] **2. Processor.** Optional `dashboard` dependency in `ProcessDeps` (`src/process.ts`) with a DynamoDB implementation (`src/dashboard/jobs.ts`), wired in `src/handler.ts` when `DASHBOARD_TABLE_NAME` is set. `JOB` rows carry `date`, `written_at` and `expires_at` (`DASHBOARD_JOB_TTL_DAYS = 21`). A failed write is a warning.
- [x] **3. Dashboard Lambda.** `src/dashboard/`: `handler.ts` (env `DASHBOARD_TABLE_NAME`, `BUCKET_NAME`, `DATA_KEY`, `CRAWLER_LOG_GROUP`, `PROCESSOR_LOG_GROUP`; the event is a subscription delivery or `{}` to rebuild only), `logs.ts` (Zod parsing of log lines), `rows.ts`, `store.ts`, `objects.ts`, `rebuild.ts`, pure `buildDay()` and `buildDashboard()` in `build.ts`. Second bundle `dist-dashboard/index.mjs` from `scripts/build.mjs`; `@aws-sdk/client-s3` added. `npm run dashboard [-- --out file]` builds the document from the real table and writes nothing.
- [x] **3a. Rework for `TOTAL` / `LAST_RUN`.** The step-3 code followed an earlier layout (`DAY` rows kept forever, all-time numbers merged from them). Changed to this document:
  - `rows.ts`: `TOTAL` and `LAST_RUN` item mapping and Zod readers; `DayRowSchema` without `skills` and `lastRun`; `DAY` items get `expires_at`;
  - `store.ts`: a counting step after each applied merge (`TransactWriteItems`, a cancelled transaction = already counted), `total()` and `lastRun()` (`GetItem`, consistent), `putLastRun()` (conditional), `setLambdas()` (`SET` only);
  - `build.ts`: `buildDay()` skips the counts of a crawler `run failed` line but keeps the run in `invocations` and `failed`; the 7-day `lambdas` (`buildLambdas()`), `LAST_RUN` from all unexpired `RUN` rows (`buildLastRun()`), skills from `JOB` rows, `buildDashboard()` from `TOTAL`, `LAST_RUN`, `DAY` and `JOB` rows;
  - `rebuild.ts`, `handler.ts`, `local.ts`, and their tests;
  - `contracts/dashboard.v1.schema.json`: descriptions of `skills` (last 21 days) and `lambdas` (last 7 days). Annotations only: the shape and version stay.
- [x] **4. Terraform.** Capacity 10 RCU / 5 WCU (see [Cost](#cost)). Zip `dist-dashboard/` (not `dist/`) for the function. `infra/dashboard.tf`:
  - table with `ttl { attribute_name = "expires_at" }` and deletion protection (`TOTAL` cannot be rebuilt);
  - function with reserved concurrency;
  - role with `dynamodb:Query`, `GetItem`, `UpdateItem`, `PutItem`, `DeleteItem` on the table (`TransactWriteItems` is authorized by the `UpdateItem` of each item); `s3:GetObject`, `s3:PutObject` on `data/dashboard.json`; and `s3:ListBucket` on the bucket ARN, **without a condition**. Without `ListBucket`, `HeadObject` on the missing key answers 403 instead of 404 and the first upload never happens. Do not narrow it with `s3:prefix`: only list requests carry that key, so a HeadObject request does not match the condition and still gets 403. Listing reveals nothing: the bucket holds only the public site;
  - log group;
  - a daily EventBridge Scheduler rebuild with `{}` shortly after midnight UTC, independent of `schedule_enabled`: it moves the 7- and 21-day windows when there are no runs and counts lines that were missed;
  - subscription filters that forward only the lines the dashboard reads: crawler `{ ($.type = "platform.report") || ($.msg = "run finished") || ($.msg = "run failed") }`, processor `{ ($.type = "platform.report") || ($.message = "batch finished") || ($.message = "batch failed") }`.

  Also `infra/web.tf` (bucket, CloudFront, OAC, default root object), processor `PutItem` in `iam.tf`, the function in `alarms.tf` (3 errors in an hour, not 1: a single upload conflict is repaired by Lambda's retry), outputs for bucket, distribution id and URL. `deploy.yml` smoke-tests the function with `{}`, which also creates the first `data/dashboard.json`. A custom 404 page waits for the site (step 7): until then a missing path answers 403.
- [x] **5. Bootstrap IAM** (`infra/bootstrap/github-oidc.tf`, applied by hand **before merging** step 4: without it the apply stops halfway).
  - Apply role: `s3:*` on the bucket `job-radar-web-<account id>` only (the exact name: `job-radar-*` would include the state bucket, and a wildcard also matches other accounts' buckets). CloudFront: read all distributions of the account; create, update, delete and invalidate only those tagged `Project = job-radar` (their ids are random, so there is no name to limit by); manage all origin access controls, which have no tags. `TagResource` is needed to create the distribution: `default_tags` are sent with the create call. The rest of step 4 is covered by the existing `job-radar*` prefixes.
  - Plan role, to refresh what step 4 created: the subscription filters, `lambda:GetPolicy` (for `aws_lambda_permission`; `lambda:GetFunction*` does not include it), the CloudFront reads, and the bucket's configuration with `s3:ListBucket` (without it the provider takes the bucket for missing and every plan wants to create it).
- [ ] **6. Frontend.** `web/` with App Router, TypeScript and `output: 'export'`: stat tiles, charts, jobs table, skills chart. Sample JSON in `web/public/data/` for local work.
- [x] **7. CI/CD.** A `web` job in `ci.yml` (typecheck, lint, test, build). `web/` has its own `vitest`; the root `npm test` runs only `test/`. In `deploy.yml`, `web/` is checked and built before AWS credentials are configured; after apply, **Deploy site** syncs `web/out` with `--exclude "data/*"` in three passes (`_next/static` first with `immutable`, then the rest with `--delete` and `max-age=0, s-maxage=86400`, then, after a `/*` invalidation has finished, old hashed assets deleted). **Smoke test site** checks `/`, `/data/dashboard.json`, a 404 for a missing page and a 403 for direct S3 access. `infra/web.tf` maps S3's 403 and 404 to `/404.html` with status 404.
- [ ] **8. Docs.** `CLAUDE.md`, `README.md`, `.gitignore` (`web/.next`, `web/out`).

## Verification

- `npm run typecheck && npm run lint && npm test`; Go checks unchanged.
- Tests for `buildDashboard()`: smoke-test exclusion, out-of-order and duplicate log lines, a run with several batches, an empty table.
- Tests for `buildDay()` and the merge: expired rows that are not yet deleted are ignored; the same input twice gives the same `DAY` row; averages are exact; a failed crawl adds to `invocations` and `failed` but not to `counts`; the same lines give the same counts and usage in `DAY` and `TOTAL`.
- Tests for `TOTAL` and `LAST_RUN`: a repeated delivery and a retried invocation add to `TOTAL` once; a failed batch adds tokens and cost only; a crawler `run failed` followed by its retry's `run finished` adds once; `LAST_RUN` survives when every `RUN` row has expired; an older run never replaces a newer `LAST_RUN`; a successful crawl is kept when a second attempt under the same request id finishes or fails, in either order; a line that could not be counted is counted by a later rebuild; a failed smoke test whose report came first leaves no `DAY` row and the previous `LAST_RUN` as it was, also when that run's `RUN` rows have expired; a deleted `DAY` row is written again though a replica still shows it; a retried delivery whose lines are all stale still repairs `DAY`; a counted failed batch is not replaced; `TOTAL.lambdas` counts only the last 7 days.
- Log parsing tested against real sample lines.
- `npm run build`: both bundles within budget.
- `web`: `npm run build` produces `out/`; check the page against the sample JSON.
- After deploy: run the crawler once for real, compare `data/dashboard.json` with the logs, open the CloudFront URL, and confirm direct S3 access is denied.
