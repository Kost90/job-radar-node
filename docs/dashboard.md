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
processor ─logs─┼─ subscription filter ─> dashboard Lambda (Node) ─> S3 data/dashboard.json
processor ─PutItem job─> DynamoDB job-radar-dashboard ──read──┘                    │
                                   browser <── CloudFront <── S3 (site + data) <───┘
```

## Decisions

| Decision | Why |
| --- | --- |
| A third Lambda builds the JSON | One writer; a dashboard failure never affects the pipeline |
| Timings come from the `platform.report` log line | A function cannot measure its own cold start and duration accurately, and a crash would record nothing |
| Run counts come from existing log lines | The crawler needs no change and no new permissions |
| The processor writes jobs to DynamoDB, not S3 | Its bundle is about 863 KB of a 1024 KB budget; the DynamoDB client is already in it |
| Daily history is kept | Logs expire after 14 days, so unsaved history cannot be rebuilt; the data is tiny |

## Data sources

| Data | Source |
| --- | --- |
| fetched, matched, enqueued, failed boards | crawler log `run finished` / `run failed` (`crawler/internal/run/run.go`): `runId`, `dryRun`, `fetched`, `matched`, `enqueued`, `failed` |
| written, AI scored, tokens, cost | processor log `batch finished` / `batch failed` (`src/handler.ts`): `received`, `written`, `aiScored`, `inputTokens`, `outputTokens`, `llmCostUsd`, `runIds` |
| cold start, duration, status | `platform.report`: `record.requestId`, `record.metrics.initDurationMs` (cold starts only), `record.metrics.durationMs`, `record.status` |
| job details and advice | processor, written after the sheet append |
| skills | the `skills: …` entry of `match.reasons` |

## DynamoDB table `job-radar-dashboard`

Hash key `kind`, range key `id`, provisioned 5 RCU / 5 WCU, no TTL.

- `JOB` / `jobKey()` from `src/seen.ts`: date, company, title, location, url, source, keyword score, AI score, recommendation, advice, skills.
- `RUN` / `<function>#<requestId>`: merged with `UpdateItem`, so log lines can arrive in any order and a repeated delivery does not count twice.

## Rules for building the JSON

- Exclude deploy smoke tests: crawler `dryRun: true`, processor `received: 0`.
- "Last run" is one crawler run plus every processor batch whose `runIds` contains it.
- Merge skill aliases: `node.js`/`nodejs`, `postgres`/`postgresql`, `react`/`reactjs`, `next.js`/`nextjs`, `rest api`/`rest apis`.
- `recentJobs` holds the last 30; `daily` has one entry per UTC date.
- Upload with `Cache-Control: max-age=300`.
- Times are in seconds, cost in USD. `null` means "no value yet".
- Cut public text to `DASHBOARD_LIMITS` (`src/contracts.ts`), counted in code points: job company, title and location 300, advice 1000, `runId` 128. Validate the document with `DashboardV1Schema` before uploading.

## Limits

- Totals start from zero at deployment.
- `fetched` and `matched` count the same posting again on later days (jobs stay eligible for 7 days). Label them "postings scanned" and "matches". Only `written` counts unique new jobs.
- Only `skillKeywords` from `profile.json` can appear in the skills chart.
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
- [ ] **2. Processor.** Optional `dashboard` dependency in `ProcessDeps` (`src/process.ts`) with a DynamoDB implementation, wired in `src/handler.ts`. A failed write is a warning.
- [ ] **3. Dashboard Lambda.** `src/dashboard/` (handler, Zod parsing of log lines, pure `buildDashboard()`); second bundle in `scripts/build.mjs` with its own output folder; add `@aws-sdk/client-s3`.
- [ ] **4. Terraform.** `infra/dashboard.tf` (table, function, role, log group, subscription filters), `infra/web.tf` (bucket, CloudFront, OAC, default root object), processor `PutItem` in `iam.tf`, the function in `alarms.tf`, outputs for bucket, distribution id and URL.
- [ ] **5. Bootstrap IAM** (`infra/bootstrap/github-oidc.tf`, applied by hand before merging). S3 on `job-radar-web-*` only (`job-radar-*` would include the state bucket), CloudFront, subscription-filter reads for the plan role.
- [ ] **6. Frontend.** `web/` with App Router, TypeScript and `output: 'export'`: stat tiles, charts, jobs table, skills chart. Sample JSON in `web/public/data/` for local work.
- [ ] **7. CI/CD.** A `web` job in `ci.yml`. In `deploy.yml`, build `web/` before AWS credentials are configured; after apply run `aws s3 sync web/out s3://<bucket> --delete --exclude "data/*"` and a CloudFront invalidation.
- [ ] **8. Docs.** `CLAUDE.md`, `README.md`, `.gitignore` (`web/.next`, `web/out`).

## Verification

- `npm run typecheck && npm run lint && npm test`; Go checks unchanged.
- Tests for `buildDashboard()`: smoke-test exclusion, out-of-order and duplicate log lines, a run with several batches, an empty table.
- Log parsing tested against real sample lines.
- `npm run build`: both bundles within budget.
- `web`: `npm run build` produces `out/`; check the page against the sample JSON.
- After deploy: run the crawler once for real, compare `data/dashboard.json` with the logs, open the CloudFront URL, and confirm direct S3 access is denied.
