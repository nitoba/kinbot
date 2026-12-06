// fork: the calls of rooms with discussions. A discussion is a child room, so loading it, sending to it and stopping it
// are the room routes' own (`lib/rooms.ts`); these are the ones the discussions add.
import { apiRequest } from "../api";
import type { DiscussionState, DiscussionSummary, FollowLevel, JoinSummary } from "./roomDiscussions";

const channelPath = (roomId: string) => `/api/rooms/${encodeURIComponent(roomId)}`;

/** "New discussion": the user opens one in the channel. `members` defaults to everyone in the channel. */
export function openDiscussion(
  roomId: string,
  input: { title: string; members?: string[]; text?: string },
): Promise<DiscussionSummary> {
  return apiRequest<{ discussion: DiscussionSummary }>(`${channelPath(roomId)}/discussions`, {
    method: "POST",
    body: JSON.stringify(input),
  }).then((body) => body.discussion);
}

/** How the user follows it, or its state: resolved (with a summary) and active again (Reopen). Asking for the state it is in changes nothing. */
export function changeDiscussion(
  roomId: string,
  discussionId: string,
  change: { follow: FollowLevel } | { state: DiscussionState["state"]; summary?: string },
): Promise<DiscussionSummary> {
  return apiRequest<{ discussion: DiscussionSummary }>(
    `${channelPath(roomId)}/discussions/${encodeURIComponent(discussionId)}`,
    {
      method: "PATCH",
      body: JSON.stringify(change),
    },
  ).then((body) => body.discussion);
}

/** Takes back "You added X": the bot's run stops and it leaves the room. */
export function undoJoin(roomId: string, joinId: string): Promise<JoinSummary> {
  return apiRequest<{ join: JoinSummary }>(`${channelPath(roomId)}/joins/${encodeURIComponent(joinId)}/undo`, {
    method: "POST",
    body: "{}",
  }).then((body) => body.join);
}
