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
// finds is kept (`attributed`, by ledger key), because a room's index keeps only its newest messages while a month is long. The
// month turns on the 1st in the install's time zone, the same one the bot caps use. The spend counted is what turns finished:
// a turn already running is never cut, and one that starts is judged on what the finished ones cost.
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
import type { SpendDecision, TurnAttribution } from "../shared/room-people.mts";
import { EMPTY_PRICES, priceTokens, tokenTotal, type PriceBook, type SpendDisplay } from "../shared/spend.mts";
import { dayIn, type UsageEntry } from "./bot-usage.mts";
import type { AttributionSource } from "./room-author.mts";
import { replaceFile } from "./safe-write.mts";

/** The default share of a limit at which it warns: Settings › Usage and limits' "Warn at". */
export const DEFAULT_WARN_AT = 0.8;
const MAX_MONTHS = 12;

type OrgLimits = { org?: number; rooms: Record<string, number>; people: Record<string, number> };
type OrgSpendFile = {
  version: 1;
  limits: Record<string, OrgLimits>;
  /** What the sources said of a turn, by ledger key, for the turns whose room or person the sources may forget. */
  attributed: Record<string, TurnAttribution>;
  /** The warnings already sent, by month: `org:<org>`, `room:<org>:<room>`, `person:<org>:<person>`, each with `:limit` for the stop. */
  warned: Record<string, string[]>;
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
  /** The organization of a bot, or null. A turn no source knows is the bot's organization's, with no room and nobody. */
  botOrg: (slug: string) => string | null;
  /** The makers whose AI account is a subscription (a plan with a price): what they cost here is an estimate. */
  subscriptionMakers?: () => Promise<ReadonlySet<Maker>>;
  /** Where a limit warns, 0 to 1. */
  warnAt?: () => Promise<number>;
  display?: () => Promise<SpendDisplay>;
  /** The rooms of an organization (those the person may open are decided by the caller). */
  rooms: (orgId: string) => Promise<ReadonlyArray<{ id: string; name: string }>>;
  /** The people of an organization. The server owner is not listed: their turns are nobody's. */
  people: (orgId: string) => ReadonlyArray<{ personId: string; name: string; role: Role }>;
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
  const attributed: Record<string, TurnAttribution> = {};
  for (const [key, value] of Object.entries(file.attributed ?? {})) {
    const one = value as Partial<TurnAttribution> | null;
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
  return { version: 1, limits, attributed, warned };
}

const reached = (limit: number | undefined, acc: Acc | undefined) => limit !== undefined && (acc?.usd ?? 0) >= limit;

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

  async function load(): Promise<OrgSpendFile> {
    if (state) return state;
    try {
      const saved = readFile(JSON.parse(await fs.readFile(deps.file, "utf8")));
      if (!saved) throw new Error("not an org-spend file");
      state = saved;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        // Never overwrite a file that could not be read: that would drop every limit on the next save.
        await fs.rename(deps.file, `${deps.file}.broken`).catch(() => {});
        log(`org-spend: file unreadable; kept as ${path.basename(deps.file)}.broken`);
      }
      state = { version: 1, limits: {}, attributed: {}, warned: {} };
    }
    return state;
  }
  async function save() {
    await fs.mkdir(path.dirname(deps.file), { recursive: true, mode: 0o700 });
    await replaceFile(deps.file, `${JSON.stringify(state)}\n`, 0o600);
  }

  // ---- What the ledger holds, attributed ----

  let rows: Row[] = [];
  /** The current month's sums as of the last refresh: what `allows` reads, so it never waits. */
  let snapshot: { month: string; zone: string; totals: Totals; at: number } | null = null;
  let refreshing: Promise<void> | null = null;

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
      if (!attribution) {
        const key = { ...(entry.run ? { run: entry.run } : {}), ...(entry.thread ? { thread: entry.thread } : {}) };
        for (const source of sources) {
          attribution = source(key);
          if (attribution) break;
        }
        if (attribution) {
          s.attributed[entry.key] = attribution;
          changed = true;
        } else {
          const orgId = deps.botOrg(entry.bot);
          // A turn in no organization is the server owner's own: no organization counts it.
          if (!orgId) continue;
          attribution = { orgId, roomId: null, personId: null, privateChat: false };
        }
      }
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
    rows = next;
    const at = now();
    const month = dayIn(zone, at).slice(0, 7);
    snapshot = { month, zone, totals: totalsOf(rows, month), at };
    if (changed) await save().catch((error) => log(`org-spend: couldn't save: ${(error as Error).message}`));
    await warnAdmins().catch((error) => log(`org-spend: ${(error as Error).message}`));
  }

  /** Reads the ledger again unless a read newer than `maxAgeMs` is there. One read at a time, shared by whoever asks. */
  function refresh({ maxAgeMs = 0 }: { maxAgeMs?: number } = {}): Promise<void> {
    if (snapshot && now() - snapshot.at < maxAgeMs) return Promise.resolve();
    refreshing ??= serial(refreshNow)
      .catch((error) => log(`org-spend: ${(error as Error).message}`))
      .finally(() => (refreshing = null));
    return refreshing;
  }

  // ---- Limits ----

  const limitsOf = (s: OrgSpendFile, orgId: string): OrgLimits => s.limits[orgId] ?? { rooms: {}, people: {} };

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
  const gate = {
    allows(attribution: TurnAttribution): SpendDecision {
      if (!state || attribution.personId === null) return { ok: true };
      const limits = state.limits[attribution.orgId];
      const standing = current();
      if (!limits || !standing) return { ok: true };
      const { totals, resetsAt } = standing;
      const person = limits.people[attribution.personId];
      if (reached(person, totals.person.get(pairKey(attribution.orgId, attribution.personId))))
        return { ok: false, reason: "person-limit", resetsAt };
      const room = attribution.roomId ? limits.rooms[attribution.roomId] : undefined;
      if (attribution.roomId && reached(room, totals.room.get(pairKey(attribution.orgId, attribution.roomId))))
        return { ok: false, reason: "room-limit", resetsAt };
      if (reached(limits.org, totals.org.get(attribution.orgId))) return { ok: false, reason: "org-limit", resetsAt };
      return { ok: true };
    },
    /** `allows`, after the ledger was read again if it is older than `maxAgeMs` (default 10 s). */
    async check(attribution: TurnAttribution, maxAgeMs = 10_000): Promise<SpendDecision> {
      await load();
      await refresh({ maxAgeMs });
      return gate.allows(attribution);
    },
  };

  async function setLimit(orgId: string, input: LimitInput) {
    return serial(async () => {
      const s = await load();
      if (input.limitUsd !== null && !validLimit(input.limitUsd)) throw new RangeError("bad-limit");
      const limits = (s.limits[orgId] ??= { rooms: {}, people: {} });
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
      // A changed limit is a new line: it warns again when it gets close.
      const mark = `${input.scope}:${orgId}${input.scope === "org" ? "" : `:${input.id}`}`;
      for (const [month, keys] of Object.entries(s.warned)) {
        s.warned[month] = keys.filter((entry) => entry !== mark && entry !== `${mark}:limit`);
        if (!s.warned[month]!.length) delete s.warned[month];
      }
      await save();
      await refreshNow().catch((error) => log(`org-spend: ${(error as Error).message}`));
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
    if (sent.length !== before) await save();
    else if (!sent.length) delete s.warned[month];
    // Months long past are forgotten.
    for (const old of Object.keys(s.warned)
      .filter((name) => name < month)
      .slice(0, -2))
      delete s.warned[old];
  }

  // ---- What the screens read ----

  async function monthOf(requested: string | null): Promise<{ month: string; zone: string; currentMonth: string }> {
    const zone = await deps.zone();
    const currentMonth = dayIn(zone, now()).slice(0, 7);
    return { month: requested && MONTH.test(requested) ? requested : currentMonth, zone, currentMonth };
  }
  const displayNow = async () => (await deps.display?.().catch(() => null)) ?? null;

  /** An organization's month: for an admin or the owner of it. */
  async function view(orgId: string, requested: string | null = null): Promise<OrgUsageView> {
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
      display: await displayNow(),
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
    return { month, zone, resetsAt: nextMonthStart(zone, now()), warnAt, display: await displayNow(), orgs: out };
  }

  return {
    gate,
    refresh,
    view,
    ownView,
    setLimit,
    /** The limits of an organization as they stand (for tests and the routes' checks). */
    async limits(orgId: string): Promise<OrgLimits> {
      return structuredClone(limitsOf(await load(), orgId));
    },
    /** An organization was deleted: its limits and marks go. */
    forgetOrganization: (orgId: string) =>
      serial(async () => {
        const s = await load();
        delete s.limits[orgId];
        for (const [entry, attribution] of Object.entries(s.attributed))
          if (attribution.orgId === orgId) delete s.attributed[entry];
        await save();
      }),
  };
}

export type OrgSpend = ReturnType<typeof createOrgSpend>;
/** What the rooms, the private chats and the bots' tools ask before they run a turn a person started. */
export type SpendGate = OrgSpend["gate"];
