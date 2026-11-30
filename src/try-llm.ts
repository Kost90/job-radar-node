// Prompt playground: score the 5 best jobs from the crawler with the LLM, print the verdicts and the cost.
// Writes nothing anywhere.
//   go run -C crawler ./cmd/local -print | npm run try:llm               -> scores only
//   npm run try:llm -- --input jobs.ndjson --telegram                    -> also sends the summary to your chat
import { readFile } from 'node:fs/promises';
import { parseJobMatched } from './contracts.ts';
import { readRecords } from './lib/ndjson.ts';
import { anthropic, costUsd } from './llm.ts';
import { formatSummary, telegram } from './notify.ts';
import { parseResume, resumeForPrompt } from './resume.ts';
import { aiScorer } from './scoring.ts';
import type { ScoredJob } from './sheets.ts';

const env = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing env ${name} (see .env.example)`);
  return value;
};

const apiKey = env('ANTHROPIC_API_KEY');
const resumeText = resumeForPrompt(parseResume(await readFile(env('RESUME_FILE'), 'utf8')));
const llm = anthropic({ apiKey: async () => apiKey, model: process.env.LLM_MODEL ?? 'claude-haiku-5-5' });

const top: ScoredJob[] = [];
for (const r of await readRecords(process.argv)) {
  const parsed = parseJobMatched(r.body);
  if (!parsed.ok) {
    console.error(`skipping ${r.messageId}: ${parsed.error}`);
    continue;
  }
  top.push({ job: parsed.message.job, score: parsed.message.match.score, reasons: parsed.message.match.reasons });
}
top.sort((a, b) => b.score - a.score);

const r = await aiScorer({ llm, resume: async () => resumeText }).score(top.slice(0, 5));
for (const { job, score, ai } of r.jobs) {
  console.log(`\n[kw ${score} | AI ${ai?.score ?? '-'} | ${ai?.recommendation ?? '-'}] ${job.title} — ${job.company}`);
  console.log(job.url);
  if (ai) console.log(`  advice: ${ai.advice}\n  gaps:   ${ai.gaps.join(' | ') || '-'}`);
}
for (const f of r.failed) console.error(`FAILED ${f.url}: ${f.error}`);

if (process.argv.includes('--telegram')) {
  const bot = telegram({ token: async () => env('TELEGRAM_BOT_TOKEN'), chatId: async () => env('TELEGRAM_CHAT_ID') });
  await bot.send(formatSummary(r.jobs));
  console.log('\nsent to Telegram');
}

const { inputTokens, outputTokens } = r.usage;
console.log(
  `\ntokens: ${inputTokens} in / ${outputTokens} out, ~$${costUsd(r.usage).toFixed(4)} ` +
    `(~${Math.round(inputTokens / Math.max(1, r.scored))} input tokens per job, resume: ${resumeText.length} chars)`,
);
