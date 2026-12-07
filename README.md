job-radar
![deploy](https://github.com/Kost90/job-radar-node/actions/workflows/deploy.yml)
![gitleaks](https://github.com/Kost90/job-radar-node/actions/workflows/gitleaks.yml)

A daily serverless job radar: pulls postings from the public Greenhouse, Ashby and Workable APIs,
filters them against my profile, asks Claude whether each new one fits my resume and whether the
resume needs tailoring for it, writes everything to Google Sheets and sends a one-line summary to
Telegram. Runs once a day on AWS Lambda for about $0.x a month.

How it works

Two functions with a queue between them: a Go crawler that does the fetching and filtering, and a
Node processor that does everything with state, secrets and the LLM.

```mermaid
flowchart LR
S[EventBridge Scheduler<br/>07:00 Europe/London] -->|async invoke| CR[Lambda job-radar-crawler<br/>Go, provided.al2023, arm64]
CR -->|GET postings| ATS[Greenhouse / Ashby / Workable]
CR -->|job-matched v1<br/>one message per job| Q[[SQS job-radar-jobs]]
Q -->|batch ≤ 100, window 60 s| PR[Lambda job-radar-processor<br/>Node.js 24, arm64]
Q -.->|after 3 failed deliveries| DLQ[[SQS job-radar-jobs-dlq]]
PR -->|conditional PutItem: pending → done| D[(DynamoDB<br/>seen jobs, TTL 40 days)]
PR -->|resume JSON + new job| C[Claude API<br/>claude-haiku-5-5]
PR -->|append rows| G[Google Sheets]
PR -->|N new jobs| T[Telegram bot]
PR -.->|secrets, resume| P[SSM Parameter Store]
CR & PR & DLQ -.->|Errors / messages visible| A[CloudWatch alarms] --> N[SNS email]
GH[GitHub Actions] -->|OIDC, terraform apply| CR & PR
```

Crawler (Go): crawl every configured company, 4 at a time; keep jobs that match title, location and
skills; drop repeats of a URL; send each match to SQS as a `job-matched` message.

Processor (Node), per batch:
Claim new jobs in DynamoDB with a conditional write: a job is processed once, even when SQS delivers
a message twice. A claim is "pending" until the job is in the sheet, then "done"; a pending claim
older than two function timeouts can be taken again, so a crash mid-run never loses a job.
Send each new job (max 50 a day, counted in DynamoDB across batches and retries) with the resume as JSON to Claude. Structured output:
score 0-100, apply_as_is / tailor_resume / skip, one or two sentences of advice, gaps.
Append to the sheet. If this fails, the claims are released and the batch fails: SQS delivers it again.
Send "N new jobs" with the split by recommendation to Telegram. A Telegram failure is only a warning.

Contracts

Everything that crosses a function boundary is a versioned JSON Schema in [contracts/](contracts/):
the SQS message (`job-matched.v1`), the crawler's request and response, and the processor's
`SQSBatchResponse`. Go and Node test against the same fixtures, so drift on either side fails CI.
See [contracts/README.md](contracts/README.md) for how to change one.

Decisions
Decision Why
Lambda + EventBridge Scheduler, not a server One run a day: pay for ~1 minute, not 24 hours
Crawler in Go, processor in Node Crawling is I/O and parsing with no state or secrets; the processor keeps the tested LLM, Sheets and Telegram code
SQS between them, one message per job Retries per job, a bad message goes to a DLQ alone, the crawler never waits on the LLM
DynamoDB claim with pending → done SQS is at-least-once: the claim is the dedup, and a dead run's claim goes stale instead of losing the job
DynamoDB provisioned 1 RCU / 5 WCU Inside the always-free tier; on-demand is not free
SSM Parameter Store, not Secrets Manager Standard parameters are free; secrets never enter Terraform state
GitHub OIDC, no AWS keys in GitHub Short-lived credentials, plan role is read-only, apply role works only from main
Resume as validated JSON, no contact details Explicit fields for the model, a typo fails the cold start, no PII sent to the API
LLM after the dedupe, with a per-run cap Cost scales with new jobs (a few a day), not with the crawl (thousands)
Advice, not rewritten resumes The model says what to tailor; it never writes experience I do not have
Structured outputs + zod Valid JSON by construction; ranges the schema cannot express are clamped in code
Plain fetch, no SDKs for Claude, Sheets, Telegram Bundle stays under 1 MB, cold start stays short

Run locally

```bash
npm ci
cp .env.example .env # fill in; RESUME_FILE points to a resume.json outside the repo
npm run crawl                                  # Go crawler, dry run: prints the best matches, saves them to jobs.ndjson
npm run crawl:score                            # crawl, then (only if it succeeded) the dry run below
npm run dev -- --input jobs.ndjson --dry-run   # Node processor + AI scoring: claims in memory, results to results-dd-mm-yyyy.ndjson
go run -C crawler ./cmd/local -print | npm run dev -- --dry-run   # the same, piped
npm run try:llm -- --input jobs.ndjson         # prompt playground, writes nothing
npm test && npm run test:crawler
```

Deploy
Infrastructure is Terraform in infra/ (state in S3 with native locking). Pull requests get a
plan comment; merges to main apply and run a smoke test of each function: a dashboard rebuild, a crawler
dry run and an empty batch for the processor. One-time setup lives in infra/bootstrap/ (state bucket, OIDC provider,
CI roles); apply it again by hand whenever the CI roles need new permissions.
