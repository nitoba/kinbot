// fork: what the sidebar says about each bot (Guide · Sidebar): the live line under its name, the count bubble, how
// many chats it has. Everything is read from the thread shells the app already holds, with the same rules the face's
// badge and the conversation screen use (`chatLive`, `deriveActivity`): a line with no source is never drawn.
import { deriveActivity } from "../avatarActivity.ts";
import type { Bot } from "../types.ts";
import { botChats, type ChatThread } from "./chats.ts";
import { chatLive, requestLine } from "./chatStatus.ts";
import { requestKindOf } from "./needsYou.ts";

export type RosterTone = "working" | "waiting" | "failed" | "sleeping" | "idle";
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
};

type Threads = Record<string, ChatThread & Parameters<typeof chatLive>[0]>;

/** The facts about a bot's chats. `openThreadId` is the chat on screen: reading it is not "unread". */
export function rosterOf(bot: Bot, threads: Threads, openThreadId: string | null, now: number): BotRoster {
  const { main, open } = botChats(bot, threads);
  const rows = [...(main ? [main] : []), ...open];
  let waiting = 0;
  let waitingKind: string | null = null;
  let working = 0;
  let only: BotRoster["only"] = null;
  let failed = false;
  let unread = 0;
  for (const row of rows) {
    const shell = threads[row.threadId];
    const live = chatLive(shell);
    if (live.kind === "approval" || live.kind === "question") {
      waiting += 1;
      waitingKind ??= shell?.pendingRuntimeRequest?.kind ?? null;
    } else if (live.kind === "working") {
      working += 1;
      only = { id: row.threadId, title: row.title, main: row.main, open: row.threadId === openThreadId };
    } else if (live.kind === "failed") failed = true;
    if (live.unread && row.threadId !== openThreadId) unread += 1;
  }
  if (working !== 1) only = null;
  // Asleep is the face's own rule: a quiet main conversation, with nothing new to show, for a long time.
  const mainShell = bot.mainThreadId ? threads[bot.mainThreadId] : undefined;
  const mainUnread = !!mainShell && chatLive(mainShell).unread && bot.mainThreadId !== openThreadId;
  const sleeping =
    !!mainShell &&
    !mainUnread &&
    deriveActivity({ shell: mainShell as never, status: undefined }, now).state === "sleeping";
  return { chats: rows.length, waiting, waitingKind, working, only, failed, sleeping, unread, fresh: !main };
}

/** The words under the bot's name, in the order of what matters: what waits on you, work, failure, sleep, rest. */
export function rosterLine(roster: BotRoster, phrase?: string | null): RosterLine {
  if (roster.waiting > 0) {
    // A question is "Waits on your answer" here (the guide's words); an approval says what it wants to do.
    const text =
      requestKindOf(roster.waitingKind) === "question" ? "Waits on your answer" : requestLine(roster.waitingKind);
    return { text, tone: "waiting" };
  }
  if (roster.working > 0) {
    if (roster.only?.open) return { text: "Working in this chat", tone: "working" };
    if (roster.only && phrase) return { text: `${phrase}…`, tone: "working" };
    if (roster.only && !roster.only.main) return { text: `Working on ${roster.only.title}`, tone: "working" };
    if (roster.working > 1) return { text: `Working in ${roster.working} chats`, tone: "working" };
    return { text: "Working…", tone: "working" };
  }
  if (roster.failed) return { text: "Something went wrong", tone: "failed" };
  if (roster.fresh) return { text: "No chats yet", tone: "idle" };
  if (roster.sleeping) return { text: "Asleep", tone: "sleeping" };
  return { text: `Ready · ${roster.chats} ${roster.chats === 1 ? "chat" : "chats"}`, tone: "idle" };
}

/** The bubble at the row's right: what waits on you (amber), else what is unread (neutral). Null when neither. */
export function rosterBubble(roster: BotRoster): { count: number; tone: "waiting" | "unread" } | null {
  if (roster.waiting > 0) return { count: roster.waiting, tone: "waiting" };
  if (roster.unread > 0) return { count: roster.unread, tone: "unread" };
  return null;
}
