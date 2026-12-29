// What this browser keeps in localStorage and sessionStorage that is one person's: what they were writing, what they shared,
// what they saw and answered, which organization and room they had open. Signing out, or another account signing in here,
// takes it all (with the copy in IndexedDB and the worker's caches, store/authSlice.ts `forgetDeviceCopy`), so the next
// person at this browser finds none of it. How the app looks (theme, text size, language, widths) is the device's, and stays.

import { dropDrafts } from "./draftSaver.ts";

/** Keys that are someone's, whole or as a prefix (ending in "."). */
export const PERSONAL_KEYS = [
  "kinbot.room.draft.", // a room's half-written message (lib/roomDrafts.ts)
  "bot.draft.", // a chat's half-written message and its state (lib/chatDrafts.ts)
  "bot.question.aside.", // a message put aside for a bot's question (lib/kinbot/composerField.ts)
  "bot.workMessage.", // a message on its way, to send once (lib/runtimeApi.ts)
  "kinbot.uiAnswers", // answers given in a bot's cards (lib/kinbot/uiAnswers.ts)
  "kinbot.uiAttempts",
  "kinbot.share.queue.v1", // shares waiting to be sent (lib/shareQueue.ts)
  "kinbot.share.recent", // whom things were shared with (lib/shareRecent.ts)
  "kinbot.rooms.seen", // when each room was last seen (store/roomsSlice.ts)
  "kinbot.welcomed", // the organizations a person was welcomed to (lib/kinbot/people/model.ts)
  "bot.selected", // the bot open last
  "kinbot.organization", // the tab's organization (lib/kinbot/organizations.ts)
  "kinbot.helperPanel", // the helper open in the tab (lib/kinbot/helperPanel.ts)
  "bot.pendingShare", // a share held through a sign-in (store/authSlice.ts)
] as const;

export const isPersonalKey = (key: string) =>
  PERSONAL_KEYS.some((each) => (each.endsWith(".") ? key.startsWith(each) : key === each));

function sweep(storage: Storage | undefined) {
  if (!storage) return;
  try {
    const keys: string[] = [];
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (key !== null && isPersonalKey(key)) keys.push(key);
    }
    for (const key of keys) storage.removeItem(key);
  } catch {
    /* storage is off: nothing was kept */
  }
}

/** Forgets every personal key of this browser (localStorage) and this tab (sessionStorage). */
export function forgetPersonalStorage() {
  dropDrafts(); // one still waiting to be written would come back after the sweep
  sweep(typeof localStorage === "undefined" ? undefined : localStorage);
  sweep(typeof sessionStorage === "undefined" ? undefined : sessionStorage);
}
