// "Mark as unread" for a chat or a room, from a menu or with the key U (section 54). A chat's is T3's own mark; a room's is the
// person's, kept by the gateway for somebody with an account and by this device for the server's owner.
import { markRoomSeen, markRoomUnread, markThreadRead, markThreadUnread, toast, useApp } from "../../store";
import { t } from "../i18n";
import { hasOpenOverlay } from "./overlayExit";
import { threadNeedsRead, unreadAt } from "../notificationDots";

type Subject = { chat: string } | { room: string };

export const chatUnread = (threadId: string) => threadNeedsRead(useApp.getState().threads[threadId]);
/** Whether a chat has an answer to mark unread: one that was never answered has nothing to read. */
export const chatHasNews = (threadId: string) => {
  const thread = useApp.getState().threads[threadId];
  return !!thread && !!unreadAt(thread);
};

export async function setUnread(subject: Subject, unread: boolean): Promise<void> {
  try {
    if ("chat" in subject) {
      if (!unread) return await markThreadRead(subject.chat);
      if (!chatHasNews(subject.chat)) return toast(t("unread.nothing"));
      await markThreadUnread(subject.chat);
    } else if (!unread) return markRoomSeen(subject.room);
    else if (!(await markRoomUnread(subject.room))) return toast(t("unread.nothing"));
    toast(t("unread.done"));
  } catch (error) {
    toast(t((error as { code?: unknown } | null)?.code === "nothing" ? "unread.nothing" : "unread.failed"));
  }
}

const FIELD =
  "input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox'], [role='combobox']";

/** The chat or room the key is for: the row that has the focus, else the one on screen. Null in a field, a menu or a dialog. */
export function unreadSubject(target: EventTarget | null): Subject | null {
  const element = target instanceof Element ? target : null;
  if (element?.closest(FIELD) || hasOpenOverlay() || document.querySelector("dialog[open]")) return null;
  const chat = element?.closest<HTMLElement>("[data-unread-chat]")?.dataset.unreadChat;
  if (chat) return { chat };
  const room = element?.closest<HTMLElement>("[data-unread-room]")?.dataset.unreadRoom;
  if (room) return { room };
  const state = useApp.getState();
  // A private chat is no room of the list: it has no mark of its own.
  if (state.page === "room")
    return state.selectedRoom && !state.selectedRoom.startsWith("dm_") ? { room: state.selectedRoom } : null;
  if (state.page !== null) return null;
  const open = state.selectedThreadId ?? (state.selected ? state.bots[state.selected]?.mainThreadId : null);
  return open ? { chat: open } : null;
}

/** U alone, never with a modifier or while a word is being composed: the same key in a field is a letter. */
export function onUnreadKey(event: KeyboardEvent) {
  if (event.key.toLowerCase() !== "u" || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
  if (event.repeat || event.isComposing || event.defaultPrevented) return;
  const subject = unreadSubject(event.target);
  if (!subject) return;
  event.preventDefault();
  void setUnread(subject, true);
}
