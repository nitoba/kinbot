// A sidebar that grows with use (issue #294). A new install shows Home, Needs you, All chats and the bots; Routines,
// Work, the Bot map and Rooms join when they have something to show, each with a "New" mark until its page is opened.
// "Show everything in the sidebar" (Settings › Appearance) skips all of it. The record lives on this device, like the
// sidebar's width and its collapsed state; nothing here is read by the server, and nothing is ever taken away again.
import { useEffect, useState } from "react";
import { create } from "zustand";
import { useRoutineCount } from "../../components/kinbot/useSidebarCounts";
import { useWorkRows } from "../../components/useWorkOverview";
import { useApp } from "../../store";
import { useDashboard } from "./dashboard";

export const GROWING = ["routines", "work", "map", "dashboard", "rooms"] as const;
export type Growing = (typeof GROWING)[number];

/** What each item needs before it means something: the first routine, the first piece of work, a second bot, a room. */
/** (#307) The dashboard: the first card pinned. */
export type GrowthFacts = { routines: number; work: number; bots: number; rooms: number; cards: number };

export const hasContent = (item: Growing, facts: GrowthFacts): boolean =>
  item === "routines"
    ? facts.routines > 0
    : item === "work"
      ? facts.work > 0
      : item === "map"
        ? facts.bots > 1
        : item === "dashboard"
          ? facts.cards > 0
          : facts.rooms > 0;

/** `shown`: appeared once, stays. `seen`: its page was opened, so its "New" is gone. `baseline`: the first look at an
 * install that already had things; those are shown with no mark, because nothing about them is new. */
export type GrowthRecord = { baseline: boolean; shown: Growing[]; seen: Growing[] };
export const EMPTY_RECORD: GrowthRecord = { baseline: false, shown: [], seen: [] };

/** The record after one look at the facts. `settled` is false while the lists are still arriving: a half-loaded app
 * must not turn the things it has not heard about yet into "New". */
export function growStep(record: GrowthRecord, facts: GrowthFacts, settled: boolean): GrowthRecord {
  if (!settled) return record;
  const present = GROWING.filter((item) => hasContent(item, facts));
  const fresh = present.filter((item) => !record.shown.includes(item));
  if (record.baseline && !fresh.length) return record;
  const shown = [...record.shown, ...fresh];
  return { baseline: true, shown, seen: record.baseline ? record.seen : [...record.seen, ...fresh] };
}

/** Opening an item's page takes its mark away, for good. */
export function markSeen(record: GrowthRecord, item: Growing): GrowthRecord {
  return record.seen.includes(item) ? record : { ...record, seen: [...record.seen, item] };
}

const RECORD_KEY = "kinbot.sidebar.grown";
const ALL_KEY = "kinbot.sidebar.all";

const keep = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // A device that will not remember still shows the sidebar; the mark may come back next time.
  }
};

export function readRecord(raw: string | null): GrowthRecord {
  try {
    const value = raw ? (JSON.parse(raw) as Partial<GrowthRecord>) : null;
    const items = (list: unknown) =>
      Array.isArray(list) ? GROWING.filter((item) => (list as unknown[]).includes(item)) : [];
    return value && typeof value === "object"
      ? { baseline: value.baseline === true, shown: items(value.shown), seen: items(value.seen) }
      : EMPTY_RECORD;
  } catch {
    return EMPTY_RECORD;
  }
}

const read = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

type State = {
  record: GrowthRecord;
  /** Items that have content right now, a frame before the record has kept them: nothing waits for the effect. */
  live: Growing[];
  showAll: boolean;
};

export const useSidebarGrowth = create<State>(() => ({
  record: readRecord(read(RECORD_KEY)),
  live: [],
  showAll: read(ALL_KEY) === "1",
}));

export function setRecord(record: GrowthRecord) {
  if (record === useSidebarGrowth.getState().record) return;
  useSidebarGrowth.setState({ record });
  keep(RECORD_KEY, JSON.stringify(record));
}

export function setShowAll(showAll: boolean) {
  useSidebarGrowth.setState({ showAll });
  keep(ALL_KEY, showAll ? "1" : "0");
}

/** Does this row belong in the sidebar now? The open page never leaves it, whatever the facts say. */
export const growthShows = (state: State, item: Growing, current: boolean) =>
  state.showAll || current || state.live.includes(item) || state.record.shown.includes(item);

/** The "New" mark: the item came after the first look and its page has not been opened since. */
export const growthFresh = (state: State, item: Growing) =>
  !state.showAll && state.record.shown.includes(item) && !state.record.seen.includes(item);

/** One reader per row: whether it shows, and whether it wears the mark. */
export function useGrowth(item: Growing, current: boolean) {
  const show = useSidebarGrowth((state) => growthShows(state, item, current));
  const fresh = useSidebarGrowth((state) => growthFresh(state, item));
  return { show, fresh };
}

const SETTLE_MS = 2500;

/** Mounted once, by the sidebar: watches what the app holds and keeps the record. */
export function useGrowthDriver(page: string | null) {
  const routines = useRoutineCount();
  const work = useWorkRows().length;
  const bots = useApp((state) => Object.values(state.bots).filter((bot) => !bot.hidden).length);
  const rooms = useApp((state) => Object.keys(state.rooms).length);
  const cards = useDashboard((state) => state.cards.length);
  const online = useApp((state) => state.auth === "ready" && state.connection === "open");
  const settled = useSettled(online);
  const live = GROWING.filter((item) => hasContent(item, { routines, work, bots, rooms, cards }));
  const liveKey = live.join();
  const open: Growing | null =
    page === "routines"
      ? "routines"
      : page === "work"
        ? "work"
        : page === "map"
          ? "map"
          : page === "dashboard"
            ? "dashboard"
            : page === "room"
              ? "rooms"
              : null;
  useEffect(() => {
    useSidebarGrowth.setState({ live: liveKey ? (liveKey.split(",") as Growing[]) : [] });
    const next = growStep(useSidebarGrowth.getState().record, { routines, work, bots, rooms, cards }, settled);
    // The page is open: whatever just joined is being looked at, so it has no mark to wait for.
    setRecord(open ? markSeen(next, open) : next);
  }, [liveKey, routines, work, bots, rooms, cards, settled, open]);
}

/** True a moment after the app is connected: by then the bots, routines and rooms it already has have arrived. */
function useSettled(online: boolean) {
  const kept = useSidebarGrowth((state) => state.record.baseline);
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    if (!online || waited) return;
    const timer = window.setTimeout(() => setWaited(true), SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [online, waited]);
  return waited || kept;
}
