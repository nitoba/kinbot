// fork: which room activity is for the person. A room's bots talk to each other (a reply that @mentions a teammate brings
// it back in; a discussion a bot opened has no one waiting on it), and none of that is something the person has to
// read. The gateway marks each run (`viaBot`, `toUser`), and the unread dot and the push both ask `forUser`, so the page
// and the gateway never disagree about what "new" means. Pure on purpose: the server and the page import this file.
import { mentionsInText } from "../server/mention-rules.mts";

/** What a run records about who it was for. Both flags are absent on a run saved before they existed: it counts. */
export type AttentionRun = {
  /** It spoke because another bot brought it in (a cross-mention), or the turn was opened by a bot. */
  viaBot?: boolean;
  /** Its reply @mentions the person. */
  toUser?: boolean;
  at?: string;
};

export type AttentionTurn = {
  at: string;
  /** Who started the turn. Absent: the person did. */
  origin?: "user" | "bot";
  runs: readonly AttentionRun[];
};

/** A reply is for the person when they were waiting for it, or when it speaks to them. */
export const forUser = (run: AttentionRun): boolean => !run.viaBot || run.toUser === true;

/** How a bot addresses the person: `@you`, `@user`, or their own name when they gave one. */
export function mentionsUser(text: string, userName?: string | null): boolean {
  const names = ["you", "user", ...(userName?.trim() ? [userName.trim()] : [])];
  return mentionsInText(text, names, "anywhere").some((name) => name.toLowerCase() !== "all");
}

/**
 * The last moment a room had something for the person: their own message (it is theirs, as before), and every reply that
 * is for them. A turn a bot opened is not theirs, and neither is a reply bots gave each other.
 */
export function lastAttentionAt(turns: readonly AttentionTurn[]): string | null {
  let latest: string | null = null;
  const note = (at: string | undefined) => {
    if (at && (latest === null || at > latest)) latest = at;
  };
  for (const turn of turns) {
    if (turn.origin !== "bot") note(turn.at);
    for (const run of turn.runs) if (forUser(run)) note(run.at);
  }
  return latest;
}

/** A room is unread when something for the person came after they last looked. `lastAttentionAt` is absent in an older copy. */
export function roomHasNews(
  room: { lastAttentionAt?: string | null; lastActivityAt: string | null },
  seen: string | undefined,
): boolean {
  const at = room.lastAttentionAt === undefined ? room.lastActivityAt : room.lastAttentionAt;
  return !!at && (!seen || at > seen);
}
