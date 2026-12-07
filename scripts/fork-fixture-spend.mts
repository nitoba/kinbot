// fork: the fake T3's data for the `spend` scenario (issues #55 and #56): the routines scenario's five bots and six routines,
// plus what spend needs from T3: provider turns with token usage (some on a model T3 has a price for, some not), the prices
// themselves (`usagePriceOverrides`, the shape T3 Code's Settings › Usage writes), plan limits for two providers and none for
// a third, and the `run.interrupt` command the guard sends. Every number is synthetic; nothing here talks to a provider.
//
//   Atlas   about $14 this month, on a priced model: a cap of $12 pauses it, $20 warns it, $50 leaves it alone
//   Dev     tokens on a model with no price: "cost unknown"
// Prices are the fixture's own, not any provider's.

type Raw = Record<string, any>;

export const PRICED_MODEL = "fixture-opus";
export const UNPRICED_MODEL = "fixture-local";
/** USD per million tokens, as T3's `usagePriceOverrides` states them. */
export const PRICE_OVERRIDES = {
  [PRICED_MODEL]: {
    inputCostPerMillionTokens: 3,
    outputCostPerMillionTokens: 15,
    cacheReadCostPerMillionTokens: 0.3,
    cacheWriteCostPerMillionTokens: 3.75,
  },
};

const DAY = 86_400_000;

const hours = (n: number) => new Date(Date.now() - n * 3_600_000).toISOString();
const days = (n: number) => new Date(Date.now() - n * DAY + 9 * 3_600_000 - (Date.now() % DAY)).toISOString();

const windows = (five: number, week: number) => [
  {
    id: "five-hour",
    label: "Session",
    usedPercent: five,
    resetsAt: new Date(Date.now() + 2 * 3_600_000 + 15 * 60_000).toISOString(),
  },
  { id: "weekly", label: "Weekly", usedPercent: week, resetsAt: new Date(Date.now() + 3 * DAY).toISOString() },
];

export function seedSpend<Base extends Raw>({
  base,
  threads,
  runs,
}: {
  base: Base;
  threads: Raw[];
  runs: Map<string, Raw[]>;
}) {
  const usage = new Map<string, { providerTurns: Raw[]; attempts: Raw[] }>();
  const turn = (threadId: string, id: string, at: string, tokens: Raw, model: string, runId?: string) => {
    const entry = usage.get(threadId) ?? { providerTurns: [], attempts: [] };
    const attempt = runId ? `attempt-${id}` : `attempt-${id}-none`;
    if (runId) entry.attempts.push({ id: attempt, runId });
    entry.providerTurns.push({
      id,
      providerThreadId: `${id}-provider`,
      nodeId: `${id}-node`,
      runAttemptId: attempt,
      nativeTurnRef: null,
      ordinal: 1,
      status: "completed",
      startedAt: at,
      completedAt: at,
      turnTokenUsage: {
        usageScope: "main_agent",
        usageStatus: "complete",
        hasSubagents: false,
        models: [model],
        ...tokens,
      },
    });
    usage.set(threadId, entry);
  };
  const atlas = "thread-alpha";
  // Atlas's own conversation: today, two days ago, and its brief routine's three runs (the third one failed and cost most).
  turn(atlas, "atlas-chat-1", hours(2), { inputTokens: 600_000, outputTokens: 40_000 }, PRICED_MODEL);
  turn(atlas, "atlas-chat-2", hours(1), { inputTokens: 1_200_000, outputTokens: 60_000 }, PRICED_MODEL);
  turn(atlas, "atlas-chat-3", days(2), { inputTokens: 1_000_000, outputTokens: 50_000 }, PRICED_MODEL);
  turn(atlas, "atlas-brief-1", days(1), { inputTokens: 100_000, outputTokens: 8_000 }, PRICED_MODEL, "run-brief-1");
  turn(atlas, "atlas-brief-2", days(2), { inputTokens: 110_000, outputTokens: 9_000 }, PRICED_MODEL, "run-brief-2");
  turn(atlas, "atlas-brief-3", days(3), { inputTokens: 600_000, outputTokens: 40_000 }, PRICED_MODEL, "run-brief-3");
  // The afternoon sweep, running now, in its own thread.
  const sweep = threads.find((thread) => thread.id === "thread-routine-sweep");
  const sweepRun = sweep && runs.get(sweep.id)?.at(-1)?.id;
  if (sweep && sweepRun)
    turn(sweep.id, "sweep-1", hours(0.5), { inputTokens: 200_000, outputTokens: 12_000 }, PRICED_MODEL, sweepRun);
  // Dev works on a model nobody priced.
  turn("thread-dev", "dev-chat-1", hours(3), { inputTokens: 340_000, outputTokens: 21_000 }, UNPRICED_MODEL);
  turn("thread-dev", "dev-chat-2", days(1), { inputTokens: 900_000, outputTokens: 30_000 }, UNPRICED_MODEL);

  // The usage pass reads threads that changed in the last week: these did.
  for (const id of usage.keys()) {
    const thread = threads.find((entry) => entry.id === id);
    if (thread && (Date.parse(thread.updatedAt ?? "") || 0) < Date.now() - DAY) thread.updatedAt = hours(1);
  }

  const checkedAt = new Date().toISOString();
  const interrupted: { threadId: string; runId: string }[] = [];
  return {
    ...base,
    usage,
    interrupted,
    priceOverrides: PRICE_OVERRIDES,
    usageLimits: { checkedAt, windows: windows(34, 86) },
    // Other providers: Codex reports; Claude's meter went quiet after an update (no limits record at all).
    providers: [
      {
        instanceId: "codex",
        driver: "codex",
        displayName: "Codex",
        enabled: true,
        installed: true,
        status: "ready",
        models: [{ slug: "fixture-codex", name: "Codex", isDefault: true }],
        usageLimits: { checkedAt, windows: windows(61, 12) },
      },
      {
        instanceId: "claudeAgent",
        driver: "claudeAgent",
        displayName: "Claude",
        enabled: true,
        installed: true,
        status: "ready",
        models: [{ slug: "fixture-claude", name: "Claude", isDefault: true }],
      },
    ],
    // T3's own usage summary: priced by model, with the cost split by kind, as the price book reads it.
    usageSummary: {
      contractVersion: 6,
      buckets: [
        {
          provider: "fixture",
          model: PRICED_MODEL,
          sourcePath: "~/.claude/projects/-fixture-alpha",
          costUsd: 13.92,
          totals: {
            uncachedInputTokens: 3_610_000,
            cachedInputTokens: 0,
            cacheCreationTokens: 0,
            outputTokens: 207_000,
          },
          categoryCostUsd: { input: 10.83, cacheRead: 0, cacheWrite: 0, output: 3.105 },
          unpricedRecords: 0,
        },
      ],
    },
    respond(tag: string, payload: Raw, context?: { publish?: () => void }) {
      if (tag === "server.getUsageSummary") return { ok: true, value: this.usageSummary };
      if (tag === "orchestration.dispatchCommand" && payload?.type === "run.interrupt") {
        const thread = threads.find((entry) => entry.id === payload.threadId);
        const run = runs.get(payload.threadId)?.find((entry) => entry.id === payload.runId);
        if (!thread || !run) return { error: "Unknown run to interrupt." };
        const at = new Date().toISOString();
        Object.assign(run, { status: "interrupted", completedAt: at });
        Object.assign(thread, {
          status: "interrupted",
          activityRunStatus: null,
          activeRunId: null,
          latestRunCompletedAt: at,
          updatedAt: at,
        });
        interrupted.push({ threadId: payload.threadId, runId: payload.runId });
        context?.publish?.();
        return { ok: true };
      }
      return base.respond(tag, payload, context);
    },
    inspect: () => ({ ...base.inspect(), interrupted }),
  };
}
