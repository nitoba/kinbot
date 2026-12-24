// Settings › Usage and limits (issue #290): the choices the page keeps (`plan-usage.json`), the dollar-to-real quote, and the
// facts it shows about use, read out of the usage ledger the spend code already keeps. Counts only, like that ledger: no
// prompt, no title and no path leaves here.
//
//   GET /api/plan-usage[?fresh=1]   -> PlanUsageView (shared/plan-usage.mts)
//   PUT /api/plan-usage             a patch of the choices (unit, warnAt, pauseAt, plans, apiLimits) -> 200 PlanUsageView
//
// What a plan will do (will it last, has it paid for itself) is decided in the app from what T3 reports and these facts; the
// gateway never sees a provider's limits, so it never judges them. What it does with the choices is lend two of them to
// the spend guard: where a limit warns and where it pauses.
import { promises as fs } from "node:fs";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  DEFAULT_PLAN_SETTINGS,
  DEFAULT_RATE,
  applyPlanPatch,
  makerOfModel,
  readPlanSettings,
  thresholdsOf,
  toUsd,
  type BotFacts,
  type Maker,
  type MakerFacts,
  type PlanFacts,
  type PlanSettings,
  type PlanUsageView,
  type Rate,
} from "../shared/plan-usage.mts";
import { priceTokens, shiftDay, type PriceBook, type SpendDisplay } from "../shared/spend.mts";
import { dayIn, type UsageEntry } from "./bot-usage.mts";
import { firstRead } from "./first-read.mts";
import { replaceFile } from "./safe-write.mts";
import type { CapThresholds } from "./spend-cap.mts";

// ---- Facts ----

/** Monday to Sunday of the week `today` (YYYY-MM-DD) is in. */
export function weekOf(today: string): string[] {
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay(); // 0 is Sunday
  const monday = shiftDay(today, -((weekday + 6) % 7));
  return Array.from({ length: 7 }, (_, index) => shiftDay(monday, index));
}

const MAKERS: readonly Maker[] = ["claude", "openai", "gemini", "other"];
const emptyMaker = (): MakerFacts => ({ monthUsd: 0, monthTokens: 0, monthUnpricedTokens: 0, week: Array(7).fill(0) });

/** What the ledger says about this month and this week. `prices` is T3's; a model it doesn't price is counted in tokens only. */
export function buildPlanFacts(input: {
  entries: readonly UsageEntry[];
  prices: PriceBook;
  today: string;
  zone: string;
}): PlanFacts {
  const { entries, prices, today, zone } = input;
  const weekDays = weekOf(today);
  const month = today.slice(0, 7);
  const makers = Object.fromEntries(MAKERS.map((maker) => [maker, emptyMaker()])) as Record<Maker, MakerFacts>;
  const bots = new Map<string, BotFacts>();
  let since: string | null = null;
  for (const entry of entries) {
    if (since === null || entry.day < since) since = entry.day;
    if (entry.day > today) continue;
    const tokens = { input: entry.input, cached: entry.cached, cacheWrite: entry.cacheWrite, output: entry.output };
    const total = tokens.input + tokens.cached + tokens.cacheWrite + tokens.output;
    const usd = priceTokens(tokens, prices[entry.model]);
    const maker = makers[makerOfModel(entry.model)];
    if (entry.day.startsWith(month)) {
      maker.monthTokens += total;
      if (usd === null) maker.monthUnpricedTokens += total;
      else maker.monthUsd += usd;
    }
    const slot = weekDays.indexOf(entry.day);
    if (slot < 0) continue;
    maker.week[slot]! += total;
    const bot = bots.get(entry.bot) ?? { bot: entry.bot, tokens: 0, usd: 0, unpricedTokens: 0 };
    bot.tokens += total;
    if (usd === null) bot.unpricedTokens += total;
    else bot.usd += usd;
    bots.set(entry.bot, bot);
  }
  return {
    today,
    zone,
    since,
    weekDays,
    makers,
    bots: [...bots.values()].toSorted((a, b) => b.tokens - a.tokens),
  };
}

// ---- The dollar's quote in reais ----

const RATE_URL = "https://open.er-api.com/v6/latest/USD";
const RATE_FRESH_MS = 12 * 3_600_000;
const RATE_TIMEOUT_MS = 4000;

/** A quote read from the answer of the public rate service, or null when it isn't one a person could use. */
export function parseRate(body: unknown): number | null {
  if (!body || typeof body !== "object") return null;
  const { result, rates } = body as { result?: unknown; rates?: { BRL?: unknown } | null };
  const brl = rates?.BRL;
  if (result !== "success" || typeof brl !== "number" || !Number.isFinite(brl)) return null;
  return brl > 1 && brl < 50 ? brl : null;
}

/**
 * The quote, kept in a file. It is read from the internet at most twice a day and only when somebody needs reais (a plan priced
 * in reais, or reais as the unit), and a read that fails or answers nonsense leaves the last quote. The request carries
 * nothing about the person: it is a plain GET for a public page. `get` never waits for it.
 */
export function createRateSource({
  file,
  needed,
  fetcher = fetch,
  now = Date.now,
}: {
  file: string;
  needed: () => Promise<boolean>;
  fetcher?: typeof fetch;
  now?: () => number;
}) {
  let saved: Rate | null = null;
  let loaded = false;
  let reading: Promise<void> | null = null;

  const load = firstRead(() => loaded || null, readQuote);
  async function readQuote(): Promise<boolean> {
    try {
      const value = JSON.parse(await fs.readFile(file, "utf8")) as Partial<Rate>;
      if (typeof value.usdBrl === "number" && value.usdBrl > 1 && value.usdBrl < 50 && typeof value.at === "string")
        saved = { usdBrl: value.usdBrl, at: value.at, source: "saved" };
    } catch {
      /* No quote yet, or a file that isn't one: the default stands in. */
    }
    return (loaded = true);
  }

  const refresh = async () => {
    try {
      const response = await fetcher(RATE_URL, { signal: AbortSignal.timeout(RATE_TIMEOUT_MS), redirect: "error" });
      if (!response.ok) return;
      const usdBrl = parseRate(await response.json());
      if (usdBrl === null) return;
      saved = { usdBrl, at: new Date(now()).toISOString(), source: "live" };
      await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await replaceFile(file, `${JSON.stringify({ usdBrl, at: saved.at })}\n`, 0o600);
    } catch {
      /* Offline, blocked or slow: the last quote stands. */
    }
  };

  return {
    async get(): Promise<Rate> {
      await load();
      const age = saved ? now() - Date.parse(saved.at) : Infinity;
      if (age > RATE_FRESH_MS && !reading && (await needed().catch(() => false))) {
        reading ??= refresh().finally(() => (reading = null)); // another caller may have begun one meanwhile
      }
      if (!saved) return DEFAULT_RATE;
      return age <= RATE_FRESH_MS && saved.source === "live" ? saved : { ...saved, source: "saved" };
    },
    /** Waits for the read that is on its way, if any (tests, and the first answer after a start). */
    settled: () => reading ?? Promise.resolve(),
  };
}

// ---- The choices ----

export type PlanUsageDeps = {
  file: string;
  entries: () => Promise<readonly UsageEntry[]>;
  prices: () => Promise<PriceBook>;
  zone: () => Promise<string>;
  /** Brings the ledger up to date before a screen that shows use is read (the same wait the spend view makes). */
  beforeFacts?: () => Promise<void>;
  rate: () => Promise<Rate>;
  /** The choices changed: caps are judged again against the new thresholds. */
  changed?: () => Promise<void> | void;
  now?: () => number;
};

export function createPlanUsage(deps: PlanUsageDeps) {
  const now = deps.now ?? Date.now;
  let state: PlanSettings | null = null;
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T,>(work: () => Promise<T>): Promise<T> => {
    const next = chain.then(work, work);
    chain = next.catch(() => {});
    return next;
  };

  const load = firstRead(() => state, readStore);
  async function readStore(): Promise<PlanSettings> {
    try {
      state = readPlanSettings(JSON.parse(await fs.readFile(deps.file, "utf8")));
    } catch (error) {
      // A file that is there and isn't readable is kept aside, never written over: the person's prices are in it.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        await fs.rename(deps.file, `${deps.file}.broken`).catch(() => {});
      state = readPlanSettings(null);
    }
    return state;
  }

  const save = async (next: PlanSettings) => {
    await fs.mkdir(path.dirname(deps.file), { recursive: true, mode: 0o700 });
    await replaceFile(deps.file, `${JSON.stringify(next, null, 2)}\n`, 0o600);
    state = next;
  };

  return {
    settings: load,
    /** What a cap is judged by. */
    async thresholds(): Promise<CapThresholds> {
      return thresholdsOf(await load());
    },
    /** How the spend view counts money: the unit, the quote, and what the plans cost a month in dollars. */
    async display(): Promise<SpendDisplay> {
      const settings = await load();
      const rate = await deps.rate();
      const prices = Object.values(settings.plans);
      const planUsd = prices.length ? prices.reduce((sum, money) => sum + toUsd(money, rate), 0) : null;
      return { unit: settings.unit, usdBrl: rate.usdBrl, planUsd };
    },
    /** Whether a number in reais is on screen or about to be: a plan priced in reais, or reais as the unit. */
    async wantsReais(): Promise<boolean> {
      const settings = await load();
      return (
        settings.unit === "brl" ||
        Object.values({ ...settings.plans, ...settings.apiLimits }).some((money) => money.currency === "BRL")
      );
    },
    async view({ fresh = false }: { fresh?: boolean } = {}): Promise<PlanUsageView> {
      const settings = await load();
      if (fresh) await deps.beforeFacts?.().catch(() => {});
      const zone = await deps.zone();
      const [entries, prices, rate] = await Promise.all([
        deps.entries(),
        deps.prices().catch(() => ({}) as PriceBook),
        deps.rate(),
      ]);
      return { settings, rate, facts: buildPlanFacts({ entries, prices, today: dayIn(zone, now()), zone }) };
    },
    update: (patch: unknown) =>
      serial(async () => {
        const current = await load();
        const next = applyPlanPatch(current, patch);
        if ("error" in next) throw Object.assign(new Error(next.error), { status: 400 });
        if (JSON.stringify(next) === JSON.stringify(current)) return;
        await save(next);
        await Promise.resolve(deps.changed?.()).catch(() => {});
      }),
  };
}

export type PlanUsage = ReturnType<typeof createPlanUsage>;
export { DEFAULT_PLAN_SETTINGS };

// ---- Routes ----

const ROUTE = /^\/api\/plan-usage$/;
const noStore = { "cache-control": "no-store" };

export function createPlanUsageRoutes({
  plan,
  send,
  readBody,
  requireJson,
  checkOrigin,
}: {
  plan: PlanUsage;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
}) {
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      if (!ROUTE.test(url.pathname)) return false;
      try {
        if (req.method === "GET") {
          send(res, 200, await plan.view({ fresh: url.searchParams.get("fresh") === "1" }), noStore);
          return true;
        }
        if (req.method !== "PUT") {
          send(res, 405, { error: "Use GET or PUT" }, { allow: "GET, PUT" });
          return true;
        }
        if (!checkOrigin(req)) {
          send(res, 403, { error: "cross-origin request refused" });
          return true;
        }
        requireJson(req);
        await plan.update(await readBody(req, 8 * 1024));
        send(res, 200, await plan.view(), noStore);
      } catch (error) {
        const status = (error as { status?: number }).status ?? 500;
        send(res, status, { error: status === 500 ? "Couldn't save that." : (error as Error).message });
      }
      return true;
    },
  };
}
