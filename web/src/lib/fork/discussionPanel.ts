// fork: which discussion's panel is open in which channel. It outlives the channel's view: opening `?room=<discussion>`
// (what a push notification links to) opens the channel and then this panel, and the view is remounted in between.
import { useSyncExternalStore } from "react";

type Open = { roomId: string; discussionId: string } | null;

let current: Open = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));

export function openDiscussionPanel(roomId: string, discussionId: string) {
  setRoomPanelShown(false);
  if (current?.roomId === roomId && current.discussionId === discussionId) return;
  current = { roomId, discussionId };
  for (const listener of listeners) listener();
}

export function closeDiscussionPanel() {
  if (!current) return;
  current = null;
  for (const listener of listeners) listener();
}

/** The discussion open in this channel, or null. */
export function useOpenDiscussion(roomId: string): string | null {
  const open = useSyncExternalStore(
    subscribe,
    () => current,
    () => null,
  );
  return open?.roomId === roomId ? open.discussionId : null;
}

// Where the room panel does not fit beside the channel it opens over it; the header's button toggles it.
let panelShown = false;
const panelListeners = new Set<() => void>();
const subscribePanel = (listener: () => void) => (
  panelListeners.add(listener),
  () => void panelListeners.delete(listener)
);

export function setRoomPanelShown(shown: boolean) {
  if (panelShown === shown) return;
  panelShown = shown;
  for (const listener of panelListeners) listener();
}

export const useRoomPanelShown = () =>
  useSyncExternalStore(
    subscribePanel,
    () => panelShown,
    () => false,
  );
