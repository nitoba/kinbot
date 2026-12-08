// fork: the Home page's data (delivery 7; "06 · Home" in docs/design). One typed model, `homeModel`, built by a pure
// function from what the app already holds: the bots, their chats (`allChatRows`), what waits on the user (`needsItems`),
// what Work shows (`WorkRow`) and the routines (`ScheduledTask`). Nothing here reads the store or calls an RPC. A number that has no source in that
// data is not in the model: the design's "Last approval 2 h ago", a bot's "Asleep until Sun 8:00 AM" and its "Reading
// 12 papers" have none, so the page doesn't show them.
import { rowTime, type AllChatRow } from "./allChats.ts";
import type { NeedsItem, NeedsKind } from "./needsYou.ts";
import { clockText, instantIn, wall, WEEKDAYS, zoneNote } from "./routines.ts";
import type { Bot, ScheduledTask } from "../types.ts";
import type { WorkRow } from "../workOverview.ts";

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
  budget?: readonly { bot: Bot | null }[];
  /** What the Work page lists: a routine run or a subagent at work counts as its bot working. */
  work: readonly Pick<WorkRow, "bot" | "title" | "group">[];
  tasks: readonly ScheduledTask[];
  /** The zone routine times read in (`routineZone`): the T3 server's, so Home and the Routines page agree. */
  zone: string;
  /** The person's own zone: the routines are named in `zone` only when it reads differently. */
  viewerZone: string;
};

/** What a face on Home acts out: the same need, run or rest that picks the line beside it. */
export type Mood = "waiting" | "failed" | "working" | "idle";
/** Where a stat card goes. `null`: there is no page for it yet. */
export type StatTarget = "needs" | "work" | "chats" | "routines" | null;

export type HomeStat = {
  id: "needs" | "working" | "routine" | "chats";
  value: string;
  label: string;
  faces: Bot[];
  /** Amber: something is waiting on you. */
  highlight: boolean;
  target: StatTarget;
  /** The routine the card names, which its page opens on. */
  routine?: string;
};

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

export type RoutineStatus = "done" | "failed" | "next" | "later";
export type HomeRoutine = { id: string; bot: Bot; title: string; status: RoutineStatus; time: string };

export type HomeBot = {
  bot: Bot;
  mood: Mood;
  line: string;
  tone: LineTone;
  /** The bot has a T3 project, so a chat can start with it. */
  ready: boolean;
};

export type HomeModel = {
  /** `first-time`: no bot yet. `calm`: nothing waits and nothing runs. */
  mode: "first-time" | "active" | "calm";
  greeting: { text: string; summary: string };
  /** The faces beside the greeting: the bots that wait on you, then the ones working, then the rest. */
  crew: { bot: Bot; mood: Mood }[];
  stats: HomeStat[];
  /** The line that replaces the stats when mode is `calm`. */
  calm: { title: string; detail: string } | null;
  recent: HomeChat[];
  routines: { title: string; rows: HomeRoutine[]; zoneNote: string | null };
  bots: HomeBot[];
  needsCount: number;
  workingCount: number;
};

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
export const RECENT_LIMIT = 4;
export const ROUTINE_LIMIT = 6;
export const CREW_LIMIT = 4;
const FACE_LIMIT = 3;

const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

export function greetingText(now: number, userName?: string | null) {
  const hour = new Date(now).getHours();
  const part = hour >= 5 && hour < 12 ? "morning" : hour >= 12 && hour < 18 ? "afternoon" : "evening";
  const name = userName?.trim();
  return name ? `Good ${part}, ${name}` : `Good ${part}`;
}

/** "2 bots are working and 6 things need you." The two halves drop out when they are zero. */
export function summaryText(working: number, needs: number) {
  if (!working && !needs) return "All quiet. Nothing needs you and no bot is working.";
  const work = `${working} ${plural(working, "bot is", "bots are")} working`;
  const ask = `${needs} ${plural(needs, "thing needs", "things need")} you`;
  if (working && needs) return `${work} and ${ask}.`;
  return working ? `${work} and nothing needs you.` : `No bot is working and ${ask}.`;
}

/** The clock time of a routine in a zone, "7:30 AM", written the way the Routines page writes it. */
export function clock(at: number, zone: string) {
  const w = wall(at, zone);
  return clockText(`${w.hour}:${w.minute}`);
}

/** How long until a routine runs: "38 min", "2 h 10 min", "3 d". */
export function untilText(ms: number) {
  const minutes = Math.max(1, Math.round(ms / MIN));
  if (minutes < 60) return `${minutes} min`;
  if (ms < DAY) {
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return rest ? `${hours} h ${rest} min` : `${hours} h`;
  }
  return `${Math.round(ms / DAY)} d`;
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

/** "tomorrow 7:30 AM", "Sun 8:00 AM" or "7:30 AM": when a routine that isn't today runs. */
export function nextText(at: number, now: number, zone: string) {
  if (at < midnight(now, zone, 1)) return clock(at, zone);
  if (at < midnight(now, zone, 2)) return `tomorrow ${clock(at, zone)}`;
  return `${WEEKDAYS[wall(at, zone).weekday]} ${clock(at, zone)}`;
}

const stamp = (value: string | null | undefined) => {
  const at = value ? Date.parse(value) : NaN;
  return Number.isNaN(at) ? null : at;
};

type OwnedTask = { task: ScheduledTask; bot: Bot };

/** The routines of the bots the app shows that can run: enabled, not held back by a policy. */
function ownedTasks(tasks: readonly ScheduledTask[], bots: readonly Bot[]): OwnedTask[] {
  const byProject = new Map(bots.flatMap((bot) => (bot.projectId ? [[bot.projectId, bot] as const] : [])));
  return tasks.flatMap((task) => {
    const bot = byProject.get(task.projectId);
    return bot && task.enabled && !task.blockedByPolicy ? [{ task, bot }] : [];
  });
}

/** The soonest routine still to run, with the wait. */
export function nextRoutine(tasks: readonly ScheduledTask[], bots: readonly Bot[], now: number) {
  const upcoming = ownedTasks(tasks, bots).flatMap(({ task, bot }) => {
    const at = stamp(task.nextRunAt);
    return at !== null && at > now ? [{ task, bot, at }] : [];
  });
  return upcoming.toSorted((a, b) => a.at - b.at || a.task.id.localeCompare(b.task.id))[0] ?? null;
}

/**
 * Today's routines, one row per routine: the run still to come today, else the run that happened today. The first of
 * the ones still to come says how long it is away.
 */
export function todaysRoutines(tasks: readonly ScheduledTask[], bots: readonly Bot[], now: number, zone: string) {
  const today = midnight(now, zone);
  const tomorrow = midnight(now, zone, 1);
  const entries = ownedTasks(tasks, bots).flatMap(({ task, bot }) => {
    const next = stamp(task.nextRunAt);
    const last = stamp(task.lastRunAt);
    if (next !== null && next > now && next < tomorrow) return [{ task, bot, at: next, upcoming: true }];
    if (last !== null && last >= today && last <= now) return [{ task, bot, at: last, upcoming: false }];
    return [];
  });
  const sorted = entries.toSorted((a, b) => a.at - b.at || a.task.id.localeCompare(b.task.id));
  const first = sorted.find((entry) => entry.upcoming);
  const rows = sorted.map<HomeRoutine>((entry) => {
    const failed = !entry.upcoming && entry.task.lastRunStatus === "failed";
    const status: RoutineStatus = failed ? "failed" : !entry.upcoming ? "done" : entry === first ? "next" : "later";
    const soon = status === "next" && entry.at - now < HOUR;
    return {
      id: entry.task.id,
      bot: entry.bot,
      title: entry.task.title,
      status,
      time: soon ? `in ${untilText(entry.at - now)}` : clock(entry.at, zone),
    };
  });
  const ran = rows.length > 0 && rows.every((row) => row.status === "done");
  return { title: ran ? "Today's routines · all ran" : "Today's routines", rows };
}

const URGENCY: Record<NeedsKind, number> = { approval: 0, question: 1, failed: 2, stuck: 3, missed: 4 };

const botLine = (kind: NeedsKind) =>
  kind === "approval"
    ? "Wants your approval"
    : kind === "question"
      ? "Waits on your answer"
      : kind === "stuck"
        ? "May be stuck"
        : kind === "missed"
          ? "A run was missed"
          : "A run failed";

function chatLine(row: AllChatRow): Pick<HomeChat, "line" | "tone"> {
  if (row.state === "approval") return { line: "Wants your approval", tone: "warn" };
  if (row.state === "question") return { line: row.preview || "Waits on your answer", tone: "warn" };
  if (row.state === "failed") return { line: "Failed", tone: "warn" };
  if (row.state === "running") return { line: row.preview || "Working…", tone: "live" };
  return { line: row.preview, tone: "muted" };
}

const moodOf = (state: AllChatRow["state"]): Mood =>
  state === "approval" || state === "question"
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
  const running = new Map<string, string | null>();
  for (const row of open)
    if (row.state === "running" && !running.has(row.slug)) running.set(row.slug, row.main ? null : row.title);
  for (const row of input.work) {
    if (row.group === "working" && slugs.has(row.bot.slug) && !running.has(row.bot.slug))
      running.set(row.bot.slug, row.title);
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
      const doing = running.get(bot.slug);
      return { ...base, mood: "working", line: doing ? `Working · ${doing}` : "Working", tone: "live" };
    }
    if (!bot.mainThreadId) return { ...base, mood: "idle", line: "Getting ready…", tone: "muted" };
    const count = chatCount(bot.slug);
    return {
      ...base,
      mood: "idle",
      line: count ? `Ready · ${count} ${plural(count, "chat", "chats")}` : "Ready",
      tone: "muted",
    };
  });
  const moodOfBot = (bot: Bot) => cards.find((card) => card.bot.slug === bot.slug)?.mood ?? "idle";

  const needsCount = needs.length + budget.length;
  const workingCount = running.size;
  const mode = !bots.length ? "first-time" : !needsCount && !workingCount ? "calm" : "active";

  const needsBots = [
    ...new Map(
      [...needs.map((item) => item.bot), ...budget.flatMap((item) => item.bot ?? [])].map((bot) => [
        bot.slug,
        botBySlug.get(bot.slug) ?? bot,
      ]),
    ).values(),
  ];
  const workingBots = [...running.keys()].flatMap((slug) => botBySlug.get(slug) ?? []);
  const next = nextRoutine(tasks, bots, now);
  const openCount = open.length;

  const stats: HomeStat[] = [
    {
      id: "needs",
      value: String(needsCount),
      label: "need you",
      faces: needsBots.slice(0, FACE_LIMIT),
      highlight: needsCount > 0,
      target: "needs",
    },
    {
      id: "working",
      value: String(workingCount),
      label: plural(workingCount, "bot working", "bots working"),
      faces: workingBots.slice(0, FACE_LIMIT),
      highlight: false,
      target: "work",
    },
    ...(next
      ? [
          {
            id: "routine",
            value: untilText(next.at - now),
            label: `to ${next.task.title}`,
            faces: [],
            highlight: false,
            target: "routines",
            routine: next.task.id,
          } satisfies HomeStat,
        ]
      : []),
    {
      id: "chats",
      value: String(openCount),
      label: plural(openCount, "open chat", "open chats"),
      faces: [],
      highlight: false,
      target: "chats",
    },
  ];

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
              time: rowTime(row.at, now),
            },
          ]
        : [];
    });

  const today = todaysRoutines(tasks, bots, now, zone);
  const crewBots = [
    ...cards.filter((card) => card.mood === "waiting" || card.mood === "failed"),
    ...cards.filter((card) => card.mood === "working"),
    ...cards.filter((card) => card.mood === "idle"),
  ].slice(0, CREW_LIMIT);

  return {
    mode,
    greeting: {
      text: greetingText(now, input.userName),
      summary: mode === "first-time" ? "Your bots will show up here." : summaryText(workingCount, needsCount),
    },
    crew: crewBots.map((card) => ({ bot: card.bot, mood: moodOfBot(card.bot) })),
    stats,
    calm:
      mode === "calm"
        ? {
            title: "You're all caught up",
            detail: next
              ? `Next routine ${nextText(next.at, now, zone)} (${next.task.title})`
              : "Nothing is scheduled.",
          }
        : null,
    recent,
    routines: { ...today, zoneNote: zoneNote(zone, input.viewerZone, now) },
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
