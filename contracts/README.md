# Contracts

The JSON Schemas in this folder are the source of truth for everything that crosses a function boundary. Both sides test against the same files in `fixtures/`, so a change on one side that the other does not accept fails CI.

| Contract                                                     | Producer                                 | Consumer                    | Carried by                            |
| ------------------------------------------------------------ | ---------------------------------------- | --------------------------- | ------------------------------------- |
| [`job-matched.v1`](job-matched.v1.schema.json)               | crawler (Go)                             | processor (Node)            | SQS message body, one message per job |
| [`crawler-request.v1`](crawler-request.v1.schema.json)       | EventBridge Scheduler, deploy smoke test | crawler                     | Lambda invoke payload                 |
| [`crawler-response.v1`](crawler-response.v1.schema.json)     | crawler                                  | smoke test, humans          | Lambda invoke result                  |
| [`processor-response.v1`](processor-response.v1.schema.json) | processor                                | Lambda event source mapping | `SQSBatchResponse` (AWS shape)        |
| [`dashboard.v1`](dashboard.v1.schema.json)                   | dashboard Lambda (not built yet)         | public page (not built yet) | S3 `data/dashboard.json`              |

The processor's request is the AWS `SQSEvent`; each `Records[].body` is a `job-matched` message. Every message also carries the SQS message attributes `contract=job-matched` and `version=1`, but they are only for observability: the body is authoritative.

## Where each side checks them

- **Go:** [crawler/internal/contract](../crawler/internal/contract) holds the structs and `Validate()`. `contract_test.go` validates every fixture, and the messages `run.Run` actually produces, against these schema files.
- **Node:** [src/contracts.ts](../src/contracts.ts) holds the Zod schemas. [test/contracts.test.ts](../test/contracts.test.ts) parses every fixture and compares the Zod schema with the JSON Schema: types, required keys, enums, formats, numeric and length limits, `additionalProperties`. It does not compare `pattern` (Zod spells regexes its own way), so every pattern needs fixtures. It resolves `$ref` and treats the different spellings of a nullable field as equal. It fails on anything it cannot compare: a keyword it does not know (`uniqueItems`, `multipleOf`, `allOf`, `additionalProperties` other than `false`, …; teach `shape()` first), a limit next to a `$ref` or a `oneOf`/`anyOf` (put it inside the `$defs` entry or the branch instead), or union branches of the same type.

`dashboard.v1` has no Go side. The Go tests still validate its fixtures against the schema, so the fixtures are checked by a second validator. See [docs/dashboard.md](../docs/dashboard.md) for what fills each field.

Fixture names say what is expected: `<contract>.v<N>.valid-*.json` must be accepted, `<contract>.v<N>.invalid-*.json` must be rejected.

## Changing a contract

- **Adding an optional field** keeps the version. Add it to the schema, to both implementations and to a `valid-*` fixture. Deploy the consumer first, because `additionalProperties: false` makes the old consumer reject the new field.
- **Anything else** (removing or renaming a field, making it required, narrowing a type or range) is a new version: add `job-matched.v2.schema.json` and its fixtures, make the processor accept v1 and v2, deploy, switch the crawler to v2, then drop v1.
- The processor reports a message with an unknown `contract` or `version` as a batch item failure. SQS retries it `maxReceiveCount` times, then moves it to the DLQ, which raises an alarm. Nothing is dropped silently.

## Limits worth knowing

- `job.description` is at most 8000 **code points**, which is how JSON Schema's `maxLength` counts. This is not JavaScript's `string.length`, which counts an emoji as 2. Go counts with `utf8.RuneCountInString` and Zod with `text()` in `src/contracts.ts`, which counts code points and declares its `maxLength` so the drift check compares it. Use `text()`, never `z.maxLength`, for any string limit. The `*-astral-description` fixtures (8000 and 8001 emoji) keep the two counts from drifting apart. The crawler cuts on a rune boundary, which keeps every message far below the SQS size limit. The scorer uses at most 6000 characters, and the sheet does not store it.
- `dashboard.v1` text is public, so it is capped in code points: `runId` 128, job `company`/`title`/`location` 300, `advice` 1000 (`DASHBOARD_LIMITS`). The producer cuts values to fit. `valid-at-limits` and `invalid-astral-title-too-long` pin the counting.
- `dashboard.v1` timestamps carry a `pattern` as well as `format: date-time`: upper-case `T`/`Z`, seconds required, no leap second, hours and offsets within 00–23:59. That is what `toISOString()` writes and what Zod accepts; plain `date-time` also allows `t`, `z` and `:60`. The pattern holds on its own, because a validator may treat `format` as an annotation only; just a day the month lacks (`02-30`) needs `format`. A test in `test/contracts.test.ts` checks the pattern alone against Zod. Counts stop at 2^53 − 1, as `z.int()` does. `job-matched.v1` keeps plain `date-time`: Zod is stricter there, which the crawler never hits.
- The dedup key is `source#company#id` (see `jobKey` in [src/seen.ts](../src/seen.ts)), so `id` must be stable for a posting.
