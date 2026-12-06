// fork: the time this room was last seen before the visit that is on screen now (`lib/fork/roomUnread.ts`), for the
// "New since" divider. Null on a first visit. It is read as the room opens, and held for the visit: once the room is open
// what `markRoomSeen` finds is the visit's own and changes nothing here.
import { useEffect, useSyncExternalStore } from "react";
import { beginVisit, endVisit, sinceOf, subscribeSeen } from "../../lib/fork/roomUnread";

export function useRoomVisit(roomId: string): string | null {
  const since = useSyncExternalStore(
    subscribeSeen,
    () => sinceOf(roomId),
    () => null,
  );
  useEffect(() => {
    beginVisit(roomId);
    return () => endVisit(roomId);
  }, [roomId]);
  return since;
}
