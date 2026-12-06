// fork: "Couldn't load this chat" (frame HajIN). When T3 fails to open a conversation that has nothing on screen, the
// conversation says so itself, with Try again; the store's toast would say it a second time, raw, over the composer.
// A page that draws that state claims the thread here while it is open, and the store skips its toast for it.
import type { ThreadData } from "../../store/context";

const claims = new Map<string, number>();

/** While the returned function has not run, a failed load of this thread is the page's to show. */
export function claimLoadError(threadId: string): () => void {
  claims.set(threadId, (claims.get(threadId) ?? 0) + 1);
  return () => {
    const left = (claims.get(threadId) ?? 1) - 1;
    if (left > 0) claims.set(threadId, left);
    else claims.delete(threadId);
  };
}

/** Something to read was loaded: a message of the person or of the bot. */
export const hasMessages = (data: Pick<ThreadData, "items"> | undefined) =>
  Object.values(data?.items ?? {}).some((item) => item.type === "user_message" || item.type === "assistant_message");

/** The page shows this thread's failed load on its own: it is open there and has nothing else to show. */
export const pageShowsLoadError = (threadId: string, data: Pick<ThreadData, "items"> | undefined) =>
  claims.has(threadId) && !hasMessages(data);
