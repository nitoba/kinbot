// What a room tells a person who is not the server's owner (organizations stage 2). A room's turns already say what was written
// and which bot is answering; three things more are for the people in it and are read here when the gateway sends them, and
// drawn plainly when it doesn't (nothing breaks, nothing is made up):
//   turn.author     who wrote a message (a parallel change adds it on the gateway: until it does, a message has no name here)
//   turn.replies    what the members answered, for a person who can't read a bot's conversation (T3 is the owner's)
//   room.attention  what waits in the room: an approval, a question to someone, a failure; and what was answered
// TODO(organizations stage 2, gateway): send these three on `GET /api/rooms/<id>` for a person. The shapes are these.
import type { Role } from "./model.ts";

export type TurnAuthor = { id: string; name: string; color?: string | null; serverOwner?: boolean };
export type TurnReply = { slug: string; name?: string; text: string; at: string };
export type RoomAttention = {
  id: string;
  kind: "approval" | "question" | "failure";
  state: "open" | "approved" | "declined" | "answered";
  botSlug: string;
  botName?: string;
  text: string;
  at: string;
  /** Who answered it, once it was. */
  by?: { name: string };
  /** Whom a question was put to (person ids); an approval is the admins'. */
  to?: string[];
};

/** The author of a turn as the page names them: "You" for the one looking, the name for anyone else, nothing when unknown. */
export function authorOf(turn: { author?: TurnAuthor; fromKey?: string }, me: string | null) {
  const author = turn.author;
  if (!author || turn.fromKey) return null;
  return {
    name: author.name,
    you: author.id === me,
    color: author.color ?? null,
    serverOwner: author.serverOwner === true,
  };
}

export type ApprovalView =
  | { kind: "hidden" }
  /** `told`: the person who was told ("Bruno was told"), when the room can say. */
  | { kind: "waits"; entry: RoomAttention; asked: "members" | "admins" }
  | { kind: "receipt"; entry: RoomAttention };

/**
 * What the room shows for each approval, by the role of the one looking: a visitor never sees one that is still open (it
 * is not theirs to know), a member sees that only the admins answer, an admin sees it waits for them; an answered one is a
 * receipt for everybody in the room, with who answered.
 */
export function approvalsFor(room: { attention?: RoomAttention[] }, role: Role | null): ApprovalView[] {
  return (room.attention ?? [])
    .filter((entry) => entry.kind === "approval")
    .map((entry): ApprovalView => {
      if (entry.state !== "open") return { kind: "receipt", entry };
      if (role === "visitor") return { kind: "hidden" };
      return { kind: "waits", entry, asked: role === "member" ? "members" : "admins" };
    })
    .filter((view) => view.kind !== "hidden");
}

/** Questions and failures that are for this person: asked of them, or of nobody in particular. */
export function mineIn(room: { attention?: RoomAttention[] }, me: string | null) {
  return (room.attention ?? []).filter(
    (entry) =>
      entry.kind !== "approval" && entry.state === "open" && (!entry.to || (me !== null && entry.to.includes(me))),
  );
}
