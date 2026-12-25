// The Home page's data (delivery 7; boards "28 · Home" in docs/design). One typed model, `homeModel`, built by a pure
// function from what the app already holds: the bots, their chats (`allChatRows`), what waits on the user (`needsItems`),
// what Work shows (`WorkRow`) and the routines (`ScheduledTask`). Nothing here reads the store or calls an RPC. A thing that
// has no source in that data is not in the model: the board's "Step 3 of 5" and its bar (T3 reports no steps; only a
// subagent's own `progress` line exists), "Asleep until Sunday" and "Reading 12 articles" have none, so the page doesn't
// show them. Words go through `t`, so the model speaks the page's language.
import { fmt, getLocale, t } from "../i18n.ts";
import type { AllChatRow } from "./allChats.ts";
import type { NeedsItem, NeedsKind } from "./needsYou.ts";
import { instantIn, wall, zoneNote } from "./routines.ts";
import type { HealthDot } from "./routineHealth.ts";
import { routinePlace } from "../routineAlerts.ts";
import { markerOf } from "../../../../shared/routine-run-state.mts";
import type { Bot, ScheduledTask } from "../types.ts";
import type { RowFacts } from "./workBoard.ts";

/** What Home reads of a Work row: who, what, whether it runs, when it began or ended. */
export type WorkLike = {
  id: string;
  bot: Bot;
  title: string;
  inApp?: boolean;
  group: string;
  /** "Completed", "Failed", "Working"…: only a completed run is "finished". */
  status?: string;
  at?: string | null;
  /** A helper's question its own bot answers: not waiting on the person. */
  waitsOnBot?: boolean;
  facts?: Pick<RowFacts, "kind" | "progress" | "startedAt" | "taskId">;
};

/** A thing that needs you and is not a chat's: a sign-in, a spending limit, a size past its limit, a helper bot to approve, the bots to look at. */
export type NeedExtraKind = "signin" | "limit" | "health" | "helper" | "approvals" | "homes" | "call" | "offer";

export type HomeInput = {
  now: number;
  /** `settings.userName`: what the user told the app to call them. */
  userName?: string | null;
  /** The bots the app shows (not hidden). */
  bots: readonly Bot[];
  /** Every chat of those bots (`allChatRows`), archived ones included. */
  chats: readonly AllChatRow[];
  needs: readonly NeedsItem[];
  /**
   * What the budget has paused, or warned about and the person hasn't seen: the bot each belongs to, when it has one. It
   * counts with `needs`, so Home says the number the sidebar and the Needs you page say.
   */
  budget?: readonly { id: string; bot: Bot | null; kind: NeedExtraKind }[];
  /** What the Work page lists: a routine run or a subagent at work counts as its bot working. */
  work: readonly WorkLike[];
  tasks: readonly ScheduledTask[];
  /** Task id → its last runs as the gateway read them from T3: the outcome of a run that has no Work row. */
  routineDots?: Readonly<Record<string, readonly HealthDot[]>>;
  /** The zone routine times read in (`routineZone`): the T3 server's, so Home and the Routines page agree. */
  zone: string;
  /** The person's own zone: the routines are named in `zone` only when it reads differently. */
  viewerZone: string;
};

/** What a face on Home acts out: the same need, run or rest that picks the line beside it. */
export type Mood = "waiting" | "failed" | "working" | "idle";

export type LineTone = "warn" | "live" | "muted";

export type HomeChat = {
  threadId: string;
  bot: Bot;
  title: string;
  /** Under the title: what the chat asks for now, else its last words. */
  line: string;
  /** warn: it asks for you (amber); live: it is working (the bot's colour); muted: the rest. */
  tone: LineTone;
  mood: Mood;
  time: string;
};

/**
 * `done`, `failed` and `cancelled` are how the run ended; `started` is a run T3 sent off that nothing says the end of;
 * `missed` is a time that passed with nothing run.
 */
export type RoutineStatus =
  "done" | "failed" | "cancelled" | "missed" | "running" | "waiting" | "started" | "next" | "later";
const AHEAD: ReadonlySet<RoutineStatus> = new Set(["next", "later"]);
/** Behind the "now" mark: it ran, or its time passed. */
export const isBehind = (status: RoutineStatus) => !AHEAD.has(status);
export type HomeRoutine = {
  id: string;
  bot: Bot;
  title: string;
  status: RoutineStatus;
  /** The clock time the routine ran or runs, in the server's zone. */
  time: string;
  /** For the next routine: how long until it runs ("38 min"). */
  until: string | null;
};

export type HomeBot = {
  bot: Bot;
  mood: Mood;
  line: string;
  tone: LineTone;
  /** The bot has a T3 project, so a chat can start with it. */
  ready: boolean;
};

/** A bot at work: what it does and since when (null when nothing says). */
export type HomeWorking = {
  bot: Bot;
  /** The task or chat it works on; null for the bot's own conversation, which says nothing more. */
  task: string | null;
  /** ISO time the run began, when the app knows it. */
  since: string | null;
  /** A subagent's own status line: the only progress T3 reports. */
  progress: string | null;
  threadId: string | null;
  inApp: boolean;
};

/** A run that finished today: a routine's, or a task a bot completed. */
export type HomeFinished = { id: string; bot: Bot; title: string; at: number; time: string };

/** `id` is the row's id on the Needs you page (`extraId`). */
export type HomeNeedExtra = { id: string; kind: NeedExtraKind; bot: Bot | null };

/** The id the Needs you page knows a thing that is no chat's by. Every sign-in is one item, so it needs no key. */
export const extraId = (kind: NeedExtraKind, key = "") => (key ? `extra:${kind}:${key}` : `extra:${kind}`);

export type HomeModel = {
  /** `first-time`: no bot yet. */
  mode: "first-time" | "active";
  greeting: { text: string; summary: string };
  /** The faces beside the greeting: the bots that wait on you, then the ones working, then the rest. */
  crew: { bot: Bot; mood: Mood }[];
  /** What waits on you from a chat or a routine, newest first. */
  needs: NeedsItem[];
  /** What waits on you that is no chat's (a sign-in, a limit, a size, a helper bot), counted with `needs`. */
  extras: HomeNeedExtra[];
  working: HomeWorking[];
  finished: HomeFinished[];
  recent: HomeChat[];
  routines: { title: string; rows: HomeRoutine[]; zoneNote: string | null; allRan: boolean };
  bots: HomeBot[];
  needsCount: number;
  workingCount: number;
};

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
export const RECENT_LIMIT = 4;
export const CREW_LIMIT = 3;
export const FINISHED_LIMIT = 5;

export function greetingText(now: number, userName?: string | null) {
  const hour = new Date(now).getHours();
  const part = hour >= 5 && hour < 12 ? "morning" : hour >= 12 && hour < 18 ? "afternoon" : "evening";
  const greeting = t(`home.greeting.${part}`);
  const name = userName?.trim();
  return name ? t("home.greeting.named", { greeting, name }) : greeting;
}

/** "2 bots are working and 6 things need you." The two halves drop out when they are zero. */
export function summaryText(working: number, needs: number) {
  if (!working && !needs) return t("home.summary.quiet");
  if (working && needs) return t("home.summary.both", { working, needs });
  return working ? t("home.summary.working", { working }) : t("home.summary.needs", { needs });
}

/**
 * The clock time of an instant in a zone, the way the language writes it: "7:30 AM" in English, "7:30" in Portuguese
 * (24 hours, no leading zero, never "7h30": docs/design/GLOSSARY-pt-BR.md).
 */
export function clock(at: number, zone: string) {
  const text = fmt.date(at, "time", zone);
  return getLocale() === "pt-BR" ? text.replace(/^0(\d:)/, "$1") : text;
}

/** When a chat last moved, in the page's language: "now", "3:22 PM" today, "Yesterday", a weekday, a date. */
export function chatTime(at: string, now: number) {
  const when = Date.parse(at);
  const startOfToday = new Date(now).setHours(0, 0, 0, 0);
  if (Number.isNaN(when)) return "";
  if (now - when < 45_000) return t("time.justNow");
  if (when >= startOfToday) return clock(when, Intl.DateTimeFormat().resolvedOptions().timeZone);
  if (when >= startOfToday - DAY) return t("home.time.yesterday");
  if (when >= startOfToday - 6 * DAY) return new Intl.DateTimeFormat(getLocale(), { weekday: "short" }).format(when);
  return fmt.date(when, new Date(when).getFullYear() === new Date(now).getFullYear() ? "monthDay" : "date");
}

/** How long until a routine runs: "38 min", "2 h 10 min", "3 d". */
export function untilText(ms: number) {
  const minutes = Math.max(1, Math.round(ms / MIN));
  if (minutes < 60) return t("time.min", { n: minutes });
  if (ms < DAY) {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return m ? t("time.hMin", { h, m }) : t("time.h", { h });
  }
  return t("time.d", { n: Math.round(ms / DAY) });
}

/**
 * Midnight in `zone`, `days` calendar days after the day of `at` there. A day the clocks move has 23 or 25 hours, so
 * this counts days, not hours.
 */
function midnight(at: number, zone: string, days = 0) {
  const w = wall(at, zone);
  const day = new Date(Date.UTC(w.year, w.month, w.day + days)).toISOString().slice(0, 10);
  return instantIn(`${day}T00:00`, zone);
}

const stamp = (value: string | null | undefined) => {
  const at = value ? Date.parse(value) : NaN;
  return Number.isNaN(at) ? null : at;
};

type OwnedTask = { task: ScheduledTask; bot: Bot };

/** The routines of the bots the app shows, paused ones included: a run that happened today happened. */
function ownedTasks(tasks: readonly ScheduledTask[], bots: readonly Bot[]): OwnedTask[] {
  const byProject = new Map(bots.flatMap((bot) => (bot.projectId ? [[bot.projectId, bot] as const] : [])));
  return tasks.flatMap((task) => {
    const bot = byProject.get(task.projectId);
    return bot ? [{ task, bot }] : [];
  });
}

/** Whether a Work row is a run of this routine: T3 labelled it with the task, or it is the routine's own conversation. */
const isRunOf = (row: WorkLike, { task, bot }: OwnedTask) =>
  row.facts?.taskId === task.id || (row.id === task.threadId && routinePlace(task, bot) === "own");

/** The task's clock and its run's can differ by a moment. */
const SKEW = 60_000;

const OF_DOT: Partial<Record<HealthDot["state"], RoutineStatus>> = {
  ok: "done",
  quiet: "done",
  duplicated: "done",
  failed: "failed",
  missed: "missed",
  running: "running",
};

/**
 * The run of a routine that matters today: the one going, else the last one. How it ended comes from its Work row, else
 * from the gateway's record of it. T3's own `lastRunStatus` only says the run was sent off, so alone it never makes a run
 * done; "failed" there is a run that could not start.
 */
function todaysRun(
  owned: OwnedTask,
  work: readonly WorkLike[],
  dots: readonly HealthDot[],
  now: number,
  today: number,
): { at: number; status: RoutineStatus } | null {
  const { task } = owned;
  const mine = work.filter((row) => isRunOf(row, owned)).toSorted((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
  const last = stamp(task.lastRunAt);
  const live = mine.find((row) => row.group === "needs" || row.group === "working");
  if (live) {
    const at = stamp(live.facts?.startedAt) ?? last ?? stamp(live.at) ?? now;
    return { at, status: live.group === "needs" && !live.waitsOnBot ? "waiting" : "running" };
  }
  const ended = mine.find((row) => row.group === "done");
  const endedAt = stamp(ended?.at);
  // A row older than the last dispatch is the run before it.
  if (ended && endedAt !== null && endedAt >= today && endedAt <= now && (last === null || endedAt >= last - SKEW)) {
    const status = ended.status === "Completed" ? "done" : ended.status === "Failed" ? "failed" : "cancelled";
    return { at: last !== null && last >= today ? last : endedAt, status };
  }
  if (last === null || last < today || last > now) return null;
  const dot = dots.toSorted((a, b) => b.at.localeCompare(a.at)).find((entry) => OF_DOT[entry.state]);
  const said = dot && (stamp(dot.at) ?? 0) >= last - SKEW ? OF_DOT[dot.state] : undefined;
  if (said) return { at: last, status: said };
  // T3 writes "failed" too on a time it passed over: nothing ran then.
  const marker = markerOf(task);
  if (marker) return marker === "missed" ? { at: last, status: "missed" } : null;
  if (task.lastRunStatus === "failed" || task.lastRunStatus === "running")
    return { at: last, status: task.lastRunStatus };
  return { at: last, status: "started" };
}

/**
 * Today's routines, one row per routine: the run going now, else the run still to come today, else the one that happened
 * today. The first of the ones still to come says how long it is away.
 */
export function todaysRoutines(
  tasks: readonly ScheduledTask[],
  bots: readonly Bot[],
  now: number,
  zone: string,
  work: readonly WorkLike[] = [],
  routineDots: HomeInput["routineDots"] = {},
) {
  const today = midnight(now, zone);
  const tomorrow = midnight(now, zone, 1);
  const entries = ownedTasks(tasks, bots).flatMap((owned) => {
    const { task, bot } = owned;
    const run = todaysRun(owned, work, routineDots[task.id] ?? [], now, today);
    if (run && (run.status === "running" || run.status === "waiting")) return [{ task, bot, ...run }];
    const next = task.enabled && !task.blockedByPolicy ? stamp(task.nextRunAt) : null;
    if (next !== null && next > now && next < tomorrow) return [{ task, bot, at: next, status: "later" as const }];
    return run ? [{ task, bot, ...run }] : [];
  });
  const sorted = entries.toSorted((a, b) => a.at - b.at || a.task.id.localeCompare(b.task.id));
  const first = sorted.find((entry) => entry.status === "later");
  const rows = sorted.map<HomeRoutine>((entry) => ({
    id: entry.task.id,
    bot: entry.bot,
    title: entry.task.title,
    status: entry === first ? "next" : entry.status,
    time: clock(entry.at, zone),
    until: entry === first ? untilText(entry.at - now) : null,
  }));
  const allRan = rows.length > 0 && rows.every((row) => row.status === "done");
  return { title: allRan ? t("home.today.allRan") : t("home.today.title"), rows, allRan };
}

/**
 * What finished today, newest first: every run a bot completed, one entry per run. A chat that finished is the person's
 * own conversation and is left out, unless it is a routine's. A routine whose runs have no Work row (it answers in the
 * bot's chat) is read from the gateway's record of its runs.
 */
function finishedToday(input: HomeInput, bots: readonly Bot[], startOfToday: number): HomeFinished[] {
  const { now, zone } = input;
  const slugs = new Set(bots.map((bot) => bot.slug));
  const owned = ownedTasks(input.tasks, bots);
  const inToday = (at: number | null): at is number => at !== null && at >= startOfToday && at <= now;
  const entries = new Map<string, Omit<HomeFinished, "time">>();
  const seen = new Set<string>();
  for (const row of input.work) {
    const routine = owned.find((entry) => isRunOf(row, entry));
    if (routine) seen.add(routine.task.id);
    const at = stamp(row.at);
    if (row.group !== "done" || row.status !== "Completed" || !inToday(at) || !slugs.has(row.bot.slug)) continue;
    const kind = row.facts?.kind;
    if (!routine && (!kind || kind === "chat")) continue;
    entries.set(row.id, { id: `run:${row.id}`, bot: row.bot, title: routine?.task.title ?? row.title, at });
  }
  for (const { task, bot } of owned) {
    if (seen.has(task.id)) continue;
    for (const dot of input.routineDots?.[task.id] ?? []) {
      const at = stamp(dot.at);
      if (OF_DOT[dot.state] !== "done" || !inToday(at)) continue;
      const id = `${task.id}:${dot.id}`;
      entries.set(id, { id: `run:${id}`, bot, title: task.title, at });
    }
  }
  return [...entries.values()]
    .toSorted((a, b) => b.at - a.at || a.id.localeCompare(b.id))
    .slice(0, FINISHED_LIMIT)
    .map((entry) => ({ ...entry, time: clock(entry.at, zone) }));
}

const URGENCY: Record<NeedsKind, number> = { approval: 0, question: 1, failed: 2, stuck: 3, missed: 4 };

const botLine = (kind: NeedsKind) =>
  kind === "approval"
    ? t("home.bot.waitingApproval")
    : kind === "question"
      ? t("home.bot.waitingQuestion")
      : kind === "stuck"
        ? t("home.bot.waitingStuck")
        : kind === "missed"
          ? t("home.bot.waitingMissed")
          : t("home.bot.waitingFailed");

function chatLine(row: AllChatRow): Pick<HomeChat, "line" | "tone"> {
  if (row.state === "approval") return { line: t("home.chat.approval"), tone: "warn" };
  if (row.state === "question") return { line: row.preview || t("home.chat.question"), tone: "warn" };
  if (row.state === "failed") return { line: t("home.chat.failed"), tone: "warn" };
  if (row.state === "plan") return { line: t("reserve.waitLine"), tone: "warn" };
  if (row.state === "running") return { line: row.preview || t("home.chat.running"), tone: "live" };
  return { line: row.preview, tone: "muted" };
}

const moodOf = (state: AllChatRow["state"]): Mood =>
  state === "approval" || state === "question" || state === "plan"
    ? "waiting"
    : state === "failed"
      ? "failed"
      : state === "running"
        ? "working"
        : "idle";

/** The bots in the order the sidebar's keys count them: the main bot first, then by name. */
const orderBots = (bots: readonly Bot[]) =>
  bots.toSorted((a, b) => Number(b.primary) - Number(a.primary) || a.name.localeCompare(b.name));

export function homeModel(input: HomeInput): HomeModel {
  const { now, tasks, zone } = input;
  const bots = orderBots(input.bots);
  const slugs = new Set(bots.map((bot) => bot.slug));
  const open = input.chats.filter((row) => !row.archived && slugs.has(row.slug));
  // "Needs you" means one thing everywhere: Home counts the list the sidebar badge and the Needs you page count, a
  // hidden bot's request included.
  const { needs } = input;
  const budget = input.budget ?? [];
  const botBySlug = new Map(bots.map((bot) => [bot.slug, bot]));

  const waiting = new Map<string, NeedsKind>();
  for (const item of needs) {
    const was = waiting.get(item.bot.slug);
    if (!was || URGENCY[item.kind] < URGENCY[was]) waiting.set(item.bot.slug, item.kind);
  }
  // What each working bot is doing: a chat first (its main conversation says nothing more), else what Work shows.
  const running = new Map<string, { task: string | null; threadId: string | null }>();
  for (const row of open)
    if (row.state === "running" && !running.has(row.slug))
      running.set(row.slug, { task: row.main ? null : row.title, threadId: row.threadId });
  const workRows = input.work.filter((row) => row.group === "working" && slugs.has(row.bot.slug));
  for (const row of workRows) {
    if (!running.has(row.bot.slug)) {
      const main = row.id === row.bot.mainThreadId;
      running.set(row.bot.slug, { task: main ? null : row.title, threadId: row.id });
    }
  }
  const chatCount = (slug: string) => open.filter((row) => row.slug === slug).length;

  const cards = bots.map<HomeBot>((bot) => {
    const kind = waiting.get(bot.slug);
    const base = { bot, ready: !!bot.projectId };
    if (kind)
      return {
        ...base,
        mood: kind === "failed" || kind === "missed" ? "failed" : "waiting",
        line: botLine(kind),
        tone: "warn",
      };
    if (running.has(bot.slug)) {
      const doing = running.get(bot.slug)!.task;
      return {
        ...base,
        mood: "working",
        line: doing ? t("home.bot.workingOn", { task: doing }) : t("home.bot.working"),
        tone: "live",
      };
    }
    if (!bot.mainThreadId) return { ...base, mood: "idle", line: t("home.bot.preparing"), tone: "muted" };
    const count = chatCount(bot.slug);
    return {
      ...base,
      mood: "idle",
      line: count ? t("home.bot.readyChats", { count }) : t("home.bot.ready"),
      tone: "muted",
    };
  });
  const moodOfBot = (bot: Bot) => cards.find((card) => card.bot.slug === bot.slug)?.mood ?? "idle";

  const needsCount = needs.length + budget.length;
  const workingCount = running.size;
  const mode = bots.length ? "active" : "first-time";

  const today = todaysRoutines(tasks, bots, now, zone, input.work, input.routineDots);

  // The bots at work: the run that began last for each, with the time it began when T3 said.
  const working = [...running.entries()].flatMap<HomeWorking>(([slug, doing]) => {
    const bot = botBySlug.get(slug);
    if (!bot) return [];
    const row = workRows
      .filter((entry) => entry.bot.slug === slug && (!doing.threadId || entry.id === doing.threadId))
      .toSorted((a, b) => (b.at ?? "").localeCompare(a.at ?? ""))[0];
    const since = row?.facts?.startedAt ?? row?.at ?? null;
    return [
      {
        bot,
        task: doing.task,
        since: since && stamp(since) !== null ? since : null,
        progress: row?.facts?.progress ?? null,
        threadId: doing.threadId,
        inApp: row?.inApp ?? true,
      },
    ];
  });

  const finished = finishedToday(input, bots, midnight(now, zone));

  const recent = open
    .filter((row) => !row.empty)
    .toSorted((a, b) => b.at.localeCompare(a.at) || a.threadId.localeCompare(b.threadId))
    .slice(0, RECENT_LIMIT)
    .flatMap<HomeChat>((row) => {
      const bot = botBySlug.get(row.slug);
      return bot
        ? [
            {
              threadId: row.threadId,
              bot,
              title: row.title,
              ...chatLine(row),
              mood: moodOf(row.state),
              time: chatTime(row.at, now),
            },
          ]
        : [];
    });

  const crewBots = [
    ...cards.filter((card) => card.mood === "waiting" || card.mood === "failed"),
    ...cards.filter((card) => card.mood === "working"),
    ...cards.filter((card) => card.mood === "idle"),
  ].slice(0, CREW_LIMIT);

  return {
    mode,
    greeting: {
      text: greetingText(now, input.userName),
      summary: mode === "first-time" ? t("home.summary.firstTime") : summaryText(workingCount, needsCount),
    },
    crew: crewBots.map((card) => ({ bot: card.bot, mood: moodOfBot(card.bot) })),
    needs: [...needs],
    extras: [...budget],
    working,
    finished,
    recent,
    routines: {
      title: today.title,
      rows: today.rows,
      allRan: today.allRan,
      zoneNote: zoneNote(zone, input.viewerZone, now),
    },
    bots: cards,
    needsCount,
    workingCount,
  };
}

/** The default bot of the composer: the main bot, else the first one that can start a chat. */
export function defaultAsker(bots: readonly Bot[]) {
  const ready = orderBots(bots).filter((bot) => bot.projectId);
  return ready.find((bot) => bot.primary) ?? ready[0] ?? null;
}

const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase();

/** The bot an `@Name` at the start of `text` names, and what is left to say. Longest name first, so "@Dev Ops" beats "@Dev". */
export function parseAsk(text: string, bots: readonly Bot[]): { bot: Bot | null; message: string } {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith("@")) return { bot: null, message: text.trim() };
  const rest = fold(trimmed.slice(1));
  const names = bots
    .filter((bot) => bot.projectId)
    .flatMap((bot) => [bot.name, bot.slug].map((name) => ({ bot, key: fold(name) })))
    .filter((entry) => entry.key)
    .toSorted((a, b) => b.key.length - a.key.length);
  for (const { bot, key } of names) {
    if (!rest.startsWith(key)) continue;
    const after = rest.slice(key.length);
    if (after && !/^\s/.test(after)) continue;
    // Folding a precomposed letter ("ç") keeps its length, so the name's length cuts the original text too.
    return { bot, message: trimmed.slice(1 + key.length).trim() };
  }
  return { bot: null, message: text.trim() };
}

/** What the user is typing after a leading `@`, while it is still a name: the bots it could be. Null once they are past it. */
export function mentionMatches(text: string, bots: readonly Bot[]): Bot[] | null {
  const match = /^\s*@([^\s@]*)$/.exec(text);
  if (!match) return null;
  const query = fold(match[1]!);
  return orderBots(bots).filter(
    (bot) => bot.projectId && (fold(bot.name).startsWith(query) || fold(bot.slug).startsWith(query)),
  );
}
