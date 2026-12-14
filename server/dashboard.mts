// (#307) The dashboard ("Painel"): the cards bots draw in chats (#204), pinned to tabs, each kept fresh by a routine of its
// bot's that asks the same question again and replaces the card (`dashboard-mcp.mts`). One small JSON file,
// <appDir>/dashboard.json, written whole by one writer at a time (the shape of care of to-read.mts). A file that can't be read
// is never replaced by an empty one: the routes answer 500 until it is fixed or removed.
//   GET    /api/dashboard                         -> view
//   POST   /api/dashboard/cards                   { bot, threadId, itemId?, spec, ask, tabId | tabName, keep, time? }
//   PATCH  /api/dashboard/cards/<id>              { tabId?, size?, home?, time?, keep? }
//   DELETE /api/dashboard/cards/<id>              (kept a while for Undo)
//   POST   /api/dashboard/cards/<id>/restore      (the Undo)
//   POST   /api/dashboard/cards/<id>/refresh      (Refresh now: the routine runs now)
//   PUT    /api/dashboard/order                   { tabId, ids }
//   POST   /api/dashboard/tabs { name }; PATCH /api/dashboard/tabs/<id> { name }; DELETE /api/dashboard/tabs/<id>
//   PUT    /api/dashboard/tabs                    { ids }  the tabs' order
//   POST   /api/dashboard/declined                { bot, title }  a bot's suggestion the person said no to
// Every answer that changes something is the whole view, so the page never has to guess.
import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import {
  CARD_ID,
  cardTitle,
  DASHBOARD_LIMITS,
  DEFAULT_TIME,
  isSource,
  isStaleReason,
  oneLine,
  suggestionKey,
  TAB_ID,
  tabName,
  TIME,
  type CardSize,
  type DashboardCard,
  type DashboardTab,
  type DashboardView,
  type StaleReason,
} from "../shared/dashboard.mts";
import { checkUiSpec } from "../shared/ui-spec.mts";
import type { RoutineTask } from "./routine-history.mts";
import { replaceFile } from "./safe-write.mts";

/** An unpinned card, where it was, for its Undo. */
type Removed = { card: DashboardCard; at: string; index: number };
type State = {
  version: 1;
  tabs: DashboardTab[];
  cards: DashboardCard[];
  removed: Removed[];
  declined: { key: string; at: string }[];
};

/** How long an unpinned card can come back: its routine is paused meanwhile, and removed after. */
export const UNDO_MS = 60 * 60_000;
/** A refresh nobody heard back from in this long is no longer "updating". */
export const REFRESH_MS = 15 * 60_000;
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
const THREAD = /^[\w:%.-]{1,600}$/;
const TASK = /^[\w:%.-]{1,600}$/;

/** What the gateway does with T3's routines for the dashboard (`scheduledTasks.*`). */
export type DashboardRoutines = {
  /** Makes or changes the card's routine; returns its id. */
  save(card: DashboardCard, time: string): Promise<string>;
  setEnabled(taskId: string, on: boolean): Promise<void>;
  remove(taskId: string): Promise<void>;
  runNow(taskId: string): Promise<void>;
};

const fail = (status: number, message: string, code?: string) =>
  Object.assign(new Error(message), { status, ...(code ? { code } : {}) });

const stamp = (value: unknown): string | null =>
  typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null;

function parseCard(raw: unknown): DashboardCard | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const v = raw as Record<string, unknown>;
  const checked = checkUiSpec(v.spec);
  if (
    typeof v.id !== "string" ||
    !CARD_ID.test(v.id) ||
    typeof v.tabId !== "string" ||
    !TAB_ID.test(v.tabId) ||
    typeof v.bot !== "string" ||
    !SLUG.test(v.bot) ||
    typeof v.threadId !== "string" ||
    !THREAD.test(v.threadId) ||
    !checked.ok ||
    !stamp(v.pinnedAt) ||
    !stamp(v.updatedAt)
  )
    return null;
  const routine = v.routine as Record<string, unknown> | null | undefined;
  const stale = v.stale as Record<string, unknown> | null | undefined;
  return {
    id: v.id,
    tabId: v.tabId,
    bot: v.bot,
    threadId: v.threadId,
    itemId: typeof v.itemId === "string" && THREAD.test(v.itemId) ? v.itemId : null,
    title: cardTitle(checked.spec, v.title),
    spec: checked.spec,
    ask: oneLine(v.ask, DASHBOARD_LIMITS.ask),
    size: v.size === "wide" ? "wide" : "small",
    home: v.home === true,
    pinnedAt: v.pinnedAt as string,
    updatedAt: v.updatedAt as string,
    routine:
      routine && typeof routine.taskId === "string" && TASK.test(routine.taskId)
        ? {
            taskId: routine.taskId,
            time: typeof routine.time === "string" && TIME.test(routine.time) ? routine.time : DEFAULT_TIME,
          }
        : null,
    refreshing: stamp(v.refreshing),
    stale:
      stale && isStaleReason(stale.reason) && stamp(stale.at)
        ? {
            reason: stale.reason,
            at: stale.at as string,
            ...(oneLine(stale.why, DASHBOARD_LIMITS.why) ? { why: oneLine(stale.why, DASHBOARD_LIMITS.why) } : {}),
            ...(oneLine(stale.app, 40) ? { app: oneLine(stale.app, 40) } : {}),
          }
        : null,
  };
}

/** The stored state, damaged parts dropped (never repaired into something else). */
export function parseDashboard(raw: unknown): State {
  const v = (raw ?? {}) as Partial<Record<keyof State, unknown>>;
  const tabs = (Array.isArray(v.tabs) ? v.tabs : [])
    .flatMap((tab): DashboardTab[] => {
      const t = tab as Partial<DashboardTab> | null;
      const name = tabName(t?.name);
      return t && typeof t.id === "string" && TAB_ID.test(t.id) && name ? [{ id: t.id, name }] : [];
    })
    .filter((tab, index, all) => all.findIndex((other) => other.id === tab.id) === index)
    .slice(0, DASHBOARD_LIMITS.tabs);
  const known = new Set(tabs.map((tab) => tab.id));
  const cards = (Array.isArray(v.cards) ? v.cards : [])
    .flatMap((card) => parseCard(card) ?? [])
    .filter((card) => known.has(card.tabId))
    .slice(0, DASHBOARD_LIMITS.cards);
  const removed = (Array.isArray(v.removed) ? v.removed : []).flatMap((entry): Removed[] => {
    const e = entry as Partial<Removed> | null;
    const card = parseCard(e?.card);
    const at = stamp(e?.at);
    const index = typeof e?.index === "number" && Number.isInteger(e.index) && e.index >= 0 ? e.index : 0;
    return card && at ? [{ card, at, index }] : [];
  });
  const declined = (Array.isArray(v.declined) ? v.declined : []).flatMap((entry) => {
    const e = entry as { key?: unknown; at?: unknown } | null;
    const at = stamp(e?.at);
    return typeof e?.key === "string" && e.key.length <= 160 && at ? [{ key: e.key, at }] : [];
  });
  return { version: 1, tabs, cards, removed, declined: declined.slice(-200) };
}

const timeOf = (value: unknown) => (typeof value === "string" && TIME.test(value) ? value : DEFAULT_TIME);
const size = (value: unknown): CardSize | undefined => (value === "wide" || value === "small" ? value : undefined);

export type PinInput = {
  bot: string;
  threadId: string;
  itemId?: string | null;
  spec: unknown;
  title?: unknown;
  ask: unknown;
  tabId?: unknown;
  tabName?: unknown;
  keep: boolean;
  time?: unknown;
};

export function createDashboard({
  file,
  now = () => new Date().toISOString(),
  newId = (prefix: "tab" | "card") => `${prefix}_${randomBytes(6).toString("hex")}`,
  mask = (value) => value,
  routines = null,
  defaultTab = () => "General",
  onChange = () => {},
  log = () => {},
}: {
  file: string;
  now?: () => string;
  newId?: (prefix: "tab" | "card") => string;
  /** A secret a bot printed in a card comes out as a mark (`createMasker().maskValue`), on the way in and out. */
  mask?: <T>(value: T) => T;
  routines?: DashboardRoutines | null;
  /** The first tab's name, in the owner's language. */
  defaultTab?: () => string;
  onChange?: () => void;
  log?: (line: string) => void;
}) {
  let state: State | null = null;
  let chain: Promise<unknown> = Promise.resolve();
  const queued = <T,>(job: () => Promise<T>): Promise<T> => {
    const next = chain.then(job);
    chain = next.catch(() => {});
    return next;
  };

  async function read(): Promise<State> {
    if (state) return state;
    try {
      state = parseDashboard(JSON.parse(await fs.readFile(file, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        log(`dashboard: couldn't read its store (${(error as Error).message})`);
        throw fail(500, "The dashboard can't be read right now.", "dashboard-unreadable");
      }
      state = { version: 1, tabs: [], cards: [], removed: [], declined: [] };
    }
    return state;
  }

  async function save(next: State) {
    const clock = Date.parse(now());
    // An unpinned card past its Undo is gone for good, and so is its routine.
    const expired = next.removed.filter((entry) => clock - Date.parse(entry.at) >= UNDO_MS);
    next.removed = next.removed.filter((entry) => !expired.includes(entry));
    for (const entry of expired)
      if (entry.card.routine && routines)
        void routines
          .remove(entry.card.routine.taskId)
          .catch((error: Error) => log(`dashboard: routine stays: ${error.message}`));
    await fs.mkdir(path.dirname(file), { recursive: true });
    await replaceFile(file, `${JSON.stringify(next, null, 2)}\n`, 0o600);
    state = next;
    onChange();
  }

  const viewOf = (s: State): DashboardView =>
    mask({ tabs: s.tabs, cards: s.cards, declined: s.declined.map((entry) => entry.key) });

  const cardIn = (s: State, id: unknown) => {
    const card = typeof id === "string" ? s.cards.find((entry) => entry.id === id) : undefined;
    if (!card) throw fail(404, "That card isn't on the dashboard any more.", "no-card");
    return card;
  };
  const replaceCard = (s: State, card: DashboardCard): State => ({
    ...s,
    cards: s.cards.map((entry) => (entry.id === card.id ? card : entry)),
  });

  function newTab(s: State, raw: unknown): [State, DashboardTab] {
    const name = tabName(raw);
    if (!name) throw fail(400, "A tab needs a name.", "bad-tab");
    if (s.tabs.length >= DASHBOARD_LIMITS.tabs)
      throw fail(400, `At most ${DASHBOARD_LIMITS.tabs} tabs.`, "too-many-tabs");
    const same = s.tabs.find((tab) => tab.name.toLocaleLowerCase() === name.toLocaleLowerCase());
    if (same) return [s, same];
    const tab = { id: newId("tab"), name };
    return [{ ...s, tabs: [...s.tabs, tab] }, tab];
  }

  async function withRoutine(
    card: DashboardCard,
    time: string,
  ): Promise<{ card: DashboardCard; routineError?: string }> {
    if (!routines) return { card, routineError: "Routines aren't available here." };
    try {
      const taskId = await routines.save(card, time);
      return { card: { ...card, routine: { taskId, time } } };
    } catch (error) {
      log(`dashboard: no routine for ${card.id}: ${(error as Error).message}`);
      return { card, routineError: (error as Error).message };
    }
  }

  return {
    view: () => queued(async () => viewOf(await read())),
    /** The card as its bot sees it (the routine reads it before it draws it again). */
    card: (id: string) => queued(async () => mask((await read()).cards.find((card) => card.id === id) ?? null)),
    /** Is this routine one of the dashboard's? Its results are the card, not something to read on Home. */
    owns: (taskId: string) =>
      queued(async () => {
        const s = await read().catch(() => null);
        return !!s?.cards.concat(s.removed.map((entry) => entry.card)).some((card) => card.routine?.taskId === taskId);
      }),

    pin: (input: PinInput) =>
      queued(async () => {
        let s = await read();
        if (!SLUG.test(input.bot)) throw fail(400, "Which bot's card is it?", "bad-bot");
        if (!THREAD.test(input.threadId)) throw fail(400, "Which chat is the card from?", "bad-thread");
        const checked = checkUiSpec(mask(input.spec));
        if (!checked.ok) throw fail(400, `That card can't be pinned: ${checked.errors.join("; ")}`, "bad-spec");
        if (s.cards.length >= DASHBOARD_LIMITS.cards)
          throw fail(400, `The dashboard holds at most ${DASHBOARD_LIMITS.cards} cards.`, "too-many-cards");
        const itemId = typeof input.itemId === "string" && THREAD.test(input.itemId) ? input.itemId : null;
        // The same chat card pinned twice (by the person, by the bot, by a suggestion) is the card that is already there.
        const title = cardTitle(checked.spec, input.title);
        const already = s.cards.find((card) => isSource(card, input.threadId, itemId, title));
        if (already) return { view: viewOf(s), card: mask(already), already: true };
        let tab = typeof input.tabId === "string" ? s.tabs.find((entry) => entry.id === input.tabId) : undefined;
        if (!tab) [s, tab] = newTab(s, tabName(input.tabName) || s.tabs[0]?.name || defaultTab());
        const at = now();
        let card: DashboardCard = {
          id: newId("card"),
          tabId: tab.id,
          bot: input.bot,
          threadId: input.threadId,
          itemId,
          title,
          spec: checked.spec,
          ask: oneLine(mask(input.ask), DASHBOARD_LIMITS.ask),
          size: "small",
          home: false,
          pinnedAt: at,
          updatedAt: at,
          routine: null,
          refreshing: null,
          stale: null,
        };
        let routineError: string | undefined;
        if (input.keep) ({ card, routineError } = await withRoutine(card, timeOf(input.time)));
        await save({ ...s, cards: [...s.cards, card] });
        return { view: viewOf(state!), card: mask(card), already: false, ...(routineError ? { routineError } : {}) };
      }),

    change: (id: string, patch: { tabId?: unknown; size?: unknown; home?: unknown; time?: unknown; keep?: unknown }) =>
      queued(async () => {
        const s = await read();
        let card = cardIn(s, id);
        if (patch.tabId !== undefined) {
          if (!s.tabs.some((tab) => tab.id === patch.tabId)) throw fail(400, "No such tab.", "bad-tab");
          if (patch.tabId !== card.tabId) card = { ...card, tabId: patch.tabId as string };
        }
        const nextSize = size(patch.size);
        if (nextSize) card = { ...card, size: nextSize };
        if (typeof patch.home === "boolean") {
          if (patch.home && !card.home && s.cards.filter((entry) => entry.home).length >= DASHBOARD_LIMITS.home)
            throw fail(400, `Home shows at most ${DASHBOARD_LIMITS.home} cards.`, "home-full");
          card = { ...card, home: patch.home };
        }
        if (patch.keep === false && card.routine) {
          await routines
            ?.remove(card.routine.taskId)
            .catch((error: Error) => log(`dashboard: routine stays: ${error.message}`));
          card = { ...card, routine: null, refreshing: null, stale: null };
        } else if (patch.keep === true || (patch.time !== undefined && card.routine)) {
          if (patch.time !== undefined && !(typeof patch.time === "string" && TIME.test(patch.time)))
            throw fail(400, "A time is HH:MM.", "bad-time");
          const wanted = timeOf(patch.time ?? card.routine?.time);
          if (!card.routine || card.routine.time !== wanted) {
            const result = await withRoutine(card, wanted);
            if (result.routineError) throw fail(502, result.routineError, "no-routine");
            card = result.card;
          }
        }
        // Moved to another tab: it goes last there.
        const cards = s.cards.filter((entry) => entry.id !== id);
        const moved = card.tabId !== cardIn(s, id).tabId;
        const index = s.cards.findIndex((entry) => entry.id === id);
        if (moved) cards.push(card);
        else cards.splice(index, 0, card);
        await save({ ...s, cards });
        return { view: viewOf(state!) };
      }),

    unpin: (id: string) =>
      queued(async () => {
        const s = await read();
        const card = cardIn(s, id);
        if (card.routine && routines)
          await routines
            .setEnabled(card.routine.taskId, false)
            .catch((error: Error) => log(`dashboard: routine stays on: ${error.message}`));
        const index = s.cards.indexOf(card);
        await save({
          ...s,
          cards: s.cards.filter((entry) => entry !== card),
          removed: [
            ...s.removed.filter((entry) => entry.card.id !== id),
            { card: { ...card, refreshing: null }, at: now(), index },
          ],
        });
        return { view: viewOf(state!) };
      }),

    restore: (id: string) =>
      queued(async () => {
        const s = await read();
        const entry = s.removed.find((removed) => removed.card.id === id);
        if (!entry || Date.parse(now()) - Date.parse(entry.at) >= UNDO_MS)
          throw fail(410, "It's too late to undo that.", "undo-gone");
        let tabs = s.tabs;
        let card = entry.card;
        if (!tabs.some((tab) => tab.id === card.tabId)) {
          const [withTab, tab] = newTab(s, tabs[0]?.name || defaultTab());
          tabs = withTab.tabs;
          card = { ...card, tabId: tab.id };
        }
        if (card.routine && routines)
          await routines
            .setEnabled(card.routine.taskId, true)
            .catch((error: Error) => log(`dashboard: routine stays off: ${error.message}`));
        const cards = [...s.cards];
        cards.splice(Math.min(entry.index, cards.length), 0, card);
        await save({ ...s, tabs, cards, removed: s.removed.filter((removed) => removed !== entry) });
        return { view: viewOf(state!) };
      }),

    refresh: (id: string) =>
      queued(async () => {
        const s = await read();
        const card = cardIn(s, id);
        if (!card.routine || !routines)
          throw fail(409, "This card isn't kept up to date: turn it on first.", "no-routine");
        await routines.runNow(card.routine.taskId);
        await save(replaceCard(s, { ...card, refreshing: now() }));
        return { view: viewOf(state!) };
      }),

    order: (tabId: unknown, ids: unknown) =>
      queued(async () => {
        const s = await read();
        if (!s.tabs.some((tab) => tab.id === tabId)) throw fail(400, "No such tab.", "bad-tab");
        const inTab = s.cards.filter((card) => card.tabId === tabId);
        const wanted = Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
        // Cards the page didn't know about keep their place at the end.
        const sorted = [
          ...wanted.flatMap((id) => inTab.find((card) => card.id === id) ?? []),
          ...inTab.filter((card) => !wanted.includes(card.id)),
        ];
        let at = 0;
        const cards = s.cards.map((card) => (card.tabId === tabId ? sorted[at++]! : card));
        await save({ ...s, cards });
        return { view: viewOf(state!) };
      }),

    addTab: (name: unknown) =>
      queued(async () => {
        const [next, tab] = newTab(await read(), name);
        await save(next);
        return { view: viewOf(state!), tab };
      }),

    renameTab: (id: string, raw: unknown) =>
      queued(async () => {
        const s = await read();
        const name = tabName(raw);
        if (!name) throw fail(400, "A tab needs a name.", "bad-tab");
        if (!s.tabs.some((tab) => tab.id === id)) throw fail(404, "No such tab.", "bad-tab");
        await save({ ...s, tabs: s.tabs.map((tab) => (tab.id === id ? { ...tab, name } : tab)) });
        return { view: viewOf(state!) };
      }),

    /** A tab with cards can't go: they would have nowhere to be. */
    removeTab: (id: string) =>
      queued(async () => {
        const s = await read();
        if (s.cards.some((card) => card.tabId === id))
          throw fail(409, "Move or unpin its cards first.", "tab-not-empty");
        await save({ ...s, tabs: s.tabs.filter((tab) => tab.id !== id) });
        return { view: viewOf(state!) };
      }),

    orderTabs: (ids: unknown) =>
      queued(async () => {
        const s = await read();
        const wanted = Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
        const tabs = [
          ...wanted.flatMap((id) => s.tabs.find((tab) => tab.id === id) ?? []),
          ...s.tabs.filter((tab) => !wanted.includes(tab.id)),
        ];
        await save({ ...s, tabs });
        return { view: viewOf(state!) };
      }),

    decline: (bot: unknown, title: unknown) =>
      queued(async () => {
        const s = await read();
        const key = typeof bot === "string" && SLUG.test(bot) ? `${bot}:${suggestionKey(oneLine(title, 200))}` : "";
        if (!key.split(":")[1]) throw fail(400, "Which suggestion?", "bad-suggestion");
        if (!s.declined.some((entry) => entry.key === key))
          await save({ ...s, declined: [...s.declined, { key, at: now() }].slice(-200) });
        return { view: viewOf(state!) };
      }),
    declined: (bot: string, title: string) =>
      queued(async () => (await read()).declined.some((entry) => entry.key === `${bot}:${suggestionKey(title)}`)),

    /** What the bot's routine run brought: the card again, "nothing changed", or why it couldn't. Only its own bot's card. */
    botUpdate: (
      id: string,
      bot: string,
      result: { spec?: unknown; unchanged?: boolean; failed?: { reason: StaleReason; why?: unknown; app?: unknown } },
    ) =>
      queued(async () => {
        const s = await read();
        const card = s.cards.find((entry) => entry.id === id);
        if (!card || card.bot !== bot) throw fail(404, "No card of yours with that id is on the dashboard.", "no-card");
        const at = now();
        let next: DashboardCard;
        if (result.failed) {
          const why = oneLine(mask(result.failed.why), DASHBOARD_LIMITS.why);
          const app = oneLine(result.failed.app, 40);
          next = {
            ...card,
            refreshing: null,
            stale: { reason: result.failed.reason, at, ...(why ? { why } : {}), ...(app ? { app } : {}) },
          };
        } else if (result.unchanged) {
          next = { ...card, updatedAt: at, refreshing: null, stale: null };
        } else {
          const checked = checkUiSpec(mask(result.spec));
          if (!checked.ok)
            throw fail(
              400,
              `The card wasn't changed. Fix these and call again:\n${checked.errors.map((line) => `- ${line}`).join("\n")}`,
            );
          next = {
            ...card,
            spec: checked.spec,
            title: cardTitle(checked.spec, card.title),
            updatedAt: at,
            refreshing: null,
            stale: null,
          };
        }
        await save(replaceCard(s, next));
        return mask(next);
      }),

    /** T3's routines as last seen: a run on its way is "updating", a failed one says so, a routine deleted elsewhere is no routine. */
    noticeTasks: (tasks: RoutineTask[]) =>
      queued(async () => {
        const s = await read().catch(() => null);
        if (!s || !s.cards.some((card) => card.routine)) return;
        const clock = Date.parse(now());
        let changed = false;
        const cards = s.cards.map((card) => {
          if (!card.routine) return card;
          const task = tasks.find((entry) => entry.id === card.routine!.taskId);
          let next = card;
          if (!task) {
            // Only a snapshot that has routines can say this one is gone (an empty one may be T3 still starting).
            if (tasks.length) next = { ...card, routine: null, refreshing: null, stale: null };
          } else if (task.lastRunStatus === "running") {
            if (!card.refreshing) next = { ...card, refreshing: now() };
          } else {
            const ranAt = Date.parse(task.lastRunAt ?? "");
            if (
              task.lastRunStatus === "failed" &&
              ranAt > Date.parse(card.updatedAt) &&
              card.stale?.reason !== "failed"
            )
              next = {
                ...card,
                refreshing: null,
                stale: {
                  reason: "failed",
                  at: task.lastRunAt!,
                  ...(task.lastRunError ? { why: oneLine(mask(task.lastRunError), DASHBOARD_LIMITS.why) } : {}),
                },
              };
            else if (
              card.refreshing &&
              (clock - Date.parse(card.refreshing) > REFRESH_MS || ranAt >= Date.parse(card.refreshing))
            )
              next = { ...card, refreshing: null };
          }
          if (next !== card) changed = true;
          return next;
        });
        if (changed) await save({ ...s, cards });
      }),

    /** A run was missed (the computer was off or asleep at its time): the card says why it is old. */
    noticeMissed: (taskId: string, at: string) =>
      queued(async () => {
        const s = await read().catch(() => null);
        const card = s?.cards.find((entry) => entry.routine?.taskId === taskId);
        if (!s || !card || Date.parse(at) < Date.parse(card.updatedAt)) return;
        await save(replaceCard(s, { ...card, refreshing: null, stale: { reason: "off", at } }));
      }),
  };
}

export type Dashboard = ReturnType<typeof createDashboard>;

/** The prompt of the routine that keeps a card fresh. The card's spec isn't in it: the bot reads the current one. */
export function refreshPrompt(card: Pick<DashboardCard, "id" | "title" | "ask">): string {
  return `Refresh your dashboard card "${card.title}" (card id ${card.id}).

The person asked: "${card.ask || card.title}"

1. Read the card as it is now with dashboard_card_read (cardId "${card.id}").
2. Find the current answer the same way as the first time (the same apps, sites and files).
3. Draw the same card again with the new numbers: call dashboard_card_update with cardId "${card.id}" and spec, keeping its pieces, layout and title. Change only what changed.
4. If nothing changed, call dashboard_card_update with unchanged: true. If you couldn't (an app is disconnected, a site is down), call it with failed: "app" (and app: its name) or failed: "other", and why: one short line in the person's language.

Don't ask anything and don't write more than one short line here: nobody reads this conversation. If there is a cheap way to tell whether anything is new (a file's date, an inbox count), give this routine (routineId in dashboard_card_read) a check with routine_check_set so a run with nothing new costs nothing.`;
}

const ROUTE = "/api/dashboard";
const CARD = /^\/api\/dashboard\/cards\/(card_[a-z0-9]{8,16})(\/restore|\/refresh)?$/;
const TAB = /^\/api\/dashboard\/tabs\/(tab_[a-z0-9]{8,16})$/;

export function createDashboardRoutes({
  dashboard,
  botExists,
  send,
  readBody,
  requireJson,
  checkOrigin,
}: {
  dashboard: Dashboard;
  botExists: (slug: string) => Promise<boolean>;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
}) {
  const noStore = { "cache-control": "no-store" };
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      const p = url.pathname;
      if (p !== ROUTE && !p.startsWith(`${ROUTE}/`)) return false;
      try {
        if (p === ROUTE && req.method === "GET") return (send(res, 200, await dashboard.view(), noStore), true);
        if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
        const body = async () => {
          if (req.method === "DELETE") return {};
          requireJson(req);
          return ((await readBody(req, 64 << 10)) ?? {}) as Record<string, any>;
        };
        const answer = (value: unknown) => (send(res, 200, value, noStore), true);
        if (p === `${ROUTE}/cards` && req.method === "POST") {
          const b = await body();
          if (typeof b.bot !== "string" || !(await botExists(b.bot)))
            return (send(res, 400, { error: "Which bot's card is it?", code: "bad-bot" }, noStore), true);
          return answer(
            await dashboard.pin({
              bot: b.bot,
              threadId: String(b.threadId ?? ""),
              itemId: typeof b.itemId === "string" ? b.itemId : null,
              spec: b.spec,
              ask: b.ask,
              tabId: b.tabId,
              tabName: b.tabName,
              keep: b.keep === true,
              time: b.time,
            }),
          );
        }
        const card = CARD.exec(p);
        if (card) {
          const [, id, action] = card;
          if (action === "/restore" && req.method === "POST") return answer(await dashboard.restore(id!));
          if (action === "/refresh" && req.method === "POST") return answer(await dashboard.refresh(id!));
          if (!action && req.method === "PATCH") return answer(await dashboard.change(id!, await body()));
          if (!action && req.method === "DELETE") return answer(await dashboard.unpin(id!));
        }
        if (p === `${ROUTE}/order` && req.method === "PUT") {
          const b = await body();
          return answer(await dashboard.order(b.tabId, b.ids));
        }
        if (p === `${ROUTE}/tabs` && req.method === "POST") return answer(await dashboard.addTab((await body()).name));
        if (p === `${ROUTE}/tabs` && req.method === "PUT") return answer(await dashboard.orderTabs((await body()).ids));
        const tab = TAB.exec(p);
        if (tab && req.method === "PATCH") return answer(await dashboard.renameTab(tab[1]!, (await body()).name));
        if (tab && req.method === "DELETE") return answer(await dashboard.removeTab(tab[1]!));
        if (p === `${ROUTE}/declined` && req.method === "POST") {
          const b = await body();
          return answer(await dashboard.decline(b.bot, b.title));
        }
        return (send(res, 404, { error: "not found" }, noStore), true);
      } catch (error) {
        const e = error as { status?: number; message?: string; code?: string };
        const status = typeof e.status === "number" && e.status >= 400 && e.status < 600 ? e.status : 500;
        return (
          send(res, status, { error: e.message ?? "dashboard error", ...(e.code ? { code: e.code } : {}) }, noStore),
          true
        );
      }
    },
  };
}
