import * as z from 'zod/mini';

// The Node side of /contracts. The JSON Schemas there are the source of truth;
// test/contracts.test.ts checks these schemas against them and against the shared fixtures.

export const ATS_NAMES = ['greenhouse', 'ashby', 'workable'] as const;
export type AtsName = (typeof ATS_NAMES)[number];

/**
 * In code points, as JSON Schema's maxLength counts: not string.length, which counts UTF-16 units
 * and would reject an emoji-heavy description the schema accepts. The crawler cuts descriptions to fit.
 */
export const MAX_DESCRIPTION = 8000;
const codePoints = (s: string) => {
  let n = 0;
  for (const _ of s) n++;
  return n;
};

const nonEmpty = z.string().check(z.minLength(1));
const timestamp = z.iso.datetime({ offset: true });

export const JobSchema = z.strictObject({
  source: z.enum(ATS_NAMES),
  company: nonEmpty,
  id: nonEmpty,
  title: nonEmpty,
  location: z.string(),
  url: z.string().check(z.regex(/^https?:\/\//)),
  description: z
    .string()
    .check(z.refine((s) => codePoints(s) <= MAX_DESCRIPTION, `more than ${MAX_DESCRIPTION} code points`)),
  updatedAt: timestamp,
});

/** contracts/job-matched.v1.schema.json: the body of every SQS message the processor reads. */
export const JobMatchedV1Schema = z.strictObject({
  contract: z.literal('job-matched'),
  version: z.literal(1),
  runId: z.string().check(z.minLength(1), z.maxLength(128)),
  crawledAt: timestamp,
  job: JobSchema,
  match: z.strictObject({
    score: z.int().check(z.gte(0), z.lte(100)),
    reasons: z.array(z.string()).check(z.maxLength(10)),
  }),
});

export type Job = z.infer<typeof JobSchema>;
export type JobMatchedV1 = z.infer<typeof JobMatchedV1Schema>;

/** contracts/processor-response.v1.schema.json (AWS SQSBatchResponse). */
export const ProcessorResponseSchema = z.strictObject({
  batchItemFailures: z.array(z.strictObject({ itemIdentifier: nonEmpty })),
});
export type ProcessorResponse = z.infer<typeof ProcessorResponseSchema>;

/** The part of the AWS SQSEvent the processor reads. Not strict: AWS adds attributes over time. */
export const SqsEventSchema = z.object({
  Records: z.array(z.object({ messageId: nonEmpty, body: z.string() })),
});
export type SqsRecord = z.infer<typeof SqsEventSchema>['Records'][number];

export type ParsedMessage = { ok: true; message: JobMatchedV1 } | { ok: false; error: string };

/**
 * Parses one SQS message body. The error names only paths and issue codes, never values:
 * a job posting is untrusted text and does not belong in the logs.
 */
export function parseJobMatched(body: string): ParsedMessage {
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    return { ok: false, error: 'body is not JSON' };
  }
  const r = JobMatchedV1Schema.safeParse(raw);
  if (r.success) return { ok: true, message: r.data };
  const issues = r.error.issues.slice(0, 5).map((i) => `${i.path.join('.') || '(root)'}: ${i.code}`);
  return { ok: false, error: issues.join('; ') };
}
