// What a room tells a person who is not the server's owner (organizations stage 2), from the gateway (docs/internals.md, "People
// in rooms"; shapes in shared/room-people.mts):
//   turn.author     who wrote a message (`{ personId, name, serverOwner, role }`)
//   turn.skipped    the bots that didn't answer a person's message, and why
//   requests        what a bot of the room waits on (`GET /api/rooms/<id>/requests`): approvals and questions, and who answered
// What the room still doesn't get for a person:
// TODO(organizations stage 2, gateway): `turn.replies` (a later PR serves the bots' replies to people; their conversations are
// T3's, which a person never reaches; the page draws `replies` when it is there), a question's text and ids (a person can only
// dismiss one until the request view carries them), and live updates of a room's requests (read again with the room).
import type { Role } from "./model.ts";
import type { RoomAuthorView, RoomRequestView } from "../../../../../shared/room-people.mts";

export type TurnAuthor = RoomAuthorView;
export type TurnReply = { slug: string; name?: string; text: string; at: string };

/** The author of a turn as the page names them: "You" for the one looking, the name for anyone else, nothing when unknown. */
export function authorOf(turn: { author?: TurnAuthor | null; fromKey?: string }, me: string | null) {
  const author = turn.author;
  if (!author || turn.fromKey) return null;
  return {
    name: author.name,
    you: author.personId === me,
    color: null,
    serverOwner: author.serverOwner === true,
  };
}

export type RequestCard =
  /** Theirs to answer: an approval (Approve / Deny) or a question. */
  | { kind: "answer"; request: RoomRequestView }
  /** It waits for someone else: a member is told only the admins approve, and who was told. */
  | { kind: "told"; request: RoomRequestView }
  /** Answered: a receipt for everybody in the room, with who answered and when. */
  | { kind: "receipt"; request: RoomRequestView };

/**
 * What the room shows for each request, by what the gateway says the one looking may do: a visitor never sees one that is
 * still open (it is not theirs to know), whoever may answer gets the buttons, anyone else that it waits; an answered one is a
 * receipt for everybody.
 */
export function requestCards(requests: readonly RoomRequestView[], role: Role | null): RequestCard[] {
  const cards: RequestCard[] = [];
  for (const request of requests) {
    if (request.state === "answered" || request.answered) cards.push({ kind: "receipt", request });
    else if (role === "visitor" || request.why === "visitors-read") continue;
    else cards.push({ kind: request.mayAnswer ? "answer" : "told", request });
  }
  return cards;
}

/** A request's stable key: its thread and its id (T3's ids are a thread's own). */
export const requestKey = (request: Pick<RoomRequestView, "threadId" | "requestId">) =>
  `${request.threadId}:${request.requestId}`;
