// Which bots stand behind a room's composer: the ones named in what is being written, or the ones at work, or whoever the
// room would give an unnamed message to. With the router nobody knows yet, so the room's first bots look on.
import type { MentionBot } from "../mentionMenu";
import type { ThreadShell } from "../types";

type Member = {
  slug: string;
  name: string;
  shape: string;
  color: string;
  avatarImage: string | null;
  threadId: string | null;
};
export type AnsweringBot = {
  slug: string;
  shape?: string;
  color?: string;
  avatarImage?: string | null;
};

const AT_WORK = new Set(["preparing", "starting", "running", "waiting"]);
export const isAtWork = (shell: Pick<ThreadShell, "status" | "activityRunStatus"> | undefined) =>
  AT_WORK.has(shell?.activityRunStatus ?? shell?.status ?? "");

export function answering({
  members,
  outside,
  named,
  working,
  responder,
  lead,
}: {
  members: readonly Member[];
  /** Bots picked from outside the room, whose mention adds them. */
  outside: readonly MentionBot[];
  /** The names in the text, in lower case, as the server reads them; "all" and "everyone" are every member. */
  named: readonly string[];
  working: readonly Member[];
  responder: "lead" | "everyone" | "mentions" | "router";
  lead: string;
}): AnsweringBot[] {
  if (named.length) {
    if (named.some((name) => name === "all" || name === "everyone")) return [...members];
    return named.flatMap((name): AnsweringBot[] => {
      const member = members.find((candidate) => candidate.name.toLowerCase() === name);
      if (member) return [member];
      const other = outside.find((candidate) => candidate.name.toLowerCase() === name);
      return other
        ? [{ slug: other.slug, shape: other.shape, color: other.color, avatarImage: other.avatarImage }]
        : [];
    });
  }
  if (working.length) return [...working];
  if (responder === "mentions") return [];
  if (responder === "lead") {
    const one = members.find((member) => member.slug === lead) ?? members[0];
    return one ? [one] : [];
  }
  return [...members];
}
