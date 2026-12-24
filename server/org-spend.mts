// Team usage and limits (organizations stage 3). The usage ledger (bot-usage.mts) says what each turn cost; this file says whose
// turn it was and what the organization has set as a limit, and answers three things:
//
//   - `view` / `ownView`: the month's spend of an organization, each of its rooms and each of its people (never a message, a title
//     or a chat id: only money and tokens), and a person's own.
//   - `setLimit`: a monthly limit for the organization, a room or a person, in dollars. The screen shows it in the person's unit
//     ("Count in", Settings › Usage and limits, #290); the gateway keeps dollars.
//   - `gate.allows(attribution)`: may a turn that a person started run now. The room's post, a bot another one brings in, a
//     routine a person starts and a private chat all ask it; at a limit the turn does not run (429 `spend-limit`).
//
// Whose a turn was comes from `AttributionSource`s (room-author.mts `roomAttributions`, and the private chats' own). What a source
// finds is kept (`attributed`, by ledger key), because a room's index keeps only its newest messages while a month is long; a
// source's provisional guess (a member thread whose run the room hasn't recorded yet) is not. A turn no source knows is the
// server owner's own (their conversations with their bots, a bot's helpers, a routine): no organization counts it, the owner's
// "Usage and limits" does. The month turns on the 1st in the install's time zone, the same one the bot caps use.
//
// Limits are soft by a few seconds' worth of spend: a turn is judged before it starts on what the finished turns cost (`check`),
// and while it runs on T3's live figures every few seconds (`live`, room-turn.mts), which stops it once a limit is crossed. A
// limit that applies to the person but can't be checked (the ledger unread for minutes, the file unreadable) refuses
// (`not-checked`); with no limit that applies, nothing is asked of the ledger.
import { promises as fs } from "node:fs";
import path from "node:path";
import type { Role } from "../shared/people.mts";
import { makerOfModel, type Maker } from "../shared/plan-usage.mts";
import {
  MAX_ORG_LIMIT_USD,
  MONTH,
  usageState,
  type LimitInput,
  type OrgUsageView,
  type OwnUsageOrg,
  type OwnUsageView,
  type PersonUsage,
  type RoomUsage,
  type UsageLine,
} from "../shared/org-spend.mts";
import { SPEND_NOT_CHECKED, type SpendDecision, type TurnAttribution } from "../shared/room-people.mts";
import { EMPTY_PRICES, priceTokens, tokenTotal, type PriceBook, type SpendDisplay } from "../shared/spend.mts";
import { dayIn, type UsageEntry } from "./bot-usage.mts";
import type { AttributionSource } from "./room-author.mts";
import type { LiveTurn } from "./spend-live.mts";
import { firstRead } from "./first-read.mts";
import { replaceFile } from "./safe-write.mts";
import { can } from "./permission-check.mts";
import type { Held } from "../shared/permissions.mts";

/** The default share of a limit at which it warns: Settings › Usage and limits' "Warn at". */
export const DEFAULT_WARN_AT = 0.8;
const MAX_MONTHS = 12;
/** A read of the ledger older than this can't say a person is under a limit: their turn is `not-checked`. */
export const STALE_MS = 5 * 60_000;
/** How long new marks wait before they are written: one write for a burst of turns. */
const SAVE_DELAY_MS = 5_000;

type OrgLimits = { org?: number; rooms: Record<string, number>; people: Record<string, number> };
type OrgSpendFile = {
  version: 1;
  limits: Record<string, OrgLimits>;
  /** What the sources said of a turn, by ledger key, for the turns whose room or person the sources may forget. */
  /** Whose each counted turn is; null, a routine's turn that was the server owner's when it was counted. */
  attributed: Record<string, TurnAttribution | null>;
  /** Set once the routines' turns from before they were counted for people are marked as the owner's. */
  routines?: true;
  /** The warnings already sent, by month: `org:<org>`, `room:<org>:<room>`, `person:<org>:<person>`, each with `:limit` for the stop. */
  warned: Record<string, string[]>;
  /**
   * The file was found unreadable (kept aside as `broken`): what limits it held is unknown, so every person's turn is refused
   * (`not-checked`) in the organizations there were then (`orgs`; absent: every organization, when they couldn't be told) but
   * those in `known`, whose admin has saved a limit since (what they saved is the organization's limits now). Gone once each
   * of `orgs` is known or gone, or when the owner puts a good file back with Kinbot stopped.
   */
  unknown?: { broken: string; known: string[]; orgs?: string[] };
};

/** What an admin is told, once a month for each limit that gets close and each that is reached. */
export type OrgSpendNotice = {
  orgId: string;
  scope: "org" | "room" | "person";
  /** The room or the person; absent for the organization. */
  id?: string;
  level: "warn" | "limit";
  usd: number;
  limitUsd: number;
  resetsAt: string;
};

export type OrgSpendDeps = {
  file: string;
  entries: () => Promise<readonly UsageEntry[]>;
  prices: () => Promise<PriceBook>;
  zone: () => Promise<string>;
  /** Whose a turn was: tried in order, and the first that knows wins. */
  sources: () => Promise<readonly AttributionSource[]>;
  /** Whether a routine was the server owner's at `at` (now, without it), for sure: one a person is just having made isn't. */
  ownersRoutine?: (taskId: string, bot: string, at?: number) => boolean;
  /** The makers whose AI account is a subscription (a plan with a price): what they cost here is an estimate. */
  subscriptionMakers?: () => Promise<ReadonlySet<Maker>>;
  /** Where a limit warns, 0 to 1. */
  warnAt?: () => Promise<number>;
  display?: () => Promise<SpendDisplay>;
  /** The file couldn't be read as limits (kept aside as `name`): the server owner is told, not only the log. */
  broken?: (name: string) => void;
  /** The organizations there are now (null: can't be told): those whose limits a damaged file may have held. */
  organizations?: () => readonly string[] | null;
  /** The rooms of an organization (those the person may open are decided by the caller). */
  rooms: (orgId: string) => Promise<ReadonlyArray<{ id: string; name: string }>>;
  /** The people of an organization. The server owner is not listed: their turns are nobody's. */
  people: (orgId: string) => ReadonlyArray<{ personId: string; name: string; role: Role; roleName?: string }>;
  /** A name, or "" when the account is gone. */
  personName?: (personId: string) => string;
  notify?: (notice: OrgSpendNotice) => Promise<void>;
  now?: () => number;
  log?: (line: string) => void;
};

type Acc = { usd: number; tokens: number; unpriced: number; estimate: boolean };
type Row = { day: string; attribution: TurnAttribution; acc: Acc };
type Totals = {
  org: Map<string, Acc>;
  room: Map<string, Acc>;
  person: Map<string, Acc>;
  other: Map<string, Acc>;
};
const SEP = "\u0000";
const add = (map: Map<string, Acc>, key: string, acc: Acc) => {
  const sum = map.get(key) ?? { usd: 0, tokens: 0, unpriced: 0, estimate: false };
  sum.usd += acc.usd;
  sum.tokens += acc.tokens;
  sum.unpriced += acc.unpriced;
  sum.estimate ||= acc.estimate;
  map.set(key, sum);
};

function totalsOf(rows: readonly Row[], month: string): Totals {
  const totals: Totals = { org: new Map(), room: new Map(), person: new Map(), other: new Map() };
  for (const { day, attribution, acc } of rows) {
    if (!day.startsWith(month)) continue;
    add(totals.org, attribution.orgId, acc);
    if (attribution.roomId) add(totals.room, `${attribution.orgId}${SEP}${attribution.roomId}`, acc);
    if (attribution.personId) add(totals.person, `${attribution.orgId}${SEP}${attribution.personId}`, acc);
    else add(totals.other, attribution.orgId, acc);
  }
  return totals;
}

const pairKey = (orgId: string, id: string) => `${orgId}${SEP}${id}`;
const NONE: Acc = { usd: 0, tokens: 0, unpriced: 0, estimate: false };

/** The first instant of the next month in `zone`, as an ISO time (found by halving: a zone's day changes at most once an hour). */
export function nextMonthStart(zone: string, now: number): string {
  const today = dayIn(zone, now);
  const [year, month] = today.split("-").map(Number) as [number, number];
  const first = `${month === 12 ? year + 1 : year}-${String(month === 12 ? 1 : month + 1).padStart(2, "0")}-01`;
  let low = now;
  let high = now + 32 * 86_400_000;
  while (high - low > 1000) {
    const mid = Math.floor((low + high) / 2);
    if (dayIn(zone, mid) >= first) high = mid;
    else low = mid;
  }
  // A month starts on a whole minute in every zone in use; the halving stopped within a second of it.
  return new Date(Math.round(high / 60_000) * 60_000).toISOString();
}

const validLimit = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 && value <= MAX_ORG_LIMIT_USD;

const strings = (list: unknown): string[] =>
  Array.isArray(list) ? list.filter((id): id is string => typeof id === "string") : [];

function readFile(raw: unknown): OrgSpendFile | null {
  if (!raw || typeof raw !== "object") return null;
  const file = raw as Partial<OrgSpendFile>;
  if (file.version !== 1 || !file.limits || typeof file.limits !== "object") return null;
  const limits: Record<string, OrgLimits> = {};
  for (const [orgId, value] of Object.entries(file.limits)) {
    const given = value as Partial<OrgLimits> | null;
    const one: OrgLimits = { rooms: {}, people: {} };
    if (validLimit(given?.org)) one.org = given.org;
    for (const field of ["rooms", "people"] as const)
      for (const [id, limit] of Object.entries(given?.[field] ?? {})) if (validLimit(limit)) one[field][id] = limit;
    limits[orgId] = one;
  }
  const attributed: Record<string, TurnAttribution | null> = {};
  for (const [key, value] of Object.entries(file.attributed ?? {})) {
    const one = value as Partial<TurnAttribution> | null;
    if (value === null) attributed[key] = null;
    if (!one || typeof one.orgId !== "string") continue;
    attributed[key] = {
      orgId: one.orgId,
      roomId: typeof one.roomId === "string" ? one.roomId : null,
      personId: typeof one.personId === "string" ? one.personId : null,
      privateChat: one.privateChat === true,
    };
  }
  const warned: Record<string, string[]> = {};
  for (const [month, keys] of Object.entries(file.warned ?? {}))
    if (MONTH.test(month) && Array.isArray(keys)) warned[month] = keys.filter((key) => typeof key === "string");
  const unknown = file.unknown as Partial<NonNullable<OrgSpendFile["unknown"]>> | undefined;
  return {
    version: 1,
    limits,
    attributed,
    warned,
    ...(file.routines === true ? { routines: true as const } : {}),
    ...(unknown && typeof unknown === "object" && typeof unknown.broken === "string"
      ? {
          unknown: {
            broken: unknown.broken,
            known: strings(unknown.known),
            ...(Array.isArray(unknown.orgs) ? { orgs: strings(unknown.orgs) } : {}),
          },
        }
      : {}),
  };
}

/** What a person is shown of how money is counted: the unit and the quote. What the owner's plans cost is the owner's, and "%
 * of the plan" is a share of the owner's plan, not the person's: they count in money (reais when the install has a quote). */
const personDisplay = (shown: SpendDisplay | null): SpendDisplay | null =>
  shown
    ? {
        unit: shown.unit === "percent" ? (shown.usdBrl > 0 ? "brl" : "usd") : shown.unit,
        usdBrl: shown.usdBrl,
        planUsd: null,
      }
    : null;

/** One line of the screen from what was spent and the limit it has. */
const line = (acc: Acc | undefined, limit: number | undefined, warnAt: number): UsageLine => {
  const sum = acc ?? NONE;
  const limitUsd = limit ?? null;
  return {
    usd: sum.usd,
    tokens: sum.tokens,
    unpricedTokens: sum.unpriced,
    limitUsd,
    ratio: limitUsd ? sum.usd / limitUsd : null,
    state: usageState(sum.usd, sum.tokens, limitUsd, warnAt),
    estimate: sum.estimate,
  };
};

export function createOrgSpend(deps: OrgSpendDeps) {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? (() => {});
  let state: OrgSpendFile | null = null;
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T,>(work: () => Promise<T>): Promise<T> => {
    const next = chain.then(work, work);
    chain = next.catch(() => {});
    return next;
  };

  /**
   * The file, read once (one read at a time). Missing: no limits yet. Not JSON or not an org-spend file: kept aside under a name
   * of its own (never over an earlier one), the owner is told, and the limits are unknown (`unknown`, written at once so a
   * restart keeps it): no person's turn runs until the owner puts the file back or an admin saves the organization's limits
   * again. Any other error (a disk that can't be read now) is thrown: nothing is decided on limits that couldn't be read, and
   * the next call tries again.
   */
  const load = firstRead(() => state, readState);
  async function readState(): Promise<OrgSpendFile> {
    let text: string;
    try {
      text = await fs.readFile(deps.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return (state = { version: 1, limits: {}, attributed: {}, warned: {} });
    }
    let saved: OrgSpendFile | null = null;
    try {
      saved = readFile(JSON.parse(text));
    } catch {}
    if (!saved) {
      const name = `${path.basename(deps.file)}.broken-${new Date(now()).toISOString().replace(/[:.]/g, "-")}`;
      await fs.link(deps.file, path.join(path.dirname(deps.file), name)); // fails rather than replace one already there
      await fs.unlink(deps.file);
      log(`org-spend: file unreadable; kept as ${name}; people's turns wait until the limits are set again`);
      // Only the organizations there are now may have had limits in it: one made later has none, and isn't held.
      const there = (() => {
        try {
          return deps.organizations?.() ?? null;
        } catch {
          return null;
        }
      })();
      const unknown = { broken: name, known: [], ...(there ? { orgs: [...there] } : {}) };
      state = { version: 1, limits: {}, attributed: {}, warned: {}, unknown };
      deps.broken?.(name);
      await save().catch((error) => log(`org-spend: couldn't save: ${(error as Error).message}`));
      return state;
    }
    return (state = saved);
  }
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  async function save() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = null;
    await fs.mkdir(path.dirname(deps.file), { recursive: true, mode: 0o700 });
    await replaceFile(deps.file, `${JSON.stringify(state)}\n`, 0o600);
  }
  /** New marks are written a few seconds later, once for a burst of turns; a limit or a warning is written at once. */
  function saveSoon() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      void serial(save).catch((error) => log(`org-spend: couldn't save: ${(error as Error).message}`));
    }, SAVE_DELAY_MS);
    saveTimer.unref?.();
  }

  // ---- What the ledger holds, attributed ----

  let rows: Row[] = [];
  /** The ledger keys the last read had: a live turn already among them isn't counted twice. */
  let ledgerKeys = new Set<string>();
  /** The current month's sums as of the last refresh: what `allows` reads, so it never waits. */
  let snapshot: { month: string; zone: string; totals: Totals; at: number } | null = null;
  let refreshing: Promise<void> | null = null;
  let again: Promise<void> | null = null;

  const warnAtNow = async () => {
    const value = await deps.warnAt?.().catch(() => null);
    return typeof value === "number" && value > 0 && value < 1 ? value : DEFAULT_WARN_AT;
  };

  async function refreshNow() {
    const [entries, prices, zone, sources, subscription, s] = await Promise.all([
      deps.entries(),
      deps.prices().catch(() => EMPTY_PRICES),
      deps.zone(),
      deps.sources(),
      deps.subscriptionMakers?.().catch(() => new Set<Maker>()) ?? new Set<Maker>(),
      load(),
    ]);
    let changed = false;
    const next: Row[] = [];
    const live = new Set<string>();
    for (const entry of entries) {
      live.add(entry.key);
      let attribution: TurnAttribution | null = s.attributed[entry.key] ?? null;
      if (!attribution && s.attributed[entry.key] === undefined) {
        const key = {
          ...(entry.at !== undefined ? { at: entry.at } : {}),
          ...(entry.run ? { run: entry.run } : {}),
          ...(entry.thread ? { thread: entry.thread } : {}),
          ...(entry.task ? { task: entry.task } : {}),
        };
        let found: ReturnType<AttributionSource> = null;
        for (const source of sources) {
          found = source(key);
          if (found) break;
        }
        // A turn no source knows is the server owner's own (their chats, a bot's helpers, a routine of theirs): no organization counts it.
        // A routine's turn stays whose it was when it ran, whoever changes the routine later. One from before this was kept is the owner's.
        const owners =
          entry.task !== undefined && (!s.routines || deps.ownersRoutine?.(entry.task, entry.bot, entry.at) === true);
        if (owners && (!found || found.personId !== null)) {
          s.attributed[entry.key] = null;
          changed = true;
          continue;
        }
        if (!found) continue;
        attribution = {
          orgId: found.orgId,
          roomId: found.roomId,
          personId: found.personId,
          privateChat: found.privateChat,
        };
        // A guess from the thread alone counts for this read only: the next one may know the run, and whose it was.
        if (!found.provisional || owners) {
          s.attributed[entry.key] = attribution;
          changed = true;
        }
      }
      if (!attribution) continue; // a routine's turn that was the owner's
      const tokens = { input: entry.input, cached: entry.cached, cacheWrite: entry.cacheWrite, output: entry.output };
      const total = tokenTotal(tokens);
      const usd = priceTokens(tokens, prices[entry.model]);
      next.push({
        day: entry.day,
        attribution,
        acc: {
          usd: usd ?? 0,
          tokens: total,
          unpriced: usd === null ? total : 0,
          // A subscription is paid by the month, not by the turn: the dollars are what the same use would cost by the API.
          estimate: usd === null || subscription.has(makerOfModel(entry.model)),
        },
      });
    }
    // A turn that is no longer in the ledger (older than 90 days) no longer needs its mark. An empty ledger forgets nothing.
    if (entries.length) {
      for (const key of Object.keys(s.attributed))
        if (!live.has(key)) {
          delete s.attributed[key];
          changed = true;
        }
    }
    if (!s.routines) {
      s.routines = true;
      changed = true;
    }
    rows = next;
    ledgerKeys = live;
    const at = now();
    const month = dayIn(zone, at).slice(0, 7);
    snapshot = { month, zone, totals: totalsOf(rows, month), at };
    if (changed) saveSoon();
    await warnAdmins().catch((error) => log(`org-spend: ${(error as Error).message}`));
  }

  const start = () =>
    (refreshing = serial(refreshNow)
      .catch((error) => log(`org-spend: ${(error as Error).message}`))
      .finally(() => (refreshing = null)));
  /**
   * Reads the ledger again unless a read newer than `maxAgeMs` is there. One read at a time, shared by whoever asks. `fresh`
   * (the ledger just took new turns) never reuses a read already under way, which may have started before them: it waits for
   * that one and reads again.
   */
  function refresh({ maxAgeMs = 0, fresh = false }: { maxAgeMs?: number; fresh?: boolean } = {}): Promise<void> {
    if (!fresh && snapshot && now() - snapshot.at < maxAgeMs) return Promise.resolve();
    if (!refreshing) return start();
    if (!fresh) return refreshing;
    again ??= refreshing.then(() => {
      again = null;
      return refreshing ?? start();
    });
    return again;
  }

  // ---- Limits ----

  const limitsOf = (s: OrgSpendFile, orgId: string): OrgLimits => s.limits[orgId] ?? { rooms: {}, people: {} };
  /** The organization's limits were in a file that couldn't be read, and nobody has saved them since. */
  const unknownFor = (s: OrgSpendFile, orgId: string): boolean =>
    !!s.unknown && !s.unknown.known.includes(orgId) && (!s.unknown.orgs || s.unknown.orgs.includes(orgId));
  /** Every organization the damaged file may have held is known again (or gone): the file is whole again. */
  const settle = (s: OrgSpendFile) => {
    if (s.unknown?.orgs && s.unknown.orgs.every((id) => s.unknown!.known.includes(id))) delete s.unknown;
  };

  /** The month the counts are of, and when it ends. After a month turned and before the next refresh, nothing is spent yet. */
  function current(): { totals: Totals; resetsAt: string } | null {
    if (!snapshot) return null;
    const at = now();
    const month = dayIn(snapshot.zone, at).slice(0, 7);
    return {
      totals:
        month === snapshot.month
          ? snapshot.totals
          : { org: new Map(), room: new Map(), person: new Map(), other: new Map() },
      resetsAt: nextMonthStart(snapshot.zone, at),
    };
  }

  /**
   * May a turn that a person started run. The server owner's own turns (`personId: null`) and a turn in no organization are never
   * stopped here: the owner's limits are the bot caps (spend.mts). The most specific limit that is reached is the reason.
   */
  /** Whether any limit applies to this turn: with none, nothing needs the ledger. Limits that can't be read apply. */
  const limited = (attribution: TurnAttribution): boolean => {
    if (!state || unknownFor(state, attribution.orgId)) return true;
    const limits = state.limits[attribution.orgId];
    if (!limits) return false;
    return (
      limits.org !== undefined ||
      (attribution.personId !== null && limits.people[attribution.personId] !== undefined) ||
      (attribution.roomId !== null && limits.rooms[attribution.roomId] !== undefined)
    );
  };

  /** The decision on the last read, with `extraUsd` (what the turn running now used so far) added to each sum. */
  function decide(attribution: TurnAttribution, extraUsd: number): SpendDecision {
    if (attribution.personId === null || !limited(attribution)) return { ok: true };
    if (!state || unknownFor(state, attribution.orgId)) return SPEND_NOT_CHECKED;
    const limits = state.limits[attribution.orgId]!;
    const standing = current();
    if (!standing || now() - snapshot!.at > STALE_MS) return SPEND_NOT_CHECKED;
    const { totals, resetsAt } = standing;
    const zone = snapshot!.zone;
    const over = (limit: number | undefined, acc: Acc | undefined) =>
      limit !== undefined && (acc?.usd ?? 0) + extraUsd >= limit;
    if (over(limits.people[attribution.personId], totals.person.get(pairKey(attribution.orgId, attribution.personId))))
      return { ok: false, reason: "person-limit", resetsAt, zone };
    if (
      attribution.roomId &&
      over(limits.rooms[attribution.roomId], totals.room.get(pairKey(attribution.orgId, attribution.roomId)))
    )
      return { ok: false, reason: "room-limit", resetsAt, zone };
    if (over(limits.org, totals.org.get(attribution.orgId))) return { ok: false, reason: "org-limit", resetsAt, zone };
    return { ok: true };
  }

  const gate = {
    /** On the last read, without waiting. A limit that applies but couldn't be checked lately refuses (`not-checked`). */
    allows: (attribution: TurnAttribution): SpendDecision => decide(attribution, 0),
    /** `allows`, after the ledger was read again if it is older than `maxAgeMs` (default 10 s). Never throws. */
    async check(attribution: TurnAttribution, maxAgeMs = 10_000): Promise<SpendDecision> {
      if (attribution.personId === null) return { ok: true };
      try {
        await load();
        if (limited(attribution)) await refresh({ maxAgeMs });
      } catch (error) {
        log(`org-spend: couldn't check a turn: ${(error as Error).message}`);
      }
      return decide(attribution, 0);
    },
    /**
     * `check` for a turn that is running: what its turns used so far (T3's live figures and its finished turns the ledger
     * doesn't have yet) counts too, so a long, expensive turn is stopped when it crosses a limit, not after.
     */
    async live(attribution: TurnAttribution, running: readonly LiveTurn[]): Promise<SpendDecision> {
      if (attribution.personId === null) return { ok: true };
      try {
        await load();
        if (!limited(attribution)) return { ok: true };
        await refresh({ maxAgeMs: 10_000 });
        const prices = await deps.prices().catch(() => EMPTY_PRICES);
        let usd = 0;
        for (const turn of running)
          if (!ledgerKeys.has(turn.key)) usd += priceTokens(turn.tokens, prices[turn.model]) ?? 0;
        return decide(attribution, usd);
      } catch (error) {
        log(`org-spend: couldn't check a running turn: ${(error as Error).message}`);
        return decide(attribution, 0);
      }
    },
  };

  /** How money is shown to who asks: the server owner as they set it, a person without the plans' prices. */
  const display = async (serverOwner: boolean) =>
    serverOwner ? await displayNow() : personDisplay(await displayNow());

  async function setLimit(orgId: string, input: LimitInput) {
    return serial(async () => {
      const s = await load();
      if (input.limitUsd !== null && !validLimit(input.limitUsd)) throw new RangeError("bad-limit");
      const limits = (s.limits[orgId] ??= { rooms: {}, people: {} });
      const before =
        (input.scope === "org"
          ? limits.org
          : (input.scope === "room" ? limits.rooms : limits.people)[input.id ?? ""]) ?? null;
      if (input.scope === "org") {
        if (input.limitUsd === null) delete limits.org;
        else limits.org = input.limitUsd;
      } else {
        if (!input.id) throw new RangeError("bad-limit");
        const map = input.scope === "room" ? limits.rooms : limits.people;
        if (input.limitUsd === null) delete map[input.id];
        else map[input.id] = input.limitUsd;
      }
      if (limits.org === undefined && !Object.keys(limits.rooms).length && !Object.keys(limits.people).length)
        delete s.limits[orgId];
      // An admin who saves a limit while the file's limits are unknown says what the organization's limits are now.
      if (s.unknown && !s.unknown.known.includes(orgId)) s.unknown.known.push(orgId);
      settle(s);
      // A changed limit is a new line: it warns again when it gets close.
      const mark = `${input.scope}:${orgId}${input.scope === "org" ? "" : `:${input.id}`}`;
      for (const [month, keys] of Object.entries(s.warned)) {
        s.warned[month] = keys.filter((entry) => entry !== mark && entry !== `${mark}:limit`);
        if (!s.warned[month]!.length) delete s.warned[month];
      }
      await save();
      await refreshNow().catch((error) => log(`org-spend: ${(error as Error).message}`));
      return before; // what it was, for the action log
    });
  }

  // ---- Warning the admins ----

  async function warnAdmins() {
    const s = await load();
    const standing = current();
    if (!standing || !deps.notify) return;
    const warnAt = await warnAtNow();
    const month = dayIn(snapshot!.zone, now()).slice(0, 7);
    const sent = (s.warned[month] ??= []);
    const before = sent.length;
    const consider = async (
      orgId: string,
      scope: OrgSpendNotice["scope"],
      id: string | undefined,
      limit: number | undefined,
      acc: Acc | undefined,
    ) => {
      if (limit === undefined) return;
      const usd = acc?.usd ?? 0;
      const reading = usageState(usd, acc?.tokens ?? 0, limit, warnAt);
      if (reading !== "warn" && reading !== "limit") return;
      const mark = `${scope}:${orgId}${id ? `:${id}` : ""}`;
      for (const level of reading === "limit" ? (["warn", "limit"] as const) : (["warn"] as const)) {
        const name = level === "limit" ? `${mark}:limit` : mark;
        if (sent.includes(name)) continue;
        sent.push(name);
        // Only the level that holds now is told: a limit passed in one step is one notice ("limit"), not two.
        if (level === "warn" && reading === "limit") continue;
        await deps.notify!({
          orgId,
          scope,
          ...(id ? { id } : {}),
          level,
          usd,
          limitUsd: limit,
          resetsAt: standing.resetsAt,
        }).catch((error) => log(`org-spend: couldn't tell the admins: ${(error as Error).message}`));
      }
    };
    for (const [orgId, limits] of Object.entries(s.limits)) {
      await consider(orgId, "org", undefined, limits.org, standing.totals.org.get(orgId));
      for (const [roomId, limit] of Object.entries(limits.rooms))
        await consider(orgId, "room", roomId, limit, standing.totals.room.get(pairKey(orgId, roomId)));
      for (const [personId, limit] of Object.entries(limits.people))
        await consider(orgId, "person", personId, limit, standing.totals.person.get(pairKey(orgId, personId)));
    }
    let dirty = sent.length !== before;
    if (!sent.length) delete s.warned[month];
    // Months long past are forgotten.
    for (const old of Object.keys(s.warned)
      .filter((name) => name < month)
      .toSorted()
      .slice(0, -2)) {
      delete s.warned[old];
      dirty = true;
    }
    if (dirty) await save();
  }

  // ---- What the screens read ----

  async function monthOf(requested: string | null): Promise<{ month: string; zone: string; currentMonth: string }> {
    const zone = await deps.zone();
    const currentMonth = dayIn(zone, now()).slice(0, 7);
    return { month: requested && MONTH.test(requested) ? requested : currentMonth, zone, currentMonth };
  }
  const displayNow = async () => (await deps.display?.().catch(() => null)) ?? null;

  /**
   * An organization's month: for an admin or the owner of it. Only the server owner (`serverOwner`) sees the money unit as
   * they chose it, with their plan's price; a person sees it as in their own use (`personDisplay`).
   */
  async function view(
    orgId: string,
    requested: string | null = null,
    { serverOwner = false }: { serverOwner?: boolean } = {},
  ): Promise<OrgUsageView> {
    await load();
    await refresh({ maxAgeMs: 10_000 });
    const s = await load();
    const { month, zone, currentMonth } = await monthOf(requested);
    const limits = limitsOf(s, orgId);
    const warnAt = await warnAtNow();
    const totals = totalsOf(
      rows.filter((row) => row.attribution.orgId === orgId),
      month,
    );
    const live = month === currentMonth;
    const rooms: RoomUsage[] = (await deps.rooms(orgId)).map((room) => ({
      roomId: room.id,
      name: room.name,
      ...line(totals.room.get(pairKey(orgId, room.id)), live ? limits.rooms[room.id] : undefined, warnAt),
    }));
    const members = deps.people(orgId);
    const known = new Set(members.map((one) => one.personId));
    const people: PersonUsage[] = members.map((one) => ({
      personId: one.personId,
      name: one.name,
      role: one.role,
      ...(one.roleName ? { roleName: one.roleName } : {}),
      removed: false,
      ...line(totals.person.get(pairKey(orgId, one.personId)), live ? limits.people[one.personId] : undefined, warnAt),
    }));
    // Someone who left but spent this month still counts in the organization's total: they are shown, as a name or "—".
    for (const [mapKey, acc] of totals.person) {
      const [, personId] = mapKey.split(SEP) as [string, string];
      if (!known.has(personId))
        people.push({
          personId,
          name: deps.personName?.(personId) ?? "",
          role: null,
          removed: true,
          ...line(acc, live ? limits.people[personId] : undefined, warnAt),
        });
    }
    const monthsHeld = new Set<string>([currentMonth]);
    for (const row of rows) if (row.attribution.orgId === orgId) monthsHeld.add(row.day.slice(0, 7));
    const other = totals.other.get(orgId) ?? NONE;
    return {
      orgId,
      month,
      months: [...monthsHeld].toSorted().toReversed().slice(0, MAX_MONTHS),
      current: live,
      zone,
      resetsAt: nextMonthStart(zone, now()),
      warnAt,
      display: serverOwner ? await displayNow() : personDisplay(await displayNow()),
      limitsUnknown: unknownFor(s, orgId),
      org: line(totals.org.get(orgId), live ? limits.org : undefined, warnAt),
      other: { usd: other.usd, tokens: other.tokens, unpricedTokens: other.unpriced, estimate: other.estimate },
      rooms: rooms.toSorted((a, b) => b.usd - a.usd || a.name.localeCompare(b.name)),
      people: people.toSorted((a, b) => b.usd - a.usd || a.name.localeCompare(b.name)),
    };
  }

  /** A person's own use in each organization they are in: what they spent, their own limit and whether any limit stops them now. */
  async function ownView(
    personId: string,
    orgs: ReadonlyArray<{ orgId: string; name: string }>,
  ): Promise<OwnUsageView> {
    await load();
    await refresh({ maxAgeMs: 10_000 });
    const s = await load();
    const { month, zone } = await monthOf(null);
    const warnAt = await warnAtNow();
    const standing = current();
    const out: OwnUsageOrg[] = orgs.map(({ orgId, name }) => {
      const acc = standing?.totals.person.get(pairKey(orgId, personId));
      const mine = line(acc, limitsOf(s, orgId).people[personId], warnAt);
      const decision = gate.allows({ orgId, roomId: null, personId, privateChat: false });
      return {
        orgId,
        name,
        usd: mine.usd,
        tokens: mine.tokens,
        unpricedTokens: mine.unpricedTokens,
        limitUsd: mine.limitUsd,
        ratio: mine.ratio,
        state: mine.state,
        estimate: mine.estimate,
        blockedBy: decision.ok ? null : decision.reason,
      };
    });
    return {
      month,
      zone,
      resetsAt: nextMonthStart(zone, now()),
      warnAt,
      display: personDisplay(await displayNow()),
      orgs: out,
    };
  }

  return {
    gate,
    refresh,
    view,
    ownView,
    setLimit,
    display,
    /** The limits of an organization as they stand (for tests and the routes' checks). */
    async limits(orgId: string): Promise<OrgLimits> {
      return structuredClone(limitsOf(await load(), orgId));
    },
    /** An organization was deleted: its limits and marks go. */
    forgetOrganization: (orgId: string) =>
      serial(async () => {
        const s = await load();
        delete s.limits[orgId];
        if (s.unknown?.orgs) {
          s.unknown.orgs = s.unknown.orgs.filter((id) => id !== orgId);
          s.unknown.known = s.unknown.known.filter((id) => id !== orgId);
          settle(s);
        }
        for (const [entry, attribution] of Object.entries(s.attributed))
          if (attribution?.orgId === orgId) delete s.attributed[entry];
        const its = (key: string) =>
          key === `org:${orgId}` ||
          key === `org:${orgId}:limit` ||
          key.startsWith(`room:${orgId}:`) ||
          key.startsWith(`person:${orgId}:`);
        for (const [month, keys] of Object.entries(s.warned)) {
          s.warned[month] = keys.filter((key) => !its(key));
          if (!s.warned[month]!.length) delete s.warned[month];
        }
        await save();
      }),
  };
}

export type OrgSpend = ReturnType<typeof createOrgSpend>;

/**
 * (stage 4) An organization's month as a role that reads only some rooms sees it: its rooms by name, the others summed in one
 * line with no name, id, limit or count (`otherRooms`), so the organization's total stays right; and what it may set a limit
 * on (`limitable`). The people's lines carry no room.
 */
export function usageSeenBy(
  view: OrgUsageView,
  reach: { room: (roomId: string) => boolean; limits: { org: boolean; person: (personId: string) => boolean } },
): OrgUsageView {
  const rooms = view.rooms.filter((room) => reach.room(room.roomId));
  const hidden = view.rooms.filter((room) => !reach.room(room.roomId));
  const sum = hidden.reduce(
    (acc, room) => ({
      usd: acc.usd + room.usd,
      tokens: acc.tokens + room.tokens,
      unpricedTokens: acc.unpricedTokens + room.unpricedTokens,
      estimate: acc.estimate || room.estimate,
    }),
    { usd: 0, tokens: 0, unpricedTokens: 0, estimate: false },
  );
  return {
    ...view,
    rooms,
    ...(sum.usd > 0 || sum.tokens > 0 ? { otherRooms: sum } : {}),
    limitable: {
      org: reach.limits.org,
      rooms: rooms.map((room) => room.roomId),
      people: view.people
        .filter((one) => !one.removed && reach.limits.person(one.personId))
        .map((one) => one.personId)
        .toSorted(),
    },
  };
}

/**
 * Who of an organization hears a limit's warning: who sees its usage, and, for a room's limit, reads that room (its name is
 * in the warning).
 */
export function limitAudience(
  roster: ReadonlyArray<Held & { personId: string }>,
  notice: Pick<OrgSpendNotice, "scope" | "id">,
): string[] {
  return roster
    .filter((one) => can(one, "org.usage") && (notice.scope !== "room" || can(one, "rooms.read", notice.id ?? "")))
    .map((one) => one.personId);
}
/** What the rooms, the private chats and the bots' tools ask before they run a turn a person started. */
export type SpendGate = OrgSpend["gate"];
