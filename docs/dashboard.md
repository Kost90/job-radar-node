# job-radar dashboard

A public portfolio page showing the results of each run. Status: designed, not implemented.

## Summary

- **Frontend:** Next.js with `output: 'export'` in `web/` at the repo root, with its own `package.json` and lockfile (no npm workspaces).
- **Hosting:** private S3 bucket behind CloudFront with Origin Access Control, on the default `*.cloudfront.net` domain.
- **Static export limits:** no Server Actions, request-dependent route handlers, ISR, rewrites/redirects/headers or default image optimization ([Next.js static exports](https://nextjs.org/docs/app/guides/static-exports)).
- **Data:** the browser fetches `data/dashboard.json`, so new data needs no rebuild.
- **Cost:** expected to be about zero at portfolio traffic. Check current CloudFront pricing on AWS's page.

## Architecture

```text
crawler ──logs──┐
processor ─logs─┴─ subscription filter ─> dashboard Lambda (Node) ─> S3 data/dashboard.json
                                            ▲ read JOB, RUN, DAY              │
                                            │ write RUN, DAY                  │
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
| `JOB` and `RUN` rows expire after 21 days; statistics are kept forever as one `DAY` row per date | Job details are only needed for the recent-jobs list. Logs expire after 14 days and the rows after 21, so statistics not saved in a `DAY` row cannot be rebuilt; a `DAY` row is under 2 KB. Reads per rebuild stay bounded, so 5 RCU is enough. TTL deletes use no write capacity |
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

Hash key `kind`, range key `id`, provisioned 5 RCU / 5 WCU, TTL attribute `expires_at` (the same name as in `job-radar-seen`).

| Row (`kind` / `id`) | Written by | Holds | Expires |
| --- | --- | --- | --- |
| `JOB` / `jobKey()` from `src/seen.ts` | processor, `PutItem` after the sheet append (`src/dashboard/jobs.ts`) | `date` (UTC date written), `written_at` (timestamp, orders the newest jobs), company, title, location, url, source, keyword score, AI score, recommendation, advice, skills | 21 days after writing (`DASHBOARD_JOB_TTL_DAYS`) |
| `RUN` / `<function>#<requestId>` | dashboard Lambda, `UpdateItem` | the numbers from the function's log line and its `platform.report`; `date` and `expires_at` set with `if_not_exists` | 21 days after the first write |
| `DAY` / `<UTC date>` | dashboard Lambda, `PutItem` | see below | never |

`RUN` rows are merged with `UpdateItem`, so log lines can arrive in any order and a repeated delivery does not count twice. The summary line and the report set different attributes; `date` is the UTC date of the first log event that arrives. Each part keeps the newest line (condition `attribute_not_exists(<part>_at) OR <part>_at <= :at`): Lambda's async retry of the crawler reuses the request id, so both attempts share one row, and a late delivery of the first attempt must not overwrite the retry. A warm report removes the older attempt's `init_duration_ms`. A retried crawler run therefore counts as one invocation, with the retry's outcome and timing.

Which `RUN` rows count: one with its summary line, except smoke tests; one with only a report whose `status` is not `success` (a crash, timeout or init failure logs no line). A successful report alone waits for its line. An invocation failed if its line is `run failed` / `batch failed` or its report status is not `success`. A failed batch adds its tokens and cost, but not its `written` or `aiScored`: SQS delivers it again and the retry counts them.

A `DAY` row is one JSON attribute `data` (`DayRowSchema` in `src/dashboard/rows.ts`). It holds the day's `counts` and `usage`; for each function `invocations`, `failed`, and the `sum`, `count`, `min`, `max` and `last` of cold-start and duration milliseconds; `skills` (a map of skill to jobs written that day); and `lastRun` (`runId`, `finishedAt`, `status`, `counts` and `usage` of the day's last crawler run that was not a dry run, or none). `lastRun.counts` and `usage` include every batch whose `runIds` contains the run, whatever its date. From a batch that mixes runs (a manual run or a DLQ redrive next to the scheduled one) the run gets its own `written` and `aiScored` from `byRun`, and the batch's tokens and cost split by its share of AI-scored jobs (equally if the batch scored none): tokens are logged per batch, not per job; `usage` is kept so `ai.lastRun` survives after the `RUN` rows expire. `status` follows the crawler only. It keeps sums and counts, not averages, so days can be merged exactly. A date with nothing to count gets no row.

TTL deletes run in the background, usually within a few days of `expires_at`, so every read drops rows with `expires_at <= now`.

## Rules for building the JSON

Each invocation merges its log events into `RUN` rows. A delivery that changed no `RUN` row (only warnings or `platform.start`, an unknown log group, a control message, or lines older than the row holds) stops there: it cannot change the page. Otherwise, or for a `{}` event:

1. Read the ETag of `data/dashboard.json` (`HeadObject`; none before the first upload). Query the `JOB` and `RUN` partitions with `ConsistentRead` (an eventually consistent read could miss the rows this invocation just merged) and the `DAY` partition eventually consistent, plus today's and yesterday's `DAY` rows with `ConsistentRead` (`id >= <yesterday>`), which replace what the eventually consistent query returned for them; drop expired rows.
2. Recompute the `DAY` rows for today and yesterday (UTC) from those rows and `PutItem` the ones that differ from the stored row (about 2 WCU each, shared with the processor's `JOB` writes). The comparison uses the consistent read: a lagging replica could show a row as correct after a concurrent rebuild overwrote it with older numbers.
3. The recomputed rows replace what the `DAY` query returned. `daily` has one entry per row. `totals`, `ai.total`, `lambdas` and `skills` merge all `DAY` rows (an average is sum / count). `lastRun` is the `lastRun` of the newest `DAY` row that has one, so it survives after its `RUN` rows expire.
4. `recentJobs` is the newest 30 unexpired `JOB` rows.
5. Upload with an S3 conditional write (`If-Match` on the ETag read in step 1, `If-None-Match: *` for the first upload). On `412 Precondition Failed` another rebuild finished first: run steps 1–5 once more. The function also gets `reserved_concurrent_executions = var.reserved_concurrency`, like the crawler, so where the account allows it rebuilds never overlap.

Further rules:

- Exclude deploy smoke tests: crawler `dryRun: true`, processor `received: 0`.
- "Last run" is one crawler run plus its share of every processor batch whose `runIds` contains it.
- Merge skill aliases: `node.js`/`nodejs`, `postgres`/`postgresql`, `react`/`reactjs`, `next.js`/`nextjs`, `rest api`/`rest apis`.
- Upload with `Cache-Control: max-age=300`.
- Times are in seconds, cost in USD. `null` means "no value yet".
- Cut public text to `DASHBOARD_LIMITS` (`src/contracts.ts`), counted in code points: job company, title and location 300, advice 1000, `runId` 128. Validate the document with `DashboardV1Schema` before uploading.

## Limits

- Totals start from zero at deployment.
- `recentJobs` covers at most the last 21 days: it can hold fewer than 30 jobs, and is empty after 3 weeks without a run (the totals, skills and history stay).
- A day's statistics are final once it is older than yesterday: a log line that arrives later is stored in its `RUN` row but not counted.
- `fetched` and `matched` count the same posting again on later days (jobs stay eligible for 7 days). Label them "postings scanned" and "matches". Only `written` counts unique new jobs.
- Only `skillKeywords` from `profile.json` can appear in the skills chart.
- A crawler run that Lambda retried counts as one invocation: both attempts share a request id, and the logs carry no attempt number.
- The last run's tokens and cost are an estimate when one batch held jobs of several runs (split by AI-scored jobs); the daily and total usage are exact.
- The schedule is off by default (`schedule_enabled = false`), so the page updates only after manual runs until it is enabled.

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
- [ ] **4. Terraform.** Open point first: the `DAY` partition grows by about 2 KB a day and every rebuild reads all of it (after a year about 730 KB, ~90 RCU eventually consistent, against 5 RCU); the strongly consistent `RUN` and `JOB` reads add up to ~50 RCU (21 days of rows). Decide on a running-totals row or reading only recent `DAY` rows before setting capacity. Zip `dist-dashboard/` (not `dist/`) for the function. `infra/dashboard.tf`:
  - table with `ttl { attribute_name = "expires_at" }`;
  - function with reserved concurrency;
  - role with `dynamodb:Query`, `UpdateItem`, `PutItem` on the table; `s3:GetObject`, `s3:PutObject` on `data/dashboard.json`; and `s3:ListBucket` on the bucket ARN, **without a condition**. Without `ListBucket`, `HeadObject` on the missing key answers 403 instead of 404 and the first upload never happens. Do not narrow it with `s3:prefix`: only list requests carry that key, so a HeadObject request does not match the condition and still gets 403. Listing reveals nothing: the bucket holds only the public site;
  - log group;
  - subscription filters that forward only the lines the dashboard reads: crawler `{ ($.type = "platform.report") || ($.msg = "run finished") || ($.msg = "run failed") }`, processor `{ ($.type = "platform.report") || ($.message = "batch finished") || ($.message = "batch failed") }`.

  Also `infra/web.tf` (bucket, CloudFront, OAC, default root object), processor `PutItem` in `iam.tf`, the function in `alarms.tf`, outputs for bucket, distribution id and URL.
- [ ] **5. Bootstrap IAM** (`infra/bootstrap/github-oidc.tf`, applied by hand before merging). S3 on `job-radar-web-*` only (`job-radar-*` would include the state bucket), CloudFront, subscription-filter reads for the plan role.
- [ ] **6. Frontend.** `web/` with App Router, TypeScript and `output: 'export'`: stat tiles, charts, jobs table, skills chart. Sample JSON in `web/public/data/` for local work.
- [ ] **7. CI/CD.** A `web` job in `ci.yml`. In `deploy.yml`, build `web/` before AWS credentials are configured; after apply run `aws s3 sync web/out s3://<bucket> --delete --exclude "data/*"` and a CloudFront invalidation.
- [ ] **8. Docs.** `CLAUDE.md`, `README.md`, `.gitignore` (`web/.next`, `web/out`).

## Verification

- `npm run typecheck && npm run lint && npm test`; Go checks unchanged.
- Tests for `buildDashboard()`: smoke-test exclusion, out-of-order and duplicate log lines, a run with several batches, an empty table.
- Tests for `buildDay()` and the merge: expired rows that are not yet deleted are ignored; the same input twice gives the same `DAY` row; merged averages are exact; `lastRun` and skills survive when every `JOB` and `RUN` row has expired; today's skills are not counted twice (frozen `DAY` rows plus today's `JOB` rows).
- Log parsing tested against real sample lines.
- `npm run build`: both bundles within budget.
- `web`: `npm run build` produces `out/`; check the page against the sample JSON.
- After deploy: run the crawler once for real, compare `data/dashboard.json` with the logs, open the CloudFront URL, and confirm direct S3 access is denied.
