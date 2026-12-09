// The sign-ins that wait on you, as ONE item in Needs you (issue #72, board `20 · Phone sign-in · State sheet`, "Needs you · one item for every
// sign-in"). T3 raises a notice in every chat that finds a server it can't use ("Notion needs a sign-in"); asking each chat's reader to sign in
// again was one warning per chat. Here every notice, whatever chat it is in, is folded into one card with a row per app. Derived, never stored:
// it clears by itself when the last app is signed in.
import { t } from "../i18n.ts";
import type { Bot, TurnItem } from "../types.ts";
import { signInNotices, type McpSignInNotice } from "../mcp.ts";

export type SignInNeed = {
  server: string;
  /** The machine the app is on: another machine's "notion" is not this one's. null: this machine. */
  environmentId: string | null;
  /** That machine's name, for a need that isn't on this one. */
  machine?: string;
  /** The bots whose chats are waiting on it, by name. */
  bots: string[];
  /** How many chats are waiting. */
  chats: number;
  /** The latest notice (ISO), for the order; "" for one no chat is waiting on. */
  at: string;
};

/** "3 apps need you to sign in" / "1 app needs you to sign in". */
export const signInTitle = (count: number) => t("needs.signins.title", { count });

/** What tells one need from another: the machine and the app. */
export const needKey = (need: Pick<SignInNeed, "server" | "environmentId">) =>
  `${need.environmentId ?? "local"}\n${need.server}`;

/** The row's second line: who is waiting ("Atlas, Dev"), how many chats when it is more than one, and the machine when it isn't this one. */
export function signInDetail(need: Pick<SignInNeed, "bots" | "chats" | "machine">): string {
  const who = need.bots.length ? need.bots.join(", ") : "";
  const chats = need.chats > 1 ? t("needs.signins.waiting", { count: need.chats }) : "";
  return (
    [need.machine ? t("needs.signins.onMachine", { machine: need.machine }) : "", who, chats]
      .filter(Boolean)
      .join(" · ") || t("needs.signins.generic")
  );
}

/** Every open sign-in notice across the threads this device has loaded, with the chat they are in. */
export function noticesOf(
  threadData: Record<string, { items?: Record<string, unknown> } | undefined>,
  /** The machine a loaded chat lives on, from the key it is loaded under; null for this one. */
  environmentOf: (threadKey: string) => string | null = () => null,
): McpSignInNotice[] {
  return Object.entries(threadData).flatMap(([key, data]) => {
    const environmentId = environmentOf(key);
    return (data?.items ? signInNotices(Object.values(data.items) as TurnItem[]) : []).map((notice) => ({
      ...notice,
      environmentId,
    }));
  });
}

/**
 * The apps that need a sign-in: one per server, however many chats raised a notice.
 * - `notices`: T3's notices, newest per server and chat;
 * - `signedIn`: servers Kinbot signed in, and when. A notice older than that is answered, on this device or another;
 * - `refused`: servers Kinbot signed in once whose token can't be renewed any more;
 * - `signedOut`: servers T3's own gateway says are signed out (its notices may never have reached a chat).
 * Those three are about this machine's servers: another machine's "notion" is a need of its own, and is answered only by its own notices.
 */
export function groupSignIns({
  notices,
  botOf,
  signedIn = [],
  refused = [],
  signedOut = [],
  machineOf = () => undefined,
}: {
  notices: readonly McpSignInNotice[];
  /** The bot a chat belongs to, or undefined. */
  botOf: (threadId: string) => Pick<Bot, "name"> | undefined;
  signedIn?: readonly { server: string; at: string }[];
  refused?: readonly string[];
  signedOut?: readonly string[];
  /** A machine's name. */
  machineOf?: (environmentId: string) => string | undefined;
}): SignInNeed[] {
  const done = new Map(signedIn.map((entry) => [entry.server, Date.parse(entry.at)]));
  const found = new Map<
    string,
    { server: string; environmentId: string | null; bots: Set<string>; chats: Set<string>; at: string }
  >();
  const slot = (server: string, environmentId: string | null) => {
    const key = needKey({ server, environmentId });
    let entry = found.get(key);
    if (!entry) found.set(key, (entry = { server, environmentId, bots: new Set(), chats: new Set(), at: "" }));
    return entry;
  };
  for (const notice of notices) {
    const environmentId = notice.environmentId ?? null;
    const at = environmentId === null ? done.get(notice.server) : undefined;
    if (at !== undefined && Date.parse(notice.at) <= at) continue;
    const entry = slot(notice.server, environmentId);
    entry.chats.add(notice.threadId);
    const bot = botOf(notice.threadId)?.name;
    if (bot) entry.bots.add(bot);
    if (notice.at > entry.at) entry.at = notice.at;
  }
  // A server Kinbot signed in has its token as a header: T3's gateway, which never saw that sign-in, still calls it signed out.
  for (const server of [...refused, ...signedOut.filter((name) => !done.has(name))]) slot(server, null);
  return [...found.values()]
    .map((entry) => ({
      server: entry.server,
      environmentId: entry.environmentId,
      ...(entry.environmentId !== null && machineOf(entry.environmentId)
        ? { machine: machineOf(entry.environmentId)! }
        : {}),
      bots: [...entry.bots].toSorted((a, b) => a.localeCompare(b)),
      chats: entry.chats.size,
      at: entry.at,
    }))
    .toSorted(
      (a, b) =>
        b.chats - a.chats ||
        b.at.localeCompare(a.at) ||
        a.server.localeCompare(b.server) ||
        needKey(a).localeCompare(needKey(b)),
    );
}
