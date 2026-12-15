# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm ci                          # install dependencies
npm run typecheck               # tsc --noEmit
npm run lint                    # biome check (src, test, scripts, config, contracts)
npm run lint:fix                # biome check --write
npm test                        # Node tests (vitest), incl. contract tests
npm run test:crawler            # Go tests: go test -C crawler ./...
npm run build                   # Node bundles via scripts/build.mjs -> dist/ (processor), dist-dashboard/ (budget 1 MB each)
npm run build:crawler           # crawler binary via scripts/build-crawler.mjs -> crawler/dist/bootstrap
npm run package                 # build + zip the processor

npm run crawl                   # Go crawler locally, dry run (sends nothing); saves matches to jobs.ndjson
npm run crawl:score             # crawl && processor dry run on jobs.ndjson -> results-dd-mm-yyyy.ndjson
npm run dev -- --input jobs.ndjson --dry-run   # processor + AI scoring, claims in memory, results to results-dd-mm-yyyy.ndjson
go run -C crawler ./cmd/local -print | npm run dev -- --dry-run   # the same, piped
npm run dev -- --input jobs.ndjson   # processor on saved messages, writes to the real sheet
npm run try:llm -- --input jobs.ndjson   # LLM prompt playground; writes nothing
npm run dashboard -- --out dashboard.json   # dashboard.json from the real dashboard table; writes nothing

# web/ (its own package.json and lockfile; run inside web/)
npm ci && npm run typecheck && npm run lint && npm test
npm run dev                     # local page on :3000, reads the sample web/public/data/dashboard.json
npm run build                   # static export -> web/out
```

The dev scripts load `.env` (copy from `.env.example`). On Windows, run vitest from a shell whose working directory starts with an uppercase `C:\`: with a lowercase `c:` vitest loads twice and every suite fails with "failed to find the current suite".

## Architecture

A **daily serverless job-radar** on AWS Lambda (arm64), split into two functions with SQS between them. EventBridge Scheduler starts the crawler at 07:00 Europe/London.

```text
Scheduler → crawler (Go) → SQS job-radar-jobs → processor (Node) → DynamoDB / Claude / Sheets / Telegram
                                   └─ after 3 failed deliveries → job-radar-jobs-dlq (alarm)
```

### Contracts (`contracts/`)

JSON Schemas are the source of truth for everything crossing a function boundary: `job-matched.v1` (SQS body, one message per job), `crawler-request.v1`, `crawler-response.v1`, `processor-response.v1` (AWS `SQSBatchResponse`). `contracts/fixtures/<contract>.v<N>.valid-*.json` must be accepted and `invalid-*` rejected by **both** implementations. Changing a contract: see `contracts/README.md` (optional field = same version, consumer first; anything else = new version).

### Crawler (`crawler/`, Go)

`run.Run()` (`internal/run`) is crawl → filter → dedup by URL → sort by score → publish.

1. **Crawl** (`internal/crawl`, `internal/ats`) — Greenhouse, Ashby and Workable board APIs for each company in `internal/config/companies.json`, 4 at a time. A failing board is a warning; every board failing is an error.
2. **Filter** (`internal/filter`) — `MatchJob()` is pure: rejects jobs older than 7 days, whole-word keyword match on title/location/skills from `internal/config/profile.json`, score 40 + 10×skills capped at 100. RE2 has no lookarounds, so `containsWord` scans for ASCII `[a-z0-9]` neighbours by hand.
3. **Publish** (`internal/queue`) — validates every message against the contract, `SendMessageBatch` in chunks of 10, retries entries SQS failed on its side once; anything left is an error (Lambda's async retry re-crawls; the processor's claim drops repeats). Dry run (`{"dryRun": true}`) sends nothing.

`cmd/lambda` is the function (`provided.al2023`, binary `bootstrap`, env `QUEUE_URL`); `cmd/local` runs it on your machine (`-print` writes NDJSON to stdout, `-send` really sends). Config is embedded with `go:embed` and validated at cold start.

### Processor (`src/`, Node.js 24)

`processBatch()` (`src/process.ts`) handles one SQS batch:

1. **Parse** — each body with the Zod `JobMatchedV1Schema` (`src/contracts.ts`). An invalid message is a batch item failure (retried, then DLQ); duplicates within the batch are merged.
2. **Claim** (`src/seen.ts`) — DynamoDB conditional `PutItem`: `attribute_not_exists(job_key) OR (status = pending AND claimed_at < now − CLAIM_STALE_SECONDS)`. Rows without `status` (older ones) count as done. TTL 40 days. `memorySeenStore` for local/dry-run.
3. **AI score** (`src/scoring.ts`) — each new job + resume JSON to Claude via `src/llm.ts`: score 0–100, `apply_as_is | tailor_resume | skip`, advice, gaps. Concurrency 3 per batch. A daily budget (`src/budget.ts`: one atomic counter row `llm-budget#<UTC date>` in the seen table) caps calls at `LLM_MAX_JOBS` per day across batches and redeliveries; jobs over it are written without an AI score. Per-job failures are warnings; a whole-scorer or budget failure falls back to keyword scores.
4. **Write** (`src/sheets.ts`) — append rows to Google Sheets. On failure the claims are released and the batch **throws** a `BatchError` (whole batch redelivered, error alarm); the handler logs `batch failed` with the tokens already spent.
5. **Confirm** — `UpdateItem status = done`. A failure is a warning (worst case: a duplicate row later).
6. **Notify** (`src/notify.ts`) — Telegram summary. Failure is a warning.

`src/handler.ts`: top-level `await` performs all init (SSM reads, Google key validation, resume parse) **at cold start**. The invoke phase takes an `SQSEvent` and returns `{ batchItemFailures }`. `{"Records": []}` exercises the cold start only (deploy smoke test).

### Dashboard (`src/dashboard/`, Node.js 24; design in `docs/dashboard.md`)

A third function, outside the pipeline: CloudWatch Logs subscription filters on the crawler's and processor's log groups invoke it. `handler.ts` merges summary lines and `platform.report` into `RUN` rows (`logs.ts`, `store.ts`) and adds each summary line once to the all-time `TOTAL` row (a transaction that also marks the `RUN` row `counted_at`; never `PutItem` on `TOTAL`), `rebuild.ts` recomputes today's and yesterday's `DAY` rows, `LAST_RUN` and the 7-day Lambda statistics with the pure functions in `build.ts` and uploads `data/dashboard.json` (contract `dashboard.v1`) to S3 with an `If-Match` / `If-None-Match` write, retrying once on a conflict. The processor writes the `JOB` rows (`jobs.ts`). `JOB`, `RUN` and `DAY` rows expire after 21 days; `TOTAL` and `LAST_RUN` never do. Bundle `dist-dashboard/`; S3 code must never be imported from `src/handler.ts`.

### Web (`web/`, Next.js static export)

The public page: `output: "export"` to `web/out`, served from the private web bucket through CloudFront (`infra/web.tf`, missing paths → `/404.html`). The browser fetches `/data/dashboard.json` (validated with Zod in `web/src/lib/schema.ts`), so new data needs no rebuild. `data/` in the bucket belongs to the dashboard function only: the deploy never uploads or deletes it (`web/public/data/` is a local sample). Own `package.json`, lockfile, Biome config and vitest; the root tooling ignores `web/`.

### Configuration

- `crawler/internal/config/companies.json` — `{ ats, slug }` list; `ats` is `greenhouse | ashby | workable`, slug `^[A-Za-z0-9._-]+$`
- `crawler/internal/config/profile.json` — `titleKeywords`, `excludeTitleKeywords`, `skillKeywords`, `locations`, `minScore`
- `config/resume.example.json` — example schema; the real resume lives in SSM Parameter Store (never in the repo)

### Infrastructure (`infra/`)

Terraform (S3 state with native locking): `lambda.tf` (crawler and processor, event source mapping: batch 100, window 60 s, `ReportBatchItemFailures`, max concurrency 2), `sqs.tf` (queue: visibility 6× processor timeout, DLQ after `max_receive_count`), `iam.tf` (one role per function), `alarms.tf` (Errors per function + DLQ), `dashboard.tf` (dashboard table, function, role, log subscription filters, daily rebuild), `web.tf` (private S3 bucket behind CloudFront). `infra/bootstrap/` is one-time setup (state bucket, OIDC provider, CI roles), applied by hand — CI cannot widen its own permissions directly, so new AWS resource types need a bootstrap apply first. PRs get a plan comment; merges to main apply, upload the site (`aws s3 sync web/out` excluding `data/*`, then a `/*` invalidation) and smoke-test all three functions and the site. `ci.yml` has a `processor`, a `web` and a `crawler` job.

### Key design constraints

- **No AWS SDK for Claude, Sheets, or Telegram** — raw `fetch` only; the processor bundle stays under 1 MB.
- **LLM runs after the claim** — cost scales with new jobs (~a few/day), not the crawl (thousands).
- **The crawler has no secrets and no table access** — only `sqs:SendMessage`.
- **Resume is validated JSON in SSM** — a parse error fails the cold start, not mid-run. No PII enters Terraform state.
- **DynamoDB on provisioned capacity** (seen table 1 RCU / 5 WCU, dashboard table 10 / 5); **SSM Standard Parameters**; **SQS** idle polling stays inside the free tier.

## Working mode: pair programming

The owner writes the core business logic themselves (to keep their skills and stay fully in context); Claude pairs with them to speed things up. This applies to the whole project: the Next.js front end (Atomic Design: atoms / molecules / organisms / templates / pages) and the pipelines (crawler, processor, dashboard, infra).

- **Claude writes, without being asked each time:**
  - Boilerplate and configs (tsconfig, biome, next.config, tailwind, CI, Terraform scaffolding, build scripts), folder/project scaffolding, types and interfaces.
  - Front end: presentational UI components (atoms, molecules, organisms without logic).
  - Pipelines: test setups (fixtures, stubs for `ProcessDeps`, `Llm`, `SeenStore`, `run.Deps`, `httptest` helpers, vitest/Go harnesses), the tests themselves, and sometimes validation (Zod schemas, boundary checks) and other boilerplate the owner asks for.
- **The owner writes the business logic:**
  - Front end: forms (state, validation, submit), data fetching (fetch, server actions, hooks, caching), state management.
  - Pipelines: filtering/scoring rules, claim/dedup logic, LLM prompting and result handling, crawl/ATS parsing, queue publishing, sheet/notify writing, dashboard aggregation.
- For the owner's parts Claude does **not** write code into files. It advises step by step: approach, order of steps, pitfalls, edge cases, short snippets in chat only when they help, and reviews the owner's code when asked.
- Mixed tasks: Claude builds the shell (UI with marked props/handlers, function signatures and stubs to fill in) and says what is left for the owner.
- If unsure which side a piece falls on, ask. When the owner explicitly asks Claude to write a specific piece (e.g. "write this validation"), do it.
- The conventions below (typecheck, lint, tests, contracts) apply to the owner's code too; Claude may run them and report results.

## Code conventions

- Before a task is done: `npm run typecheck && npm run lint && npm test`, and for Go `gofmt -l crawler` (empty), `go vet ./...`, `go test ./...` in `crawler/`.
- Validate all external data at the boundary: ATS responses (Go: pointer fields + required checks), SSM values, SQS bodies and LLM output (Zod). Inside each function trust the types.
- Every outbound call has a timeout: `AbortSignal.timeout(...)` in Node, a `context.WithTimeout` per request in Go. No unbounded waits inside Lambda.
- HTTP rules are the same in both languages (`src/lib/http.ts`, `crawler/internal/httpx`): 15 s per request, 2 retries with full-jitter backoff (base 500 ms), `Retry-After` honoured, retry only 408/429/5xx/network/timeout, error message = status + label + first 500 bytes of the body, user-agent `job-radar/0.1 (personal project)`.
- Error handling: per-job failures are caught and counted; per-board failures in the crawler are warnings.
- Logging: structured JSON (Powertools Logger in Node, `log/slog` JSON in Go); never log resume content, prompts, API keys, job descriptions, message bodies or full LLM responses.
- No new runtime dependencies without a reason — processor bundle < 1 MB, crawler binary < 20 MB. Go test-only dependencies stay in `_test.go` files or `schematest`.

## Testing

- Node tests live in `test/**/*.test.ts` (vitest, root `npm test` runs only `test/`), web tests in `web/test/**` (`npm test` inside `web/`); Go tests next to the code (`*_test.go`), table-driven.
- Stub external services through `ProcessDeps`, the `Llm` interface and `SeenStore` (Node) or `run.Deps`, `ats.Source`, `queue.SQSAPI` and `httptest` (Go) — not by mocking `fetch` globally.
- Pure functions (`MatchJob`, dedup, `htmltext.ToText`) get table-driven tests.
- Contract tests: `test/contracts.test.ts` (fixtures + Zod vs JSON Schema drift check) and `crawler/internal/contract`, `crawler/internal/run` (fixtures and real `Run` output validated against the schema files).
