// Runs the processor on your machine with jobs from the Go crawler:
//   go run -C crawler ./cmd/local -print | npm run dev -- --dry-run   -> claims in memory, writes nothing
//   go run -C crawler ./cmd/local -print | npm run dev                -> writes to the real sheet
//   npm run dev -- --input jobs.ndjson [--dry-run]
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { googleTokenProvider, parseServiceAccountKey } from './lib/google-auth.ts';
import { readRecords } from './lib/ndjson.ts';
import { type ProcessDeps, processBatch } from './process.ts';
import { dynamoSeenStore, memorySeenStore } from './seen.ts';
import { type JobSink, sheetsSink } from './sheets.ts';

const env = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing env ${name} (see .env.example)`);
  return value;
};

const dryRun = process.argv.includes('--dry-run');
const records = await readRecords(process.argv);

const deps = async (): Promise<ProcessDeps> => {
  if (dryRun) {
    const sink: JobSink = { append: async () => {}, existingIds: async () => new Set() };
    return { seen: memorySeenStore(), sink };
  }
  const key = parseServiceAccountKey(env('GOOGLE_SA_KEY'));
  const sink = sheetsSink({
    spreadsheetId: env('SPREADSHEET_ID'),
    sheetName: process.env.SHEET_NAME ?? 'Jobs',
    getToken: googleTokenProvider(key, 'https://www.googleapis.com/auth/spreadsheets'),
  });
  const seen =
    process.env.ENVIRONMENT !== 'development' && process.env.TABLE_NAME
      ? dynamoSeenStore({ client: new DynamoDBClient({}), tableName: process.env.TABLE_NAME })
      : memorySeenStore(await sink.existingIds(), (job) => job.id);
  return { seen, sink };
};

const { summary, written, batchItemFailures } = await processBatch(await deps(), records);

console.table(
  written
    .slice(0, 5)
    .map(({ job, score }) => ({ score, company: job.company, title: job.title, location: job.location })),
);
for (const w of summary.warnings) console.warn(w);
console.log(
  `received ${summary.received}, invalid ${summary.invalid}, duplicates ${summary.duplicates}, ` +
    `written ${summary.written}${dryRun ? ' (dry run)' : ''}`,
);
if (batchItemFailures.length > 0) process.exitCode = 1;
