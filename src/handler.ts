import { Logger } from '@aws-lambda-powertools/logger';
import { getParameter } from '@aws-lambda-powertools/parameters/ssm';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import type { Context, SQSBatchResponse } from 'aws-lambda';
import * as z from 'zod/mini';
import { dynamoLlmBudget } from './budget.ts';
import { SqsEventSchema } from './contracts.ts';
import { dynamoDashboardJobs } from './dashboard/jobs.ts';
import { parseServiceAccountKey, rotatingTokenProvider } from './lib/google-auth.ts';
import { anthropic, costUsd } from './llm.ts';
import { telegram } from './notify.ts';
import { BatchError, type BatchSummary, processBatch } from './process.ts';
import { parseResume, resumeForPrompt } from './resume.ts';
import { aiScorer } from './scoring.ts';
import { dynamoSeenStore } from './seen.ts';
import { sheetsSink } from './sheets.ts';

// ---- init phase: runs once per execution environment (cold start), reused by warm invocations ----

const env = z
  .object({
    TABLE_NAME: z.string(),
    // the public dashboard's table (docs/dashboard.md); unset = no dashboard rows
    DASHBOARD_TABLE_NAME: z.optional(z.string().check(z.minLength(1))),
    GOOGLE_KEY_PARAM: z.string(),
    SPREADSHEET_ID: z.string(),
    SHEET_NAME: z._default(z.string(), 'Jobs'),
    ANTHROPIC_KEY_PARAM: z.optional(z.string()),
    RESUME_PARAM: z.optional(z.string()),
    TELEGRAM_TOKEN_PARAM: z.optional(z.string()),
    TELEGRAM_CHAT_PARAM: z.optional(z.string()),
    LLM_MODEL: z._default(z.string(), 'claude-haiku-5-5'),
    // LLM calls per UTC day, across every batch and redelivery
    LLM_MAX_JOBS: z._default(z.string().check(z.regex(/^\d+$/)), '50'),
    // must exceed the function timeout (checked on the first invocation): a younger pending claim may
    // still belong to a live invocation
    CLAIM_STALE_SECONDS: z._default(
      z.string().check(
        z.regex(/^\d+$/),
        z.refine((s) => Number(s) >= 60, 'must be at least 60'),
      ),
      '600',
    ),
  })
  .parse(process.env); // a missing variable fails the cold start with a clear message

const SHEETS_SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
const logger = new Logger({ serviceName: 'job-radar-processor' });
const dynamo = new DynamoDBClient({});
const staleAfterSeconds = Number(env.CLAIM_STALE_SECONDS);
const seen = dynamoSeenStore({ client: dynamo, tableName: env.TABLE_NAME, staleAfterSeconds });
const budget = dynamoLlmBudget({ client: dynamo, tableName: env.TABLE_NAME, maxPerDay: Number(env.LLM_MAX_JOBS) });
const dashboard = env.DASHBOARD_TABLE_NAME
  ? dynamoDashboardJobs({ client: dynamo, tableName: env.DASHBOARD_TABLE_NAME })
  : undefined;

// Powertools caches the value for 15 minutes: warm invocations skip SSM, a rotated key arrives without a redeploy
const secret = (name: string) => async () => {
  const raw = (await getParameter(name, { decrypt: true, maxAge: 15 * 60 }))?.trim(); // a pasted "\n" breaks API keys
  if (!raw) throw new Error(`SSM parameter ${name} is empty`);
  return raw;
};

const readGoogleKey = async () => {
  const raw = await getParameter(env.GOOGLE_KEY_PARAM, {
    decrypt: true,
    maxAge: 15 * 60,
  });
  if (!raw) throw new Error(`SSM parameter ${env.GOOGLE_KEY_PARAM} is empty`);
  return raw;
};

// fail at init: wrong parameter name, missing permission, or a malformed key
parseServiceAccountKey(await readGoogleKey());

const sink = sheetsSink({
  spreadsheetId: env.SPREADSHEET_ID,
  sheetName: env.SHEET_NAME,
  getToken: rotatingTokenProvider(readGoogleKey, SHEETS_SCOPE),
});

// the resume lives in SSM as JSON; it is validated, then sent to the LLM minified
const resumeParam = env.RESUME_PARAM;
const readResume = resumeParam ? async () => resumeForPrompt(parseResume(await secret(resumeParam)())) : undefined;
const scorer =
  env.ANTHROPIC_KEY_PARAM && readResume
    ? aiScorer({
        llm: anthropic({
          apiKey: secret(env.ANTHROPIC_KEY_PARAM),
          model: env.LLM_MODEL,
        }),
        resume: readResume,
        maxJobs: Number(env.LLM_MAX_JOBS),
      })
    : undefined;

const notifier =
  env.TELEGRAM_TOKEN_PARAM && env.TELEGRAM_CHAT_PARAM
    ? telegram({
        token: secret(env.TELEGRAM_TOKEN_PARAM),
        chatId: secret(env.TELEGRAM_CHAT_PARAM),
      })
    : undefined;

const sheetUrl = `https://docs.google.com/spreadsheets/d/${env.SPREADSHEET_ID}`;

// top-level await: init waits for every configured secret (in parallel), so a wrong name,
// a missing permission or a broken resume JSON fails the cold start, not the middle of a run
const secrets = [env.GOOGLE_KEY_PARAM, env.ANTHROPIC_KEY_PARAM, env.TELEGRAM_TOKEN_PARAM, env.TELEGRAM_CHAT_PARAM];
await Promise.all([
  ...secrets.filter((n): n is string => Boolean(n)).map((n) => secret(n)()),
  readResume?.(), // reads the parameter AND validates it against ResumeSchema
]);

// ---- invoke phase ----

/**
 * SQS event source mapping with ReportBatchItemFailures: the request is an SQSEvent whose bodies are
 * job-matched messages (contracts/job-matched.v1), the response is contracts/processor-response.v1.
 * {"Records": []} only exercises the cold start; the deploy smoke test sends it.
 */
let timeoutChecked = false;

export const handler = async (event: unknown, context: Context): Promise<SQSBatchResponse> => {
  logger.addContext(context);
  if (!timeoutChecked) {
    // at the start of an invocation the remaining time is about the function timeout; a stale window
    // shorter than that would let a redelivery take over the claim of an invocation still running
    if (staleAfterSeconds * 1000 <= context.getRemainingTimeInMillis()) {
      throw new Error(`CLAIM_STALE_SECONDS (${staleAfterSeconds}) must exceed the function timeout`);
    }
    timeoutChecked = true;
  }
  const { Records } = SqsEventSchema.parse(event); // not an SQS event: fail loudly

  let result: Awaited<ReturnType<typeof processBatch>>;
  try {
    result = await processBatch({ seen, sink, scorer, budget, notifier, sheetUrl, dashboard }, Records);
  } catch (err) {
    if (err instanceof BatchError) {
      for (const w of err.summary.warnings) logger.warn(w);
      // the tokens of a failed attempt are spent too: log them before SQS delivers the batch again
      logger.error('batch failed', { ...numbers(err.summary), error: err.message });
    }
    throw err;
  }

  const { summary, batchItemFailures } = result;
  for (const w of summary.warnings) logger.warn(w);
  // one line per batch with the numbers for the README and for CloudWatch Logs Insights
  logger.info('batch finished', numbers(summary));
  return { batchItemFailures };
};

const numbers = (s: BatchSummary) => ({
  received: s.received,
  invalid: s.invalid,
  duplicates: s.duplicates,
  written: s.written,
  aiScored: s.aiScored,
  notified: s.notified,
  // the crawler run(s) the messages came from, to follow one day through both log groups
  runIds: s.runIds,
  // the same split per run, for the dashboard's "last run" when one batch holds several runs
  byRun: s.byRun,
  inputTokens: s.usage.inputTokens,
  outputTokens: s.usage.outputTokens,
  llmCostUsd: Number(costUsd(s.usage).toFixed(5)),
});
