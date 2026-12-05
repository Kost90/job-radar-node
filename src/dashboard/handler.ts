import { Logger } from '@aws-lambda-powertools/logger';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { S3Client } from '@aws-sdk/client-s3';
import type { Context } from 'aws-lambda';
import * as z from 'zod/mini';
import { decodeAwsLogs, type EnvelopeResult, patchesFromEnvelope } from './logs.ts';
import { s3Objects } from './objects.ts';
import { rebuild } from './rebuild.ts';
import { dynamoDashboardStore } from './store.ts';

/**
 * The dashboard function (docs/dashboard.md). CloudWatch Logs subscription filters on the crawler's and the
 * processor's log groups invoke it with their log lines; it merges them into `RUN` rows, recomputes today's and
 * yesterday's `DAY` rows and uploads data/dashboard.json (contracts/dashboard.v1). It never touches the pipeline:
 * a failure here only leaves the page a little older.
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
  const { awslogs } = EventSchema.parse(event); // not an object: fail loudly

  let logs: EnvelopeResult | undefined;
  let merged = { applied: 0, stale: 0 };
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
    skipped: logs?.skipped ?? 0,
    invalid: logs?.invalid.length ?? 0,
  };

  // a delivery that changed no RUN row (warnings, platform.start, a repeat) cannot change the page: no reads, no writes
  if (awslogs && merged.applied === 0) {
    logger.info('nothing to rebuild', lines);
    return;
  }

  const result = await rebuild({ store, objects });
  logger.info('dashboard rebuilt', {
    ...lines,
    runs: result.runs,
    jobs: result.jobs,
    days: result.days,
    daysWritten: result.daysWritten,
    attempts: result.attempts,
  });
};
