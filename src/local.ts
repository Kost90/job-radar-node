// Runs the processor on your machine with jobs from the Go crawler (local only, never part of the Lambda):
//   npm run crawl:score                                 -> crawl, then the dry run below on jobs.ndjson
//   npm run dev -- --input jobs.ndjson --dry-run        -> claims in memory, results to results-dd-mm-yyyy.ndjson
//   npm run dev -- --input jobs.ndjson                  -> writes to the real sheet
//   go run -C crawler ./cmd/local -print | npm run dev -- --dry-run   -> the same, piped
// With ANTHROPIC_API_KEY and RESUME_FILE set, new jobs get an AI score (at most LLM_MAX_JOBS per run, default 50).
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { dynamoDashboardJobs } from './dashboard/jobs.ts';
import { googleTokenProvider, parseServiceAccountKey } from './lib/google-auth.ts';
import { readRecords } from './lib/ndjson.ts';
import { ndjsonFileSink, resultsFileName } from './lib/results-file.ts';
import { anthropic, costUsd } from './llm.ts';
import { type ProcessDeps, processBatch } from './process.ts';
import { parseResume, resumeForPrompt } from './resume.ts';
import { type AiScorer, aiScorer } from './scoring.ts';
import { dynamoSeenStore, memorySeenStore } from './seen.ts';
import { sheetsSink } from './sheets.ts';

const env = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing env ${name} (see .env.example)`);
  return value;
};

const dryRun = process.argv.includes('--dry-run');
const records = await readRecords(process.argv);
const resultsFile = resultsFileName(new Date());

const scorer = async (): Promise<AiScorer | undefined> => {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  const resumeFile = process.env.RESUME_FILE;
  if (!apiKey || !resumeFile) {
    console.warn('no AI scorer (set ANTHROPIC_API_KEY and RESUME_FILE): keyword scores only');
    return undefined;
  }
  const maxJobs = Number(process.env.LLM_MAX_JOBS ?? 50);
  if (!Number.isInteger(maxJobs) || maxJobs < 0) throw new Error(`LLM_MAX_JOBS must be a whole number, got ${maxJobs}`);
  // parse now, so a broken resume fails before any job is claimed
  const resume = resumeForPrompt(parseResume(await readFile(resumeFile, 'utf8')));
  return aiScorer({
    llm: anthropic({ apiKey: async () => apiKey, model: process.env.LLM_MODEL ?? 'claude-haiku-5-5' }),
    resume: async () => resume,
    maxJobs,
  });
};

const deps = async (): Promise<ProcessDeps> => {
  if (dryRun) return { seen: memorySeenStore(), sink: ndjsonFileSink(resultsFile), scorer: await scorer() };
  const key = parseServiceAccountKey(env('GOOGLE_SA_KEY'));
  const sink = sheetsSink({
    spreadsheetId: env('SPREADSHEET_ID'),
    sheetName: process.env.SHEET_NAME ?? 'Jobs',
    getToken: googleTokenProvider(key, 'https://www.googleapis.com/auth/spreadsheets'),
  });
  const useDynamo = process.env.ENVIRONMENT !== 'development';
  const client = new DynamoDBClient({});
  const seen =
    useDynamo && process.env.TABLE_NAME
      ? dynamoSeenStore({ client, tableName: process.env.TABLE_NAME })
      : memorySeenStore(await sink.existingIds(), (job) => job.id);
  const dashboardTable = process.env.DASHBOARD_TABLE_NAME;
  const dashboard =
    useDynamo && dashboardTable ? dynamoDashboardJobs({ client, tableName: dashboardTable }) : undefined;
  return { seen, sink, scorer: await scorer(), dashboard };
};

const { summary, written, batchItemFailures } = await processBatch(await deps(), records);

console.table(
  written.slice(0, 5).map(({ job, score, ai }) => ({
    score,
    ai: ai?.score ?? '-',
    verdict: ai?.recommendation ?? '-',
    company: job.company,
    title: job.title,
    location: job.location,
  })),
);
for (const w of summary.warnings) console.warn(w);
console.log(
  `received ${summary.received}, invalid ${summary.invalid}, duplicates ${summary.duplicates}, ` +
    `written ${summary.written}, AI scored ${summary.aiScored}${dryRun ? ' (dry run)' : ''}`,
);
if (summary.aiScored > 0) {
  const { inputTokens, outputTokens } = summary.usage;
  console.log(`tokens: ${inputTokens} in / ${outputTokens} out, ~$${costUsd(summary.usage).toFixed(4)}`);
}
if (dryRun && written.length > 0) console.log(`saved ${written.length} results to ${resolve(resultsFile)}`);
if (batchItemFailures.length > 0) process.exitCode = 1;
