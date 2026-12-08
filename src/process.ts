import type { LlmBudget } from './budget.ts';
import { type JobMatchedV1, parseJobMatched, type SqsRecord } from './contracts.ts';
import type { DashboardJobs } from './dashboard/jobs.ts';
import { addUsage, type Usage } from './llm.ts';
import { formatSummary, type Notifier } from './notify.ts';
import type { AiScorer } from './scoring.ts';
import { jobKey, type SeenStore } from './seen.ts';
import type { JobSink, ScoredJob } from './sheets.ts';

export interface ProcessDeps {
  seen: SeenStore;
  sink: JobSink;
  scorer?: AiScorer;
  /** caps LLM calls per day across batches and retries; without it only the scorer's per-call cap applies */
  budget?: LlmBudget;
  notifier?: Notifier;
  sheetUrl?: string;
  /** saves written jobs for the public dashboard (docs/dashboard.md); a failure is only a warning */
  dashboard?: DashboardJobs;
}

export interface BatchSummary {
  received: number;
  /** messages that break the job-matched contract: returned as batch item failures */
  invalid: number;
  /** valid messages for jobs already claimed in an earlier batch, or repeated in this one */
  duplicates: number;
  written: number;
  aiScored: number;
  notified: boolean;
  usage: Usage;
  warnings: string[];
  /** crawler invocations the valid messages came from: follows one day through both log groups */
  runIds: string[];
  /**
   * `written` and `aiScored` per crawler run, one entry per run in `runIds`: a batch can hold messages of several runs
   * (a manual run, a DLQ redrive). A failed batch keeps its AI-scored counts and writes none.
   */
  byRun: RunCounts[];
}

export interface RunCounts {
  runId: string;
  written: number;
  aiScored: number;
}

export interface BatchResult {
  summary: BatchSummary;
  /** what went into the sheet, best first */
  written: ScoredJob[];
  /** messageIds SQS must deliver again (and, after maxReceiveCount, move to the DLQ) */
  batchItemFailures: { itemIdentifier: string }[];
}

/**
 * The batch failed and must be delivered again. It carries the summary so far, so the tokens already
 * spent on this attempt are still logged.
 */
export class BatchError extends Error {
  constructor(
    message: string,
    override readonly cause: unknown,
    readonly summary: BatchSummary,
  ) {
    super(message);
    this.name = 'BatchError';
  }
}

const toScored = (m: JobMatchedV1): ScoredJob => ({ job: m.job, score: m.match.score, reasons: m.match.reasons });

/**
 * One SQS batch: claim → AI score → sheet → confirm → Telegram → dashboard.
 *
 * A message that breaks the contract is a batch item failure: it is retried, then lands in the DLQ.
 * A DynamoDB or sheet failure throws a BatchError, so the whole batch is retried and the error alarm fires;
 * jobs whose claim was taken but not delivered are released first.
 */
export async function processBatch(deps: ProcessDeps, records: SqsRecord[]): Promise<BatchResult> {
  const warnings: string[] = [];
  const batchItemFailures: BatchResult['batchItemFailures'] = [];
  let usage: Usage = { inputTokens: 0, outputTokens: 0 };

  // 1. parse; SQS delivers at least once, so the same job can come twice in one batch
  const byKey = new Map<string, ScoredJob>();
  /** the run of the message a job was kept from (the first one, when two runs sent the same job) */
  const runOf = new Map<string, string>();
  const runIds = new Set<string>();
  let duplicates = 0;
  for (const r of records) {
    const parsed = parseJobMatched(r.body);
    if (!parsed.ok) {
      batchItemFailures.push({ itemIdentifier: r.messageId });
      warnings.push(`invalid message ${r.messageId}: ${parsed.error}`);
      continue;
    }
    runIds.add(parsed.message.runId);
    const key = jobKey(parsed.message.job);
    if (byKey.has(key)) duplicates++;
    else {
      byKey.set(key, toScored(parsed.message));
      runOf.set(key, parsed.message.runId);
    }
  }
  // the LLM budget goes to the most promising jobs (sort is stable: equal scores keep queue order)
  const candidates = [...byKey.values()].sort((a, b) => b.score - a.score);

  const summary: BatchSummary = {
    received: records.length,
    invalid: batchItemFailures.length,
    duplicates,
    written: 0,
    aiScored: 0,
    notified: false,
    usage,
    warnings,
    runIds: [...runIds],
    byRun: [...runIds].map((runId) => ({ runId, written: 0, aiScored: 0 })),
  };
  const countByRun = (jobs: ScoredJob[], field: 'written' | 'aiScored') => {
    for (const entry of summary.byRun) entry[field] = 0;
    for (const j of jobs) {
      const entry = summary.byRun.find((e) => e.runId === runOf.get(jobKey(j.job)));
      if (entry) entry[field]++;
    }
  };
  if (candidates.length === 0) return { summary, written: [], batchItemFailures };

  // 2. claim: throws on a DynamoDB error, after releasing what it claimed
  let claimed: ScoredJob[];
  try {
    claimed = await deps.seen.claim(candidates);
  } catch (err) {
    throw new BatchError(`claim failed: ${message(err)}`, err, summary);
  }
  summary.duplicates += candidates.length - claimed.length;
  if (claimed.length === 0) return { summary, written: [], batchItemFailures };

  // 3. LLM score only NEW jobs, within today's budget; a failing scorer or budget must not lose the jobs
  let fresh = claimed;
  if (deps.scorer) {
    let granted = claimed.length;
    if (deps.budget) {
      try {
        granted = await deps.budget.reserve(claimed.length);
        if (granted < claimed.length) {
          warnings.push(`daily LLM budget: ${claimed.length - granted} jobs written without AI score`);
        }
      } catch (err) {
        granted = 0; // not "the cap was reached": the counter could not be read
        warnings.push(`llm budget unavailable, written without AI score: ${message(err)}`);
      }
    }
    if (granted > 0) {
      try {
        const r = await deps.scorer.score(claimed, { maxJobs: granted });
        fresh = r.jobs;
        summary.aiScored = r.scored;
        usage = addUsage(usage, r.usage);
        for (const f of r.failed) warnings.push(`ai score failed for ${f.url}: ${f.error}`);
        const overCap = r.skipped - (claimed.length - granted); // what the per-call cap left out, not the budget
        if (overCap > 0) warnings.push(`${overCap} jobs over the per-batch LLM limit, written without AI score`);
      } catch (err) {
        warnings.push(`ai scoring skipped: ${message(err)}`);
      }
    }
  }
  summary.usage = usage;
  countByRun(
    fresh.filter((j) => j.ai),
    'aiScored',
  );

  // 4. the sheet is the source of truth: if this fails, the batch fails and the claims are released
  try {
    await deps.sink.append(fresh);
  } catch (err) {
    try {
      await deps.seen.release(fresh);
    } catch (releaseErr) {
      // the claims stay pending; they go stale before SQS delivers the batch again, so nothing is lost
      const both = new AggregateError(
        [err, releaseErr],
        `sheet append failed (${message(err)}); release also failed, claims stay pending until they go stale: ${message(releaseErr)}`,
      );
      throw new BatchError(both.message, both, summary);
    }
    throw new BatchError(`sheet append failed: ${message(err)}`, err, summary);
  }
  summary.written = fresh.length;
  countByRun(fresh, 'written');

  // 5. done: from now on a repeat of these jobs is a duplicate, even after the stale window
  try {
    await deps.seen.confirm(fresh);
  } catch (err) {
    warnings.push(`confirm failed, the jobs may be written again if re-sent: ${message(err)}`);
  }

  // 6. Telegram: may fail on its own without failing the batch (the jobs are already in the sheet)
  if (deps.notifier) {
    try {
      await deps.notifier.send(formatSummary(fresh, { sheetUrl: deps.sheetUrl }));
      summary.notified = true;
    } catch (err) {
      warnings.push(`telegram failed: ${message(err)}`);
    }
  }

  // 7. dashboard: last, so a slow write never costs the notification; still before the handler logs
  // "batch finished", the line that triggers the dashboard rebuild
  if (deps.dashboard) {
    try {
      await deps.dashboard.record(fresh);
    } catch (err) {
      warnings.push(`dashboard write failed: ${message(err)}`);
    }
  }

  return { summary, written: fresh, batchItemFailures };
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
