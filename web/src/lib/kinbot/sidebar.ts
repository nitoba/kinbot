// What the sidebar says about each bot (Guide · Sidebar): the live line under its name, the count bubble, how
// many chats it has. Everything is read from the thread shells the app already holds, with the same rules the face's
// badge and the conversation screen use (`chatLive`, `deriveActivity`): a line with no source is never drawn.
import { t } from "../i18n.ts";
import { deriveActivity } from "../avatarActivity.ts";
import type { Bot, ThreadShell } from "../types.ts";
import { botChats, type ChatThread } from "./chats.ts";
import { chatLive, requestLine, type QuietPass } from "./chatStatus.ts";
import { requestKindOf } from "./needsYou.ts";
import { isStuckSignal, type StuckMap } from "./watchdog.ts";

export type RosterTone = "working" | "waiting" | "failed" | "sleeping" | "idle";

/**
 * The one status a bot's row shows, in the one order every part of the row reads (the line, the face's pose and
 * badge, what a screen reader hears): what waits on you, a failure, work, something unread, sleep, rest.
 */
export type RosterState = "waiting" | "failed" | "working" | "plan" | "unread" | "sleeping" | "idle";
export type RosterLine = { text: string; tone: RosterTone };

/** What the bot's chats are doing, before any wording. */
export type BotRoster = {
  /** Chats of the bot: its main conversation plus the open chats. */
  chats: number;
  /** Chats holding a question or an approval, and the first one's request kind. */
  waiting: number;
  waitingKind: string | null;
  /** Chats working now; `only` is the one chat when there is exactly one. */
  working: number;
  only: { id: string; title: string; main: boolean; open: boolean } | null;
  failed: boolean;
  sleeping: boolean;
  /** Chats with something new to read, except the one on screen. */
  unread: number;
  /** The bot has no conversation yet. */
  fresh: boolean;
  /** One of its working chats is one the watchdog says may be stuck (#57): the face is puzzled and the line says so. */
  stuck?: boolean;
  /** (#423) A message waits for the AI plan. */
  plan?: boolean;
};

type Threads = Record<string, ChatThread & Parameters<typeof chatLive>[0]>;

/** The facts about a bot's chats. `openThreadId` is the chat on screen: reading it is not "unread". */
export function rosterOf(
  bot: Bot,
  threads: Threads,
  openThreadId: string | null,
  now: number,
  quiet?: QuietPass,
  stuck: StuckMap = {},
): BotRoster {
  const { main, open } = botChats(bot, threads);
  const rows = [...(main ? [main] : []), ...open];
  let waiting = 0;
  let waitingKind: string | null = null;
  let working = 0;
  let only: BotRoster["only"] = null;
  let failed = false;
  let plan = false;
  let unread = 0;
  let stuckNow = false;
  for (const row of rows) {
    const shell = threads[row.threadId];
    const live = chatLive(shell, undefined, !!shell && !!quiet?.(shell as ThreadShell));
    if (live.kind === "approval" || live.kind === "question") {
      waiting += 1;
      waitingKind ??= shell?.pendingRuntimeRequest?.kind ?? null;
    } else if (live.kind === "working") {
      working += 1;
      if (isStuckSignal(stuck[row.threadId])) stuckNow = true;
      only = { id: row.threadId, title: row.title, main: row.main, open: row.threadId === openThreadId };
    } else if (live.kind === "failed") failed = true;
    else if (live.kind === "plan") plan = true;
    if (live.unread && row.threadId !== openThreadId) unread += 1;
  }
  if (working !== 1) only = null;
  // Asleep is the face's own rule: a quiet main conversation for a long time. Something unread keeps the bot awake.
  const mainShell = bot.mainThreadId ? threads[bot.mainThreadId] : undefined;
  const sleeping =
    !!mainShell &&
    unread === 0 &&
    deriveActivity({ shell: mainShell as never, status: undefined }, now).state === "sleeping";
  return {
    chats: rows.length,
    waiting,
    waitingKind,
    working,
    only,
    failed,
    sleeping,
    unread,
    fresh: !main,
    ...(stuckNow ? { stuck: true } : {}),
    ...(plan ? { plan: true } : {}),
  };
}

/** The bot's one status, by RosterState's order. */
export function rosterState(roster: BotRoster): RosterState {
  if (roster.waiting > 0) return "waiting";
  if (roster.failed) return "failed";
  if (roster.working > 0) return "working";
  if (roster.plan) return "plan";
  if (roster.unread > 0) return "unread";
  if (roster.sleeping) return "sleeping";
  return "idle";
}

/**
 * The status the face is told (ActivityAvatar's resolved `status`), so its pose and its badge follow the same state as
 * the line, from every chat of the bot. Undefined lets the main conversation's own clock pick rest, drowsy or asleep,
 * the same rule `rosterOf` reads for "Asleep".
 */
export function rosterFace(state: RosterState): "waiting" | "failed" | "working" | "unread" | undefined {
  if (state === "plan") return "waiting";
  return state === "sleeping" || state === "idle" ? undefined : state;
}

/** What a screen reader hears after the bot's name; rest (asleep or ready) is only the line, in the description. */
export const ROSTER_SPOKEN: Record<RosterState, string> = {
  get waiting() {
    return t("sidebar.spoken.waiting");
  },
  get failed() {
    return t("sidebar.spoken.failed");
  },
  get working() {
    return t("sidebar.spoken.working");
  },
  get unread() {
    return t("sidebar.spoken.unread");
  },
  get plan() {
    return t("reserve.waitLine");
  },
  sleeping: "",
  idle: "",
};

/** The words under the bot's name, in RosterState's order. */
export function rosterLine(roster: BotRoster, phrase?: string | null): RosterLine {
  const state = rosterState(roster);
  if (state === "waiting") {
    // A question is "Waits on your answer" here (the guide's words); an approval says what it wants to do.
    const text =
      requestKindOf(roster.waitingKind) === "question" ? t("chat.line.waitsAnswer") : requestLine(roster.waitingKind);
    return { text, tone: "waiting" };
  }
  if (state === "failed") return { text: t("chat.line.failed"), tone: "failed" };
  if (state === "plan") return { text: t("reserve.waitLine"), tone: "waiting" };
  if (state === "working") {
    if (roster.stuck) return { text: t("chat.line.stuck"), tone: "waiting" };
    if (roster.only?.open) return { text: t("chat.line.workingHere"), tone: "working" };
    if (roster.only && phrase) return { text: `${phrase}…`, tone: "working" };
    if (roster.only && !roster.only.main)
      return { text: t("chat.line.workingOn", { title: roster.only.title }), tone: "working" };
    if (roster.working > 1) return { text: t("chat.line.workingIn", { count: roster.working }), tone: "working" };
    return { text: t("chat.line.working"), tone: "working" };
  }
  if (roster.fresh) return { text: t("chat.line.none"), tone: "idle" };
  if (state === "sleeping") return { text: t("chat.line.asleep"), tone: "sleeping" };
  return { text: t("chat.line.readyChats", { count: roster.chats }), tone: "idle" };
}

/**
 * Every bot's roster at once: the threads are split by project in one pass, so a shell change costs one walk over the
 * threads, not one per bot. The chat on screen (the selected bot's selected chat, else its main conversation) is the
 * only one that is never "unread".
 */
export function rostersOf(
  bots: readonly Bot[],
  threads: Threads,
  selected: { slug: string | null; threadId: string | null },
  now: number,
  quiet?: QuietPass,
  stuck: StuckMap = {},
): Record<string, BotRoster> {
  const byProject = new Map<string, Threads>();
  for (const [id, thread] of Object.entries(threads)) {
    const bucket = byProject.get(thread.projectId) ?? {};
    bucket[id] = thread;
    byProject.set(thread.projectId, bucket);
  }
  const result: Record<string, BotRoster> = {};
  for (const bot of bots) {
    const own: Threads = { ...(bot.projectId ? byProject.get(bot.projectId) : undefined) };
    const main = bot.mainThreadId ? threads[bot.mainThreadId] : undefined;
    if (main && bot.mainThreadId) own[bot.mainThreadId] = main;
    const open = bot.slug === selected.slug ? (selected.threadId ?? bot.mainThreadId ?? null) : null;
    result[bot.slug] = rosterOf(bot, own, open, now, quiet, stuck);
  }
  return result;
}

/** The bubble at the row's right: what waits on you (amber), else what is unread (neutral). Null when neither. */
export function rosterBubble(roster: BotRoster): { count: number; tone: "waiting" | "unread" } | null {
  if (roster.waiting > 0) return { count: roster.waiting, tone: "waiting" };
  if (roster.unread > 0) return { count: roster.unread, tone: "unread" };
  return null;
}
