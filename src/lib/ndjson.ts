import { readFile } from 'node:fs/promises';
import type { SqsRecord } from '../contracts.ts';

/**
 * Local runs read what the Go crawler prints with -print: one job-matched message per line,
 * from --input <file> or from stdin. Each line becomes a fake SQS record.
 */
export async function readRecords(argv: string[]): Promise<SqsRecord[]> {
  const i = argv.indexOf('--input');
  const file = i >= 0 ? argv[i + 1] : undefined;
  if (i >= 0 && !file) throw new Error('--input needs a file name');
  if (!file && process.stdin.isTTY) {
    throw new Error('Pipe the crawler in (go run -C crawler ./cmd/local -print | npm run dev) or pass --input <file>');
  }
  const text = file ? await readFile(file, 'utf8') : await readStdin();
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((body, n) => ({ messageId: `line-${n + 1}`, body }));
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}
