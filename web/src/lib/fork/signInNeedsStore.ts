// fork: what a sign-in needs from the app's state (issue #72): marking an app's notices answered, and the bots waiting on it. The grouping itself is
// in signInNeeds.ts, which has no state to read.
import { useApp } from "../../store";
import { markSignedIn } from "../mcp";
import { botOfThread } from "./sendAccess";
import { threadTarget } from "../t3";
import { noticesOf } from "./signInNeeds";

/** The machine a loaded chat's key says it lives on; null for this one. */
export const environmentOfKey = (key: string) => threadTarget(key).environmentId ?? null;

/** A machine's name, from the machines this device knows. */
export const machineLabel = (environmentId: string) =>
  useApp.getState().machines?.find((machine) => machine.environmentId === environmentId)?.label;

/** The app is signed in: every chat's notice about it is answered on this device, so none of them lists it again. */
export function markServerSignedIn(server: string, environmentId: string | null = null) {
  for (const notice of noticesOf(useApp.getState().threadData as never, environmentOfKey).filter(
    (entry) => entry.server === server && (entry.environmentId ?? null) === environmentId,
  ))
    markSignedIn(notice);
}

/** The bots whose chats are waiting on this app, for the chips on the sheet. */
export function botsWaitingOn(server: string, environmentId: string | null = null): { name: string; color: string }[] {
  const state = useApp.getState();
  const seen = new Map<string, { name: string; color: string }>();
  for (const notice of noticesOf(state.threadData as never, environmentOfKey).filter(
    (entry) => entry.server === server && (entry.environmentId ?? null) === environmentId,
  )) {
    const bot = botOfThread(state, notice.threadId);
    if (bot) seen.set(bot.slug, { name: bot.name, color: bot.color });
  }
  return [...seen.values()].toSorted((a, b) => a.name.localeCompare(b.name));
}
