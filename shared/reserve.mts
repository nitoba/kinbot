// The reserve model (#423): what the owner chose, what a plan says about itself, and the pure rules of when a conversation
// moves to the reserve and when it comes back. The gateway carries them out (server/reserve.mts); the app draws them.
//
// A plan is one T3 provider instance (an account). What it says comes from the `usageLimits` T3 keeps for it: windows (five
// hours, a week, one model's week), each with a percent and a time it renews.
import { parseModelSelection, sameModel, type ModelSelection } from "./model.mts";
import { makerOfProvider, type Money } from "./plan-usage.mts";
import type { Rate } from "./spend.mts";

// ---- What the owner chose ----

/** The percent of the plan at which a conversation moves; 100 is "only at the end". */
export type ReserveAt = 80 | 90 | 95 | 100;
export const RESERVE_AT: readonly ReserveAt[] = [80, 90, 95, 100];

/**
 * A model to go on in. `limit`: what the owner accepted to spend a month, for an account paid by use. `price`: what the model cost
 * then: T3 forgets the price of one nobody used for a month, which is just what a reserve is.
 */
export type ReserveChoice = { model: ModelSelection; limit?: Money; price?: Rate };
/** What one bot does instead of following the plan's reserve. */
export type BotReserve = { mode: "own"; choice: ReserveChoice } | { mode: "never" };

export type ReserveSettings = {
  on: boolean;
  at: ReserveAt;
  /** The reserve of each plan, by provider instance id. */
  plans: Record<string, ReserveChoice>;
  bots: Record<string, BotReserve>;
};
export const DEFAULT_RESERVE: ReserveSettings = { on: false, at: 90, plans: {}, bots: {} };

const KEY = /^[\w.:-]{1,120}$/;
const MAX_KEYS = 500;

function readMoney(value: unknown): Money | null {
  const { amount, currency } = (value ?? {}) as Partial<Money>;
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0 || amount > 1_000_000) return null;
  if (currency !== "BRL" && currency !== "USD") return null;
  return { amount: Math.round(amount * 100) / 100, currency };
}

export function readChoice(value: unknown): ReserveChoice | null {
  const { model, limit, price } = (value ?? {}) as { model?: unknown; limit?: unknown; price?: unknown };
  const selection = parseModelSelection(model);
  if (!selection) return null;
  if (limit === undefined || limit === null) return { model: selection };
  const money = readMoney(limit);
  const rate = readRate(price);
  return money && { model: selection, limit: money, ...(rate ? { price: rate } : {}) };
}

const paid = (one: unknown): one is number => typeof one === "number" && Number.isFinite(one) && one >= 0;
function readRate(value: unknown): Rate | null {
  const { input, output, cacheRead, cacheWrite } = (value ?? {}) as Partial<Record<keyof Rate, unknown>>;
  if (!paid(input) || !paid(output)) return null;
  return { input, output, ...(paid(cacheRead) ? { cacheRead } : {}), ...(paid(cacheWrite) ? { cacheWrite } : {}) };
}

function readBot(value: unknown): BotReserve | null {
  const { mode, choice } = (value ?? {}) as { mode?: unknown; choice?: unknown };
  if (mode === "never") return { mode };
  const own = mode === "own" ? readChoice(choice) : null;
  return own && { mode: "own", choice: own };
}

function readMap<T>(value: unknown, read: (entry: unknown) => T | null): Record<string, T> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: [string, T][] = [];
  for (const [key, entry] of Object.entries(value)) {
    const parsed = KEY.test(key) ? read(entry) : null;
    if (parsed) out.push([key, parsed]);
  }
  return Object.fromEntries(out.slice(0, MAX_KEYS));
}

/** A saved file, read one field at a time: what isn't valid is left out, and only a file that says so is on. */
export function readReserve(raw: unknown): ReserveSettings {
  const { on, at, plans, bots } = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    on: on === true,
    at: RESERVE_AT.includes(at as ReserveAt) ? (at as ReserveAt) : DEFAULT_RESERVE.at,
    plans: readMap(plans, readChoice),
    bots: readMap(bots, readBot),
  };
}

/** What a conversation of `bot` on `instanceId` goes on in, `never`, or null when nobody chose anything for it. */
export function choiceFor(settings: ReserveSettings, bot: string, instanceId: string): ReserveChoice | "never" | null {
  const own = settings.bots[bot];
  if (own?.mode === "never") return "never";
  return own?.choice ?? settings.plans[instanceId] ?? null;
}

// ---- What a plan says ----

type UsageWindow = {
  id?: unknown;
  usedPercent?: unknown;
  resetsAt?: unknown;
  modelIds?: unknown;
  providerIds?: unknown;
};
/** The parts of T3's provider entry (`server.getConfig`) read here. */
export type PlanProvider = {
  instanceId: string;
  driver?: string;
  displayName?: string;
  enabled?: boolean;
  installed?: boolean;
  auth?: { status?: string; type?: string } | null;
  models?: { slug: string; name?: string; shortName?: string }[];
  usageLimits?: {
    checkedAt?: string;
    windows?: UsageWindow[];
    unavailable?: { reason?: string } | null;
  } | null;
};

/** `percent` null: the plan doesn't say. `renewsAt` null: it doesn't say when. `out`: there is nothing left now. */
export type PlanReading = { percent: number | null; renewsAt: number | null; out: boolean };
/** A plan seen stopping an answer, which T3's percent may not show yet. */
export type SeenOut = { at: number; until: number | null };

/** With no renewal time, a plan that stopped an answer is tried again after this long. */
export const UNKNOWN_RENEWAL_MS = 60 * 60_000;
/** How far under the threshold a plan with no renewal time has to fall before it counts as renewed. */
export const RENEWED_BELOW = 10;

const scoped = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, "_");

const list = (value: unknown) => (Array.isArray(value) ? value.map(String) : null);

/** The windows that hold back `model`: T3's own rule (`exhaustedUsageWindow`), so the two never disagree about one. */
export function windowsFor(provider: PlanProvider, model: string): { percent: number; resetsAt: number | null }[] {
  const all = provider.usageLimits?.windows ?? [];
  const has = (...ids: string[]) => all.some((window) => ids.includes(String(window.id)));
  return all.flatMap((window) => {
    const id = String(window.id ?? "");
    if (typeof window.usedPercent !== "number" || !Number.isFinite(window.usedPercent)) return [];
    if (provider.driver === "codex" && id === "individual" && has("primary", "secondary")) return [];
    if (provider.driver === "claudeAgent") {
      if (id === "monthly_spend" && has("five_hour", "seven_day")) return [];
      if (id.startsWith("seven_day_") && !scoped(model).includes(id.slice("seven_day_".length))) return [];
    }
    if (list(window.modelIds)?.includes(model) === false) return [];
    if (list(window.providerIds)?.includes(model.split("/")[0]!) === false) return [];
    const resetsAt = Date.parse(String(window.resetsAt ?? ""));
    return [{ percent: window.usedPercent, resetsAt: Number.isFinite(resetsAt) ? resetsAt : null }];
  });
}

/** T3's reading right after a stop may still be from before it. */
const READ_AFTER_MS = 60_000;

/** What a plan says about `model` now. A window whose time to renew has passed is a new one, with nothing used. */
export function readPlan(
  provider: PlanProvider | undefined,
  model: string,
  at: ReserveAt,
  now: number,
  seen?: SeenOut,
): PlanReading {
  const windows = provider ? windowsFor(provider, model) : [];
  const live = windows.map((window) =>
    window.resetsAt !== null && window.resetsAt <= now ? { percent: 0, resetsAt: null } : window,
  );
  const percent = live.length ? Math.max(...live.map((window) => window.percent)) : null;
  // A plan can renew before the time it said: a reading from after the stop, well under the threshold, is the newer word.
  const readAt = Date.parse(provider?.usageLimits?.checkedAt ?? "");
  const again = !!seen && readAt >= seen.at + READ_AFTER_MS && percent !== null && percent <= at - RENEWED_BELOW;
  const stopped = !!seen && !again && now < (seen.until ?? seen.at + UNKNOWN_RENEWAL_MS);
  const high = live.filter((window) => window.percent >= at);
  const times = [...high.map((window) => window.resetsAt), ...(stopped ? [seen.until] : [])];
  const renewsAt = times.length && !times.includes(null) ? Math.max(...(times as number[])) : null;
  return stopped ? { percent: 100, renewsAt, out: true } : { percent, renewsAt, out: (percent ?? 0) >= 100 };
}

/** Whether the plan is due for its reserve: at the chosen percent, or stopped when it doesn't say its percent. */
export const nearEnd = (reading: PlanReading, at: ReserveAt) => reading.out || (reading.percent ?? 0) >= at;

/**
 * Whether a plan that sent conversations to the reserve can take them back. With a time to renew, that time decides (a
 * percent that wavers around the threshold never does); a clear fall says it renewed earlier or without telling when.
 */
export function renewed(reading: PlanReading, at: ReserveAt, renewsAt: number | null, now: number): boolean {
  if (nearEnd(reading, at)) return false;
  if (renewsAt !== null && now >= renewsAt) return true;
  if (reading.percent !== null) return reading.percent <= at - RENEWED_BELOW;
  return renewsAt === null; // it says nothing: the hour a stop holds it for (`readPlan`) is over
}

// ---- Whose account ----

const withKey = (provider: PlanProvider) => /api.?key/i.test(provider.auth?.type ?? "");
/** The providers T3 reads a plan of. It says nothing of it until it did, a moment after it starts (`usageLimits` isn't there). */
const PLANS: ReadonlySet<string> = new Set(["claudeAgent", "codex", "opencode", "cursor", "antigravity"]);
/**
 * T3 hasn't said yet whether this account has a plan, or tried and couldn't (`probeFailed`: also one on Bedrock or at an address of its
 * own, which has none). It isn't paid by use, and nothing goes to it before that is known.
 */
export const planUnread = (provider: PlanProvider) =>
  !withKey(provider) &&
  PLANS.has(provider.driver ?? "") &&
  (!provider.usageLimits ||
    (!provider.usageLimits.windows?.length && provider.usageLimits.unavailable?.reason === "probeFailed"));
/** An account paid by use: an API key, or a provider that says it has no plan to report. */
export function paidByUse(provider: PlanProvider): boolean {
  if (withKey(provider)) return true;
  if (planUnread(provider)) return false;
  const limits = provider.usageLimits;
  return !limits?.windows?.length && (!limits || limits.unavailable?.reason === "unsupported");
}

/**
 * The providers T3 reads the use of while they answer, step by step (`providerTurns[].tokenUsage`; read in its server bundle, nightly
 * 0.1.17 of 2026-12-17). The others (Cursor, Kiro, Antigravity, Grok, any ACP one) say it when the answer ends, or never: a limit
 * could only be seen crossed after it was.
 */
const METERED: ReadonlySet<string> = new Set(["claudeAgent", "codex", "opencode", "pi"]);
/**
 * Accounts paid by use as a reserve: off, so each is refused (`no-meter`) where it is chosen, by the gateway, and in the conversations
 * that were already on one, which go back. The code is all there, and its tests run with this on. Before it is turned on:
 *  - What helpers spend. One inside an answer is `idle` in T3's shell with `activityRunStatus: "running"`, so `busy` (server/reserve.mts)
 *    has to read `activityRunStatus ?? status` for it to be followed and counted. Its turns have no run, so their account and model
 *    have to come from the conversation itself (`paidUseOf`, server/reserve-spend.mts, now files them under no account).
 *  - The queue. `thread.stop` holds what waits in the conversation, and it stays held after the answer goes on: `queue.resume`.
 *  - Kinbot not running while an answer goes on: nobody stops it at the limit then.
 *  - The words of `no-meter` (shared/i18n), which say it isn't available yet and not that a provider doesn't tell what it spends.
 */
export const paidReserve = { on: false };
export const reportsUse = (provider: PlanProvider) => paidReserve.on && METERED.has(provider.driver ?? "");

const COMPANIES = { claude: "Anthropic", openai: "OpenAI", gemini: "Google" } as const;
/** Who receives the conversations of an account. */
export function companyOf(provider: PlanProvider): string {
  const maker = makerOfProvider(provider.driver ?? "", provider.displayName);
  return maker === "other" ? (provider.displayName ?? provider.instanceId) : COMPANIES[maker];
}

export function modelName(providers: readonly PlanProvider[], selection: ModelSelection): string {
  const model = providers
    .find((provider) => provider.instanceId === selection.instanceId)
    ?.models?.find((entry) => entry.slug === selection.model);
  return model?.shortName ?? model?.name ?? selection.model;
}

/**
 * The accounts the bots' isolation covers, by instance id; null while bots aren't isolated. It covers only Claude, and of Claude's
 * accounts only those its wrapper is on.
 */
export type Covered = readonly string[] | null;
/** Why a reserve can't be used. `isolation`: bots are isolated, and that doesn't cover the account. */
export type ReserveProblem =
  | "same-model"
  | "not-allowed"
  | "gone"
  | "sign-in"
  | "isolation"
  | "other-company"
  | "needs-limit"
  | "no-price"
  /** Paid by use, and its provider doesn't say what an answer uses while it runs. */
  | "no-meter"
  /** Paid by use, and what it cost so far can't be read now. */
  | "no-cost";

/** Whether a model can be a plan's reserve at all; what the owner has to accept is `mustAccept`. */
export function choiceProblem(
  from: PlanProvider | undefined,
  choice: ReserveChoice,
  providers: readonly PlanProvider[],
  covered: Covered,
): ReserveProblem | null {
  const to = providers.find((provider) => provider.instanceId === choice.model.instanceId);
  if (!to || to.enabled === false || to.installed === false) return "gone";
  if (to.models?.length && !to.models.some((model) => model.slug === choice.model.model)) return "gone";
  if (to.auth?.status === "unauthenticated") return "sign-in";
  if (paidByUse(to) && !reportsUse(to)) return "no-meter";
  // From an account that isn't covered to another of the same kind, the bot is held no less than before.
  if (
    covered &&
    !covered.includes(to.instanceId) &&
    (!from || covered.includes(from.instanceId) || from.driver !== to.driver)
  )
    return "isolation";
  return null;
}

// ---- What the app is told ----

/** Why a conversation left its model. */
export type ReserveWhy = { kind: "percent"; percent: number } | { kind: "stopped" };

/** Why it came back: the plan renewed, somebody asked, the reserve ran out or can't be used any more, or the owner turned this off. */
export type BackWhy = "renewed" | "asked" | "reserve-out" | "off" | ReserveProblem;

/** Why a kept message waits for a person and not for a plan: it was sent twice and stopped again, T3 doesn't take it, or its bot was paused. */
export type ReserveAsk = "again" | "stuck" | "paused";

/** What happened in a conversation, newest last: the cards of its history. Times are epoch ms. */
export type ReserveEvent = { id: string; at: number; from: ModelSelection; to: ModelSelection } & (
  | { kind: "switched"; why: ReserveWhy; renewsAt: number | null; runId?: string }
  | { kind: "back"; answers: number; why: BackWhy }
  | { kind: "failed"; problem: ReserveProblem | "busy" | "refused" }
  /** The message is kept: nothing can answer it now (`unsure`: an app call was cut, and nobody knows if it happened). `stopped`: on which model. */
  | {
      kind: "waiting";
      until: number | null;
      runId: string;
      unsure?: string[];
      ask?: ReserveAsk;
      /** With `ask: "paused"`: the person already said that it goes, so it does when the bot is back. */
      yes?: true;
      stopped?: ModelSelection;
    }
  | { kind: "cancelled"; runId: string }
  /** It won't go by itself any more: it waited too long, or (`overtaken`) something else went first in its conversation. */
  | { kind: "expired"; runId: string; overtaken?: true }
);

/** A conversation now. */
export type ReserveThread = {
  bot: string;
  /** On the reserve, with the model it goes back to. */
  on?: { from: ModelSelection; to: ModelSelection; since: number; renewsAt: number | null; answers: number };
  waiting?: { until: number | null; runId: string; unsure?: string[]; ask?: ReserveAsk; yes?: true };
  /** The last answer a plan stopped that went on or waits: what else says "the plan ran out" stays quiet about it. */
  took?: string;
  /** It changed provider, and its next message waits for the note of what was done before. */
  owes?: true;
  events: ReserveEvent[];
};
/** A run of a routine that used the reserve. */
export type ReserveRun = {
  taskId: string;
  at: number;
  from: ModelSelection;
  to: ModelSelection;
  percent: number | null;
};
export type ReserveView = {
  settings: ReserveSettings;
  covered: Covered;
  threads: Record<string, ReserveThread>;
  runs: ReserveRun[];
  /** How the accounts and models named here are called, also those T3 doesn't offer now (one that asks to sign in again). */
  names: Pick<PlanProvider, "instanceId" | "displayName" | "models">[];
};

export const sameChoice = (left: ReserveChoice, right: ReserveChoice) => sameModel(left.model, right.model);

/** What `unsure` says for a helper's work nobody can read and for a call with no name; the app says them in words. */
export const A_HELPER = "a helper";
export const A_TOOL = "a tool";
/** The same for what came before the part of an answer T3 still gives. */
export const A_GAP = "earlier calls";

/** The id of the message that goes on from a run a plan stopped: the same each time, so it is sent once. */
export const CONTINUE_PREFIX = "kinbot-reserve:";
export const continueId = (runId: string) => `${CONTINUE_PREFIX}${runId}`;

/** The id of the note that tells a model what another did in apps, when a conversation changes provider after an answer that was cut. */
export const NOTE_PREFIX = "kinbot-reserve-note:";

type RunRef = { id?: unknown; userMessageId?: unknown; status?: unknown; restartContinuationOfRunId?: unknown };
/** The run another goes on from: with a message of Kinbot's, or T3's own after it was started again; null when it begins by itself. */
export const goesOnFrom = (run: RunRef): string | null =>
  typeof run.userMessageId === "string" && run.userMessageId.startsWith(CONTINUE_PREFIX)
    ? run.userMessageId.slice(CONTINUE_PREFIX.length)
    : typeof run.restartContinuationOfRunId === "string"
      ? run.restartContinuationOfRunId
      : null;

/** The run a person, a bot or a routine started, of an answer that went on in others. */
export function originRun<T extends RunRef>(runs: readonly T[], run: T): T {
  let origin = run;
  for (let step = 0; step < runs.length; step += 1) {
    const before = goesOnFrom(origin);
    const found = before === null ? undefined : runs.find((one) => one.id === before);
    if (!found) break;
    origin = found;
  }
  return origin;
}

/** How long T3 gets to go on by itself with an answer it cut, after it was started again. */
export const T3_GOES_ON_MS = 20_000;

/** The run that goes on from `runId` after its plan stopped or T3 was started again, through every stop there was; itself when none does. */
export const continuedRun = (runs: readonly RunRef[], runId: string): string => runsOn(runs, runId).at(-1)!;
/** `runId` and the runs that went on from it, in order. */
export function runsOn(runs: readonly RunRef[], runId: string): string[] {
  const ids = [runId];
  for (let step = 0; step < runs.length; step += 1) {
    const id = ids.at(-1)!;
    // T3 also begins one after an answer that was whole, to tell of the work it lost: that one's outcome stays its own.
    const whole = runs.find((run) => run.id === id)?.status === "completed";
    const next =
      runs.find((run) => run.userMessageId === continueId(id)) ??
      (whole ? undefined : runs.find((run) => run.restartContinuationOfRunId === id));
    if (typeof next?.id !== "string" || ids.includes(next.id)) break;
    ids.push(next.id);
  }
  return ids;
}
