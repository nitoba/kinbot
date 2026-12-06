// fork: the badge a thread's face wears, from the same activity that picks its pose (lib/avatarActivity.ts), but read
// as if the surface were not keeping waiting calm and the composer were idle: the badge says the bot's status, not what
// this browser is typing. The selector returns a string, so a token streaming in re-renders the face only when the badge
// changes; the avatar's own wake timer re-reads it when the bot drifts off to sleep.
import { deriveActivity } from "../avatarActivity";
import { useApp } from "../../store";
import { badgeForState, type FaceBadgeKind } from "./faceBadge";

export function useFaceBadge(
  threadId: string | null | undefined,
  status: string | null | undefined,
  enabled = true,
): FaceBadgeKind | null {
  return useApp((s) => {
    if (!enabled) return null;
    const data = threadId ? s.threadData[threadId] : undefined;
    const { state } = deriveActivity(
      {
        shell: threadId ? s.threads[threadId] : null,
        data: data?.loaded ? data : null,
        status,
        local: null,
        quietWaiting: false,
      },
      Date.now(),
    );
    return badgeForState(state);
  });
}
