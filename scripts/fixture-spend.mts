// The fake T3's data for the `spend` scenario (issues #55 and #56): the routines scenario's five bots and six routines,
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

const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();

/**
 * When the spend scenario's turns happened, counted back from `now`. Every turn of this month's numbers stays in the month and
 * the day of `now` (UTC, the zone the fixture's gateway keeps its ledger in), so the totals the tests check are the same on every
 * day:
 *   hours(n)    "n hours ago", but never before the start of today: the usage facts count the week by day, so on a Monday's first
 *               hours "3 hours ago" would fall in last week and Dev would drop out of "this week" (#307).
 *   days(n)     9:00 n days ago, but never before the start of the month: on the 1st to the 3rd, "3 days ago" is last month, and
 *               Atlas's month would lose those turns (#334).
 *   history(n)  9:00 n days ago, wherever that falls: the older history Usage and limits shows, which may be last month.
 */
export function spendClock(now: number) {
  const today = now - (now % DAY);
  const date = new Date(now);
  const month = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
  return {
    hours: (n: number) => iso(Math.max(now - n * HOUR, today)),
    days: (n: number) => iso(Math.max(today - n * DAY + 9 * HOUR, month)),
    history: (n: number) => iso(today - n * DAY + 9 * HOUR),
  };
}

const windows = (five: number, week: number) => [
  {
    id: "five-hour",
    label: "Session",
    usedPercent: five,
    resetsAt: new Date(Date.now() + 2 * 3_600_000 + 15 * 60_000).toISOString(),
  },
  { id: "weekly", label: "Weekly", usedPercent: week, resetsAt: new Date(Date.now() + 3 * DAY).toISOString() },
];

/**
 * Usage and limits (#290): `KINBOT_FIXTURE_USAGE` names what Claude's plan looks like, so each state of that page can be put
 * in front of the app. Unset, the spend scenario is what it always was (no limits for Claude, 34% and 86% for the default
 * provider, 61% and 12% for Codex). Codex is near its limit in every preset; the plan windows start a known time ago, so the
 * pace they imply is the same on every run.
 */
const usageWindows = (week: number, daysIn: number, session?: number) => [
  ...(session === undefined
    ? []
    : [
        {
          id: "five-hour",
          label: "Session",
          usedPercent: session,
          resetsAt: new Date(Date.now() + 2 * 3_600_000 + 40 * 60_000).toISOString(),
        },
      ]),
  {
    id: "weekly",
    label: "Weekly",
    usedPercent: week,
    resetsAt: new Date(Date.now() + (7 - daysIn) * DAY).toISOString(),
  },
];
const USAGE_PRESETS: Record<string, { claude: Raw[] | null; codex: Raw[] }> = {
  design: { claude: usageWindows(62, 4, 34), codex: usageWindows(86, 5) },
  near: { claude: usageWindows(84, 5), codex: usageWindows(86, 5) },
  limit: { claude: usageWindows(70, 4, 100), codex: usageWindows(86, 5) },
  little: { claude: usageWindows(8, 1), codex: usageWindows(86, 5) },
  api: { claude: null, codex: usageWindows(86, 5) },
};

export function seedSpend<Base extends Raw>({
  base,
  threads,
  runs,
  now = Date.now(),
}: {
  base: Base;
  threads: Raw[];
  runs: Map<string, Raw[]>;
  now?: number;
}) {
  const { hours, days, history } = spendClock(now);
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
  // A week and more of history, for Usage and limits: enough days for "your plan already paid for itself" to have data.
  if (process.env.KINBOT_FIXTURE_USAGE) {
    turn(atlas, "atlas-old-1", history(9), { inputTokens: 900_000, outputTokens: 50_000 }, PRICED_MODEL);
    turn(atlas, "atlas-old-2", history(8), { inputTokens: 700_000, outputTokens: 40_000 }, PRICED_MODEL);
    turn("thread-dev", "dev-old-1", history(8), { inputTokens: 500_000, outputTokens: 20_000 }, UNPRICED_MODEL);
  }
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
    if (thread && (Date.parse(thread.updatedAt ?? "") || 0) < now - DAY) thread.updatedAt = hours(1);
  }

  const checkedAt = new Date().toISOString();
  const preset = USAGE_PRESETS[process.env.KINBOT_FIXTURE_USAGE ?? ""];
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
        usageLimits: { checkedAt, windows: preset ? preset.codex : windows(61, 12) },
      },
      {
        instanceId: "claudeAgent",
        driver: "claudeAgent",
        displayName: "Claude",
        enabled: true,
        installed: true,
        status: "ready",
        models: [{ slug: "fixture-claude", name: "Claude", isDefault: true }],
        ...(preset?.claude ? { usageLimits: { checkedAt, windows: preset.claude } } : {}),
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
