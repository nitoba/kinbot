// What the logo's glass bulb says (docs/design/DESIGN.md, Marca › Logo). The state comes from what the app already
// holds: the T3 connection (the footer's "T3 connected") and whether a bot's chat is running (the sidebar's "Working").
import type { Bot } from "../types.ts";
import { isBotChat, type ChatThread } from "./chats.ts";
import { chatLive } from "./chatStatus.ts";
import { t } from "../i18n.ts";

/** ok: connected. working: connected and a bot is running. reconnecting: the T3 link is retrying. down: it is gone. */
export type MarkState = "ok" | "working" | "reconnecting" | "down";

export type Connection = "connecting" | "open" | "closed";

/**
 * The bulb for one moment. `connecting` is amber; `closed` is red once the app knows it is offline, amber before that
 * (the first failed attempts of a launch are still "trying"). A closed link wins over work: a bot can't be running in a
 * conversation the app can no longer see.
 */
export function markState(input: { connection: Connection; offline: boolean; working: boolean }): MarkState {
  if (input.connection === "open") return input.working ? "working" : "ok";
  if (input.connection === "closed" && input.offline) return "down";
  return "reconnecting";
}

/** The words a screen reader and a tooltip get, the footer's own (SidebarFooter). */
export const MARK_STATUS: Record<MarkState, string> = {
  get ok() {
    return t("sm.t3Ok");
  },
  get working() {
    return t("sm.t3Working");
  },
  get reconnecting() {
    return t("sm.t3Reconnecting");
  },
  get down() {
    return t("sm.t3Down");
  },
};

/** "Kinbot · T3 disconnected": the accessible name of a mark that stands alone. */
export const markLabel = (name: string, state: MarkState) => `${name} · ${MARK_STATUS[state]}`;

/** Is any chat of any bot running now? One pass over the shells, with the same rule as the sidebar (`chatLive`). */
export function anyBotWorking(
  bots: Readonly<Record<string, Pick<Bot, "projectId" | "mainThreadId">>>,
  threads: Readonly<Record<string, ChatThread & Parameters<typeof chatLive>[0]>>,
): boolean {
  const mains = new Set<string>();
  const byProject = new Map<string, Pick<Bot, "projectId" | "mainThreadId">>();
  for (const bot of Object.values(bots)) {
    if (bot.mainThreadId) mains.add(bot.mainThreadId);
    if (bot.projectId) byProject.set(bot.projectId, bot);
  }
  for (const thread of Object.values(threads)) {
    if (chatLive(thread).kind !== "working") continue;
    if (mains.has(thread.id)) return true;
    const bot = byProject.get(thread.projectId);
    if (bot && !thread.archivedAt && isBotChat(bot, thread)) return true;
  }
  return false;
}

/** The favicon of each state: the connected one is the plain file, the others carry their state in the name. */
export const FAVICON: Record<MarkState, string> = {
  ok: "/favicon-32.png",
  working: "/favicon-32-working.png",
  reconnecting: "/favicon-32-reconnecting.png",
  down: "/favicon-32-down.png",
};
