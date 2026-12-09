// fork: what a sign-in needs from the app's state (issue #72): marking an app's notices answered, and the bots waiting on it. The grouping itself is
// in signInNeeds.ts, which has no state to read.
import { useApp } from "../../store";
import { markSignedIn } from "../mcp";
import { botOfThread } from "./sendAccess";
import { noticesOf } from "./signInNeeds";

/** The app is signed in: every chat's notice about it is answered on this device, so none of them lists it again. */
export function markServerSignedIn(server: string) {
  for (const notice of noticesOf(useApp.getState().threadData as never).filter((entry) => entry.server === server))
    markSignedIn(notice);
}

/** The bots whose chats are waiting on this app, for the chips on the sheet. */
export function botsWaitingOn(server: string): { name: string; color: string }[] {
  const state = useApp.getState();
  const seen = new Map<string, { name: string; color: string }>();
  for (const notice of noticesOf(state.threadData as never).filter((entry) => entry.server === server)) {
    const bot = botOfThread(state, notice.threadId);
    if (bot) seen.set(bot.slug, { name: bot.name, color: bot.color });
  }
  return [...seen.values()].toSorted((a, b) => a.name.localeCompare(b.name));
}
