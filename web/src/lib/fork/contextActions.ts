// fork: what the context meter does (#65): ask T3 to summarize the chat, or start a fresh chat that links back, and the
// strip's "Dismiss", which is remembered on this device only (a dismissed suggestion is a mood of the moment, not data).
import { create } from "zustand";
import { compactThread, selectThread, sendMessage, toast, useApp } from "../../store";
import { renameChat, makeChat } from "./chatActions";
import { parseChatRefs } from "./chatRefs";
import { linkChats } from "./chatLinks";
import { continuedMessage, digestOf, nextChatTitle } from "./continuation";
import { NEW_CHAT_TITLE } from "./chats";
import { isCompactMessage } from "./contextUsage";
import type { Bot } from "../types";

/** Asks T3 to summarize: the usual path. Says so when it can't, and the chat stays as it was. */
export async function summarizeChat(threadId: string): Promise<boolean> {
  try {
    await compactThread(threadId);
    return true;
  } catch (error) {
    toast(error instanceof Error && error.message ? error.message : "Couldn't summarize. Nothing was lost.");
    return false;
  }
}

/**
 * A new chat that opens with a short digest of the old one and a link back, with the old chat marked "Continued in …".
 * The new chat is made first: a chat that can't be made leaves the old one untouched.
 */
export async function startFreshFrom(bot: Bot, threadId: string): Promise<string | null> {
  try {
    const state = useApp.getState();
    const title = threadId === bot.mainThreadId ? "Main" : state.threads[threadId]?.title || NEW_CHAT_TITLE;
    const data = state.threadData[threadId];
    const turns = Object.values(data?.items ?? {})
      .toSorted((a, b) => a.ordinal - b.ordinal)
      .flatMap((item): { role: "user" | "bot"; text: string }[] => {
        const text = typeof item.text === "string" ? item.text : "";
        if (item.type === "assistant_message") return [{ role: "bot", text }];
        if (item.type === "user_message" && !isCompactMessage(item))
          return [{ role: "user", text: parseChatRefs(text).text }];
        return [];
      });
    const fresh = await makeChat(bot);
    await renameChat(fresh, nextChatTitle(title)).catch(() => {}); // a name that doesn't arrive leaves "New chat": the first message names it
    selectThread(bot, fresh);
    void linkChats(threadId, fresh);
    await sendMessage(bot.slug, continuedMessage({ threadId, title }, digestOf(turns)), [], fresh);
    return fresh;
  } catch (error) {
    toast(error instanceof Error && error.message ? error.message : "Couldn't start a new chat.");
    return null;
  }
}

// ---------- the strip's Dismiss ----------

const KEY = "kinbot.context-strip.dismissed";
const read = (): Record<string, number> => {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.entries(value).filter((pair): pair is [string, number] => typeof pair[1] === "number"),
        )
      : {};
  } catch {
    return {};
  }
};
const write = (value: Record<string, number>) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(value));
  } catch {
    // private window or blocked storage: the dismissal lasts until the page is closed
  }
};

/** Thread id → the percentage the chat was at when the strip was dismissed. */
export const useStripDismissed = create<{ at: Record<string, number> }>(() => ({ at: read() }));

export function dismissStrip(threadId: string, pct: number) {
  const at = { ...useStripDismissed.getState().at, [threadId]: pct };
  useStripDismissed.setState({ at });
  write(at);
}

/** A chat that dropped back under the line (it was summarized) forgets the dismissal, so the strip can come again. */
export function forgetStripDismissal(threadId: string) {
  const { at } = useStripDismissed.getState();
  if (at[threadId] === undefined) return;
  const { [threadId]: _gone, ...rest } = at;
  useStripDismissed.setState({ at: rest });
  write(rest);
}
