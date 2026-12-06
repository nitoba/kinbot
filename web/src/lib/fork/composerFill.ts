// fork: a suggestion in the room's welcome puts its words in the composer. The composer owns its draft, so the welcome
// asks it by name and the composer answers if it is the one for that room.
import { useEffect } from "react";

type Fill = { roomId: string; text: string };
const listeners = new Set<(fill: Fill) => void>();

export function fillRoomComposer(roomId: string, text: string) {
  for (const listener of listeners) listener({ roomId, text });
}

/** The composer of `roomId` takes the words offered for it. */
export function useComposerFill(roomId: string, take: (text: string) => void) {
  useEffect(() => {
    const listener = (fill: Fill) => {
      if (fill.roomId === roomId) take(fill.text);
    };
    listeners.add(listener);
    return () => void listeners.delete(listener);
  }, [roomId, take]);
}
