import { Logger } from '@aws-lambda-powertools/logger';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { S3Client } from '@aws-sdk/client-s3';
import type { Context } from 'aws-lambda';
import * as z from 'zod/mini';
import { decodeAwsLogs, type EnvelopeResult, patchesFromEnvelope } from './logs.ts';
import { s3Objects } from './objects.ts';
import { rebuild } from './rebuild.ts';
import { dynamoDashboardStore, type MergeResult } from './store.ts';

/**
 * The dashboard function (docs/dashboard.md). CloudWatch Logs subscription filters on the crawler's and the
 * processor's log groups invoke it with their log lines; it merges them into `RUN` rows, adds them to the
 * all-time counters in `TOTAL`, recomputes today's and yesterday's `DAY` rows and the last run, and uploads
 * data/dashboard.json (contracts/dashboard.v1). It never touches the pipeline: a failure here only leaves the page a
 * little older.
 */

// ---- init phase ----

const nonEmpty = z.string().check(z.minLength(1));
const env = z
  .object({
    DASHBOARD_TABLE_NAME: nonEmpty,
    BUCKET_NAME: nonEmpty,
    DATA_KEY: z._default(nonEmpty, 'data/dashboard.json'),
    CRAWLER_LOG_GROUP: nonEmpty,
    PROCESSOR_LOG_GROUP: nonEmpty,
  })
  .parse(process.env); // a missing variable fails the cold start with a clear message

const logger = new Logger({ serviceName: 'job-radar-dashboard' });
const store = dynamoDashboardStore({ client: new DynamoDBClient({}), tableName: env.DASHBOARD_TABLE_NAME });
const objects = s3Objects({ client: new S3Client({}), bucket: env.BUCKET_NAME, key: env.DATA_KEY });
const groups = { crawler: env.CRAWLER_LOG_GROUP, processor: env.PROCESSOR_LOG_GROUP };

// ---- invoke phase ----

/** A subscription delivery, or `{}` to rebuild without new lines (manual runs and the deploy smoke test). */
const EventSchema = z.object({ awslogs: z.optional(z.object({ data: nonEmpty })) });

export const handler = async (event: unknown, context: Context): Promise<void> => {
  logger.addContext(context);
  const { awslogs } = EventSchema.parse(event);

  let logs: EnvelopeResult | undefined;
  let merged: MergeResult = { applied: 0, stale: 0, counted: 0 };
  if (awslogs) {
    const envelope = decodeAwsLogs(awslogs.data);
    logs = patchesFromEnvelope(envelope, groups);
    if (envelope.messageType === 'DATA_MESSAGE' && !logs.fn) {
      logger.warn('log group is not the crawler or the processor', { logGroup: envelope.logGroup });
    }
    // a summary line whose shape changed: the numbers are lost until the parser follows
    for (const error of logs.invalid.slice(0, 5)) logger.warn('log line breaks its expected shape', { error });
    merged = await store.mergeRuns(logs.patches);
  }
  const lines = {
    logGroup: logs?.fn,
    events: logs?.events ?? 0,
    merged: merged.applied,
    stale: merged.stale,
    counted: merged.counted,
    skipped: logs?.skipped ?? 0,
    invalid: logs?.invalid.length ?? 0,
  };

  // a delivery without a line the dashboard reads (warnings, platform.start) cannot change the page: no reads, no writes.
  // One whose lines are all stale still rebuilds: it can be Lambda's retry after an attempt that wrote older numbers to
  // DAY and then failed
  if (logs && logs.patches.length === 0) {
    logger.info('nothing to rebuild', lines);
    return;
  }

  const result = await rebuild({ store, objects });
  for (const err of result.countFailures.slice(0, 5)) {
    logger.warn('line not added to TOTAL yet', { error: err instanceof Error ? err.message : String(err) });
  }
  logger.info('dashboard rebuilt', {
    ...lines,
    runs: result.runs,
    jobs: result.jobs,
    days: result.days,
    daysWritten: result.daysWritten,
    daysRemoved: result.daysRemoved,
    lastRunWritten: result.lastRunWritten,
    lambdasWritten: result.lambdasWritten,
    recounted: result.recounted,
    attempts: result.attempts,
  });
};
