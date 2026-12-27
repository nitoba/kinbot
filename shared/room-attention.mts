// Which room activity is for the person. A room's bots talk to each other (a reply that @mentions a teammate brings
// it back in; a discussion a bot opened has no one waiting on it), and none of that is something the person has to
// read. The gateway marks each run (`viaBot`, `toUser`), and the unread dot and the push both ask `forUser`, so the page
// and the gateway never disagree about what "new" means. Pure on purpose: the server and the page import this file.
import { mentionsInText } from "../server/mention-rules.mts";

/** What a run records about who it was for. Both flags are absent on a run saved before they existed: it counts. */
export type AttentionRun = {
  /** It spoke because another bot brought it in (a cross-mention wave). */
  viaBot?: boolean;
  /** Its reply @mentions the person. */
  toUser?: boolean;
  at?: string;
};

/** `woke`: nobody wrote it, so only its replies are news. */
export type AttentionTurn = { at: string; runs: readonly AttentionRun[]; woke?: object };

/** A reply is for the person when they were waiting for it, or when it speaks to them. */
export const forUser = (run: AttentionRun): boolean => !run.viaBot || run.toUser === true;

const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "");

/**
 * How a bot addresses the person: `@user` and `@you` always, and their name from Settings, in full or by its first word
 * ("Bruno" for "Bruno Alves"), whatever the case and the accents (`@bruno`, `@João` for "Joao").
 */
export function mentionsUser(text: string, userName?: string | null): boolean {
  const name = plain(userName?.trim() ?? "");
  const names = ["you", "user", ...(name ? [name, name.split(/\s+/u)[0]!] : [])];
  return mentionsInText(plain(text), names, "anywhere").some((found) => found.toLowerCase() !== "all");
}

/** The last moment a room had something for the person: their own message (as before), and every reply that is for them. A reply bots gave each other is not. */
export function lastAttentionAt(turns: readonly AttentionTurn[]): string | null {
  let latest: string | null = null;
  const note = (at: string | undefined) => {
    if (at && (latest === null || at > latest)) latest = at;
  };
  for (const turn of turns) {
    if (!turn.woke) note(turn.at);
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
