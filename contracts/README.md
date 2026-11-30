# Contracts

The JSON Schemas in this folder are the source of truth for everything that crosses a function boundary. Both sides test against the same files in `fixtures/`, so a change on one side that the other does not accept fails CI.

| Contract                                                     | Producer                                 | Consumer                    | Carried by                            |
| ------------------------------------------------------------ | ---------------------------------------- | --------------------------- | ------------------------------------- |
| [`job-matched.v1`](job-matched.v1.schema.json)               | crawler (Go)                             | processor (Node)            | SQS message body, one message per job |
| [`crawler-request.v1`](crawler-request.v1.schema.json)       | EventBridge Scheduler, deploy smoke test | crawler                     | Lambda invoke payload                 |
| [`crawler-response.v1`](crawler-response.v1.schema.json)     | crawler                                  | smoke test, humans          | Lambda invoke result                  |
| [`processor-response.v1`](processor-response.v1.schema.json) | processor                                | Lambda event source mapping | `SQSBatchResponse` (AWS shape)        |

The processor's request is the AWS `SQSEvent`; each `Records[].body` is a `job-matched` message. Every message also carries the SQS message attributes `contract=job-matched` and `version=1`, but they are only for observability: the body is authoritative.

## Where each side checks them

- **Go:** [crawler/internal/contract](../crawler/internal/contract) holds the structs and `Validate()`. `contract_test.go` validates every fixture, and the messages `run.Run` actually produces, against these schema files.
- **Node:** [src/contracts.ts](../src/contracts.ts) holds the Zod schemas. [test/contracts.test.ts](../test/contracts.test.ts) parses every fixture and compares the Zod schema's required keys and enums with the JSON Schema.

Fixture names say what is expected: `<contract>.v<N>.valid-*.json` must be accepted, `<contract>.v<N>.invalid-*.json` must be rejected.

## Changing a contract

- **Adding an optional field** keeps the version. Add it to the schema, to both implementations and to a `valid-*` fixture. Deploy the consumer first, because `additionalProperties: false` makes the old consumer reject the new field.
- **Anything else** (removing or renaming a field, making it required, narrowing a type or range) is a new version: add `job-matched.v2.schema.json` and its fixtures, make the processor accept v1 and v2, deploy, switch the crawler to v2, then drop v1.
- The processor reports a message with an unknown `contract` or `version` as a batch item failure. SQS retries it `maxReceiveCount` times, then moves it to the DLQ, which raises an alarm. Nothing is dropped silently.

## Limits worth knowing

- `job.description` is at most 8000 **code points**, which is how JSON Schema's `maxLength` counts. This is not JavaScript's `string.length`, which counts an emoji as 2. Go counts with `utf8.RuneCountInString` and Zod with a code-point refine. The `*-astral-description` fixtures (8000 and 8001 emoji) keep the two counts from drifting apart. The crawler cuts on a rune boundary, which keeps every message far below the SQS size limit. The scorer uses at most 6000 characters, and the sheet does not store it.
- The dedup key is `source#company#id` (see `jobKey` in [src/seen.ts](../src/seen.ts)), so `id` must be stable for a posting.
