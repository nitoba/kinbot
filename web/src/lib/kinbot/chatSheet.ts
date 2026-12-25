// What the phone's chat sheet shows beyond the desktop column's list (frames c4wEW, OBl5e, AdBRU of "02 · Switch
// chat"): the row's icon, the clock time on its right, the "Needs you" group and the counts on the group headers.
// Pure on purpose, so a test states each rule without a screen. The column keeps its own rows and groups.
import { fold } from "./chatSearch.ts";
import type { ChatGroup, ChatRow } from "./chats.ts";
import type { ChatLive } from "./chatStatus.ts";
import { t } from "../i18n.ts";

export type ChatIconKey =
  | "server"
  | "monitor"
  | "cloud"
  | "hammer"
  | "gift"
  | "key"
  | "git"
  | "package"
  | "file"
  | "cake"
  | "home"
  | "pin"
  | "archive"
  | "chat";

// The first rule that matches the title wins, so the narrow ones come first ("Fix flaky CI" is a pipeline, not a repair).
// The words are matched without accents, in English and in Portuguese: the boards' chats are English, a person's are not.
const RULES: readonly [ChatIconKey, RegExp][] = [
  ["cake", /\b(birthday|anniversary|party|aniversario|festa)/],
  ["gift", /\b(gifts?|presentes?|presente)\b/],
  ["git", /\b(ci|pipeline|branch|merge|rebase|commits?|pull request|pr|git|flaky)\b/],
  ["key", /\b(login|log in|sign in|auth\w*|password|senha|session|token|api key|secret)/],
  ["package", /\b(pnpm|npm|yarn|bun|packages?|lockfile|dependenc\w*|pacotes?)\b/],
  ["cloud", /\b(vps|cloud|hosting|hetzner|aws|azure|gcp|nuvem|providers?)\b/],
  ["server", /\b(servers?|servidor|prod|production|producao|deploy\w*|nginx|docker|database|postgres|backup)/],
  ["monitor", /\b(monitors?|monitores|screens?|displays?|tela|desk|laptop|notebook)\b/],
  ["file", /\b(readme|docs?|documentation|draft|rewrite|write|writing|essay|notes?|article|rascunho|texto)\b/],
  ["hammer", /\b(renovation|reforma|budget|orcamento|build|repair|kitchen|cozinha|fix|diy|obra)\b/],
];

/**
 * The icon a chat's row wears. Main is the pinned chat, unless it is all the bot has (then it is home); an archived
 * chat wears the archive; any other chat wears the topic its title is about, or the plain chat bubble.
 */
export function chatIconKey(chat: Pick<ChatRow, "title" | "main" | "archived">, soleMain = false): ChatIconKey {
  if (chat.main) return soleMain ? "home" : "pin";
  if (chat.archived) return "archive";
  const title = fold(chat.title).text;
  for (const [key, rule] of RULES) if (rule.test(title)) return key;
  return "chat";
}

const DAY = 86_400_000;

/**
 * The time at a row's right edge, the way the boards write it: "now", the clock time for today ("2:20 PM"), the
 * weekday inside the last six days ("Thu") and the date after that ("Nov 12").
 */
export function sheetTime(at: string, now = Date.now(), locale?: string): string {
  const time = Date.parse(at);
  if (!Number.isFinite(time)) return "";
  if (now - time < 60_000) return "now"; // a clock a little behind the server's is still "now"
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const today = start.getTime();
  const format = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, options).format(time);
  if (time >= today) return format({ hour: "numeric", minute: "2-digit" });
  if (time >= today - 6 * DAY) return format({ weekday: "short" });
  return format({ month: "short", day: "numeric" });
}

/** Two chats waiting on you are worth their own group at the top; one already shows in its row. */
export const NEEDS_GROUP_MIN = 2;
/** From this many open chats the group headers carry their counts ("Today 4"). */
export const COUNTS_MIN = 16;

export type SheetGroup = {
  id: ChatGroup["id"] | "needs";
  label: string;
  chats: ChatRow[];
  /** The number beside the header; null while the list is short. */
  count: number | null;
};

const waitsOnYou = (live: ChatLive | undefined) =>
  live?.kind === "approval" || live?.kind === "question" || live?.kind === "offer";

/**
 * The sheet's groups: the column's groups, with the chats that wait on you moved into a first "Needs you" group once
 * there are `NEEDS_GROUP_MIN` of them, and counts on the headers when that group exists or the list is long.
 */
export function sheetGroups(groups: readonly ChatGroup[], lives: Readonly<Record<string, ChatLive | undefined>>) {
  const waiting = groups.flatMap((group) => group.chats).filter((chat) => waitsOnYou(lives[chat.threadId]));
  const needs = waiting.length >= NEEDS_GROUP_MIN ? new Set(waiting.map((chat) => chat.threadId)) : null;
  const kept = groups
    .map((group) => ({
      ...group,
      chats: needs ? group.chats.filter((chat) => !needs.has(chat.threadId)) : group.chats,
    }))
    .filter((group) => group.chats.length > 0);
  const all: Omit<SheetGroup, "count">[] = needs
    ? [{ id: "needs", label: t("words.needsYou"), chats: waiting.filter((chat) => needs.has(chat.threadId)) }, ...kept]
    : kept;
  const total = all.reduce((sum, group) => sum + group.chats.length, 0);
  const counted = !!needs || total >= COUNTS_MIN;
  return all.map((group): SheetGroup => ({ ...group, count: counted ? group.chats.length : null }));
}

/** The bot has only its main conversation: the sheet leaves out the "Pinned" header and shows the invitation. */
export const hasOnlyMain = (groups: readonly { chats: readonly ChatRow[] }[]) =>
  groups.length === 1 && groups[0]!.chats.length === 1 && groups[0]!.chats[0]!.main;
