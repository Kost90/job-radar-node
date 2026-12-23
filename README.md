# Job Radar

[![ci](https://github.com/Kost90/job-radar-node/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Kost90/job-radar-node/actions/workflows/ci.yml)
[![deploy](https://github.com/Kost90/job-radar-node/actions/workflows/deploy.yml/badge.svg?branch=main)](https://github.com/Kost90/job-radar-node/actions/workflows/deploy.yml)
[![gitleaks](https://github.com/Kost90/job-radar-node/actions/workflows/gitleaks.yml/badge.svg?branch=main)](https://github.com/Kost90/job-radar-node/actions/workflows/gitleaks.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A serverless pipeline that scans the job boards of 180 companies, keeps the postings that match my profile, and asks Claude whether each new one fits my resume. Results go to Google Sheets and Telegram, and the statistics of every run to a public dashboard.

**[Live dashboard](https://d33g51rhl8406u.cloudfront.net/?range=21)**

[![Job Radar dashboard: run totals, daily activity, Lambda timings and AI usage](docs/images/dashboard.png)](https://d33g51rhl8406u.cloudfront.net/?range=21)

One run fetches about 16,000 postings in about 45 seconds and matches about 20. Only jobs not seen before reach the LLM, at about $0.0005 each. Numbers are from the dashboard, December 2026.

## Highlights

- **Two languages, one contract.** A Go crawler and a Node.js processor exchange versioned JSON Schema messages. Both test against the same fixtures, so drift on either side fails CI.
- **Safe on at-least-once delivery.** SQS can deliver a message twice and a function can die halfway. A conditional write in DynamoDB claims each job, and a claim left by a dead run expires, so the job is picked up again.
- **Bounded LLM spend.** The model sees only new jobs, and an atomic daily counter caps the calls across batches and retries.
- **Failures stay contained.** One broken board, a bad message, a Telegram outage or a dashboard error does not stop the rest of the run.
- **No stored cloud keys.** GitHub Actions deploys through OIDC with separate plan and apply roles. All infrastructure is Terraform.

## Architecture

```mermaid
flowchart LR
  S[EventBridge Scheduler] --> CR[Crawler Lambda<br/>Go]
  ATS[Greenhouse / Ashby / Workable] -->|postings| CR
  CR -->|one message per job| Q[[SQS queue]]
  Q -->|batches| PR[Processor Lambda<br/>Node.js]
  Q -.->|3 failed deliveries| DLQ[[Dead-letter queue]]
  PR <-->|claim, confirm| SEEN[(DynamoDB<br/>seen jobs)]
  PR <-->|resume + job| AI[Claude API]
  PR --> G[Google Sheets]
  PR --> T[Telegram]
  PR -->|job rows| DT[(DynamoDB<br/>dashboard)]
  CR & PR -.->|logs| DB[Dashboard Lambda<br/>Node.js]
  DB <--> DT
  DB -->|dashboard.json| S3[(S3)]
  S3 --> CF[CloudFront] --> W[Next.js page]
```

CloudWatch alarms on function errors and on the dead-letter queue send an email.

### Crawler (Go)

Fetches every company's board, 4 at a time, and keeps recent jobs that match on title, location and skills. It drops repeated URLs and sends one `job-matched` message per job to SQS. It has no secrets and no database access.

### Processor (Node.js)

For each SQS batch:

1. **Claim** new jobs in DynamoDB. A claim is `pending` until the job is in the sheet, then `done`.
2. **Score** each new job against the resume with Claude: a 0–100 score, `apply_as_is` / `tailor_resume` / `skip`, short advice and gaps. If scoring fails, the job keeps its keyword score.
3. **Write** the rows to Google Sheets. If this fails, the claims are released and SQS delivers the batch again.
4. **Confirm** the claims, then send a Telegram summary and save the jobs for the dashboard.

### Dashboard (Node.js and Next.js)

A third Lambda receives the other two functions' log lines, aggregates them in DynamoDB and publishes one JSON file to S3. The page is a static export that fetches this file, so new data needs no rebuild. Details: [docs/dashboard.md](docs/dashboard.md) and [web/README.md](web/README.md).

## Tech stack

| Area | Tools |
| --- | --- |
| Crawler | Go 1.27, AWS SDK for Go v2, `log/slog` |
| Processor and dashboard function | Node.js 24, TypeScript, Zod, Powertools for AWS Lambda, esbuild |
| Web | Next.js 16, React 19, Tailwind CSS 4, shadcn/ui |
| AWS | Lambda (arm64), SQS, DynamoDB, EventBridge Scheduler, SSM Parameter Store, S3, CloudFront, CloudWatch |
| Delivery | Terraform, GitHub Actions with OIDC, gitleaks |
| Tests | Vitest, Go `testing`, JSON Schema contract tests |

## Design decisions

| Decision | Why |
| --- | --- |
| Lambda and a scheduler, not a server | The pipeline works for a few minutes a day |
| Crawler in Go, processor in Node.js | Crawling is concurrent I/O and parsing with no state or secrets; state, secrets and the LLM stay in one function |
| SQS between them, one message per job | A bad message goes to the dead-letter queue alone, and the crawler never waits for the LLM |
| Claims with `pending` → `done` | Deduplicates repeated deliveries without losing jobs when a run dies |
| LLM after deduplication, with a daily cap | Cost follows the few new jobs, not the thousands crawled |
| Advice, not rewritten resumes | The model says what to put forward; it never invents experience |
| Structured outputs, validated with Zod | The API enforces the JSON shape; code clamps the ranges the schema cannot express |
| Plain `fetch` for Claude, Sheets and Telegram | Keeps the processor bundle under 1 MB; the build fails above that |
| SSM Parameter Store, not Secrets Manager | Standard parameters are free, and secrets stay out of the Terraform state |
| Resume as validated JSON without contact details | A typo fails the cold start, and no name, email or phone goes to the API |

## Repository layout

```text
crawler/     Go crawler: Lambda and local commands
src/         Node.js processor; src/dashboard/ is the dashboard function
web/         Next.js dashboard page
contracts/   JSON Schemas and the fixtures shared by both languages
infra/       Terraform; infra/bootstrap/ is the one-time setup
test/        Node.js tests (Go tests sit next to the code)
docs/        dashboard design
```

## Run locally

You need Node.js 24 and Go 1.27. The crawler and the page need no accounts or keys.

```bash
npm ci
npm run crawl                 # crawl the boards, print the matches, save them to jobs.ndjson

cd web && npm ci && npm run dev   # the page on http://localhost:3000 with sample data
```

To score the matches with Claude, copy `.env.example` to `.env`, set `ANTHROPIC_API_KEY`, and point `RESUME_FILE` to a JSON file shaped like [config/resume.example.json](config/resume.example.json). Then, from the repository root:

```bash
npm run crawl:score           # crawl and score; writes results-dd-mm-yyyy.ndjson, not the real sheet
```

To follow your own companies and skills, edit `companies.json` and `profile.json` in [crawler/internal/config/](crawler/internal/config/).

## Tests

```bash
npm run typecheck && npm run lint && npm test   # Node.js, including contract tests
npm run test:crawler                            # Go
cd web && npm run typecheck && npm run lint && npm test
```

## Deployment

A pull request gets the Terraform plan as a comment. A merge to `main` runs the checks, applies the plan, uploads the site and smoke-tests all three functions and the page. The state bucket, OIDC provider and CI roles in [infra/bootstrap/](infra/bootstrap/) are applied by hand, so CI cannot change its own permissions directly.

The daily schedule (07:00 London time) is off by default; set `schedule_enabled = true` to turn it on.

## License

[MIT](LICENSE)
