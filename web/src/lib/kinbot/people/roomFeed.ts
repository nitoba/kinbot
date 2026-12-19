// What a room tells a person who is not the server's owner (organizations stage 2), from the gateway (docs/internals.md, "People
// in rooms"; shapes in shared/room-people.mts):
//   turn.author     who wrote a message (`{ personId, name, serverOwner, role }`)
//   turn.skipped    the bots that didn't answer a person's message, and why
//   turn.replies    what each bot answered: its words, how it stands, a count of what it did, its files
//   requests        what a bot of the room waits on: approvals and questions (with their words), and who answered; read at the
//                   start (`GET /api/rooms/<id>/requests`) and then told by the live channel (`roomLive.ts`)
import type { Role } from "./model.ts";
import type { RoomAuthorView, RoomRequestView, TurnReplyView } from "../../../../../shared/room-people.mts";

export type TurnAuthor = RoomAuthorView;
export type TurnReply = TurnReplyView;

/** Whether a reply has something to draw: words, files, or the bot is at work (a `skipped` one is told by `turn.skipped`; one with nothing to say says why). */
export const replyShows = (reply: TurnReply) =>
  reply.status !== "skipped" && (reply.text !== "" || reply.files.length > 0 || reply.status !== "done" || !!reply.why);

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
