// Builds data/dashboard.json from the real job-radar-dashboard table on your machine, without writing anything:
// no table rows, no upload. What a rebuild recomputes (DAY, LAST_RUN, lambdas) stays in memory.
//   npm run dashboard                                  -> the JSON on stdout
//   npm run dashboard -- --out dashboard.json          -> to a file (e.g. web/public/data/ for the page)
// Needs DASHBOARD_TABLE_NAME (.env) and AWS credentials with dynamodb:Query and GetItem on the table.
import { writeFile } from 'node:fs/promises';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { rebuild } from './rebuild.ts';
import { dynamoDashboardStore } from './store.ts';

const tableName = process.env.DASHBOARD_TABLE_NAME;
if (!tableName) throw new Error('Missing env DASHBOARD_TABLE_NAME (see .env.example)');

const outIndex = process.argv.indexOf('--out');
const out = outIndex >= 0 ? process.argv[outIndex + 1] : undefined;
if (outIndex >= 0 && !out) throw new Error('--out needs a file name');

const result = await rebuild({ store: dynamoDashboardStore({ client: new DynamoDBClient({}), tableName }) });
const json = `${JSON.stringify(result.doc, null, 2)}\n`;

if (out) await writeFile(out, json);
else process.stdout.write(json);
// stderr, so stdout stays pure JSON for a pipe
console.error(
  `runs ${result.runs}, jobs ${result.jobs}, days ${result.days}, recent jobs ${result.doc.recentJobs.length}` +
    (out ? `; written to ${out}` : ''),
);
