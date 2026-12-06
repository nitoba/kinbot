// fork: a room member's turn reaches T3 as one framed prompt (room-turn.mts `promptFor`): who the Bot is in the room,
// the room's rules, what was said, then "The user's message:" and the person's words, then "It's your turn, <name>.".
// T3 stores that whole prompt as the user message of the member's thread, so its previews and search snippets would
// show the frame. The frame's wording lives here, the one source promptFor and `discussionHint` build it from, and this
// file imports nothing so the web's search can read snippets with it too.
//
// The readers below decide nothing from text alone: callers use them only on a user message of a room member's thread
// (`roomThreadIds`), where every message is a framed prompt. Anywhere else the text is the person's or the Bot's own.
const ROOM_RULES =
  "This is a shared conversation, not your private chat: keep private details from your one-to-one chats out of it. " +
  "Your final reply of this turn is the one message the room sees; keep it short. " +
  'If the user addresses you directly, answer briefly even if it is a single line; reply exactly "(pass)" only when the message is for the room in general and you have nothing to add.';
export const ROUNDTABLE_MODE =
  "Members speak in order and you see what they said before you in this turn. @mention a teammate only when you need their answer: it brings them back in.";
export const PANEL_MODE =
  "Teammates in this room answer independently; they do not see your reply, and mentioning a teammate here does not wake it.";
export const DISCUSSION_HINT =
  "This room is a discussion: keep the work here. When it is done, call room_discussion_resolve (if you have it) with a one-line summary.";
export const RECENT_ROOM = "Recent room:";
export const REPLY_QUOTE = "[replying to a message from the room]";
export const FILES_ONLY = "The user sent these files without a message.";
export const USER_MESSAGE = "The user's message:";
export const roomHeader = (room: string, others: string) => `[Room "#${room}" · with ${others}]`;
export const roomIntro = (name: string, others: string) =>
  `You are ${name}, in a room with the user${others ? ` and ${others}` : ""}. ${ROOM_RULES}`;
export const channelHint = (room: string) =>
  `If the answer will take more than one message and you have room_discussion_open, call it (room "${room}") with a short title and your plan, then reply in this channel with one short line. Otherwise answer here.`;
export const attachedLine = (files: string) => `The user attached: ${files}.`;
export const turnLine = (name: string) => `It's your turn, ${name}.`;

type RoomThreads = { members: { threadId: string | null }[]; formerMembers?: { threadId: string | null }[] };

/** Every thread that holds room prompts: each room's member threads, former members and discussion rooms included. */
export function roomThreadIds(rooms: readonly RoomThreads[]): string[] {
  const members = rooms.flatMap((room) => [...room.members, ...(room.formerMembers ?? [])]);
  return [...new Set(members.flatMap((member) => (member.threadId ? [member.threadId] : [])))];
}

/** Where the names and lists go in the frame's wording. */
const SLOT = "\u0000";
const HEADER = roomHeader(SLOT, SLOT).split(SLOT)[0]!;
const TURN = turnLine(SLOT).split(SLOT)[0]!;
/** The frame's fixed wording before the person's words, slots cut out. */
const PIECES = [
  roomHeader(SLOT, SLOT),
  roomIntro(SLOT, ""),
  roomIntro(SLOT, SLOT),
  ROUNDTABLE_MODE,
  PANEL_MODE,
  DISCUSSION_HINT,
  channelHint(SLOT),
  RECENT_ROOM,
  REPLY_QUOTE,
  attachedLine(SLOT),
  FILES_ONLY,
].flatMap((line) => line.split(SLOT));
const WORDING = PIECES.join(SLOT);
/** This much of the frame's wording in a row is never the person's words. */
const EVIDENCE = 16;
/** A piece of the frame's wording a window starts with, cut short by the window: at least this long. */
const EDGE = 5;
/** "The user's message:", and what is left of it when a window starts on one of its words. */
const MARKERS = USER_MESSAGE.split(" ").map((_, index, words) => words.slice(index).join(" "));

/**
 * The person's words in a user message of a room member's thread. A message typed into the thread by hand has no
 * frame and comes back as it is; a frame with no words (the files were the message) leaves "".
 */
export function roomMessageWords(text: string): string {
  if (!text.startsWith(HEADER)) return text;
  const lines = text.split("\n");
  const marker = lines.findIndex((line, index) => line === USER_MESSAGE && lines[index - 1] === "");
  if (marker < 0) return "";
  const words = lines.slice(marker + 1).join("\n");
  const turn = words.lastIndexOf(`\n\n${TURN}`);
  return (turn < 0 ? words : words.slice(0, turn)).trim();
}

/** Where the closing "It's your turn, <name>." starts in `text`, whole or cut short by the window, or -1. */
function turnStart(text: string, cutEnd: boolean) {
  const at = text.lastIndexOf(TURN);
  // A sentence after the name is someone's own words, never the frame.
  const name = text.slice(at + TURN.length);
  if (at >= 0 && (at === 0 || text[at - 1] === " ") && !name.includes(". ") && (cutEnd || name.endsWith(".")))
    return at;
  if (!cutEnd) return -1;
  for (let length = TURN.length - 1; length > 0; length--) {
    const piece = TURN.slice(0, length);
    if (text === piece || text.endsWith(` ${piece}`)) return text.length - length;
  }
  return -1;
}

/** Text of the frame before the person's words: its wording, its history, or a piece the window cut. */
function framed(text: string, cutStart: boolean) {
  for (let at = 0; at + EVIDENCE <= text.length; at++) if (WORDING.includes(text.slice(at, at + EVIDENCE))) return true;
  return text.includes(RECENT_ROOM) || (cutStart && PIECES.some((piece) => endsAt(text, piece)));
}

/** `text` starts with the end of `piece`, cut at a word, and that end is at least EDGE long. */
function endsAt(text: string, piece: string) {
  for (let from = 1; piece.length - from >= EDGE; from++) {
    const rest = piece.slice(from);
    if (text === rest || text.startsWith(`${rest} `)) return true;
  }
  return false;
}

/**
 * The person's words in a search snippet T3 cut out of a user message of a room member's thread, or "" when the
 * window holds none of them. T3's snippet is one line: up to 238 characters of the message with its spacing
 * collapsed, starting just before the match, with "…" where it cuts the message.
 */
export function roomSnippetWords(snippet: string): string {
  const cutStart = snippet.startsWith("…");
  const cutEnd = snippet.length > 1 && snippet.endsWith("…");
  const text = snippet.slice(cutStart ? 1 : 0, cutEnd ? -1 : undefined).trim();
  const until = (rest: string) => {
    const turn = turnStart(rest, cutEnd);
    return turn < 0 ? `${rest.trim()}${cutEnd && rest.trim() ? "…" : ""}` : rest.slice(0, turn).trim();
  };
  // The words follow "The user's message:", whole or cut at the window's start.
  const at = text.indexOf(USER_MESSAGE);
  if (at >= 0) return until(text.slice(at + USER_MESSAGE.length).trim());
  const cut = cutStart ? MARKERS.find((marker) => text === marker || text.startsWith(`${marker} `)) : undefined;
  if (cut) return until(text.slice(cut.length).trim());
  // Otherwise the window started after it, in the words, or holds the frame alone: its wording, history, files.
  const body = until(text);
  if (!body || framed(body, cutStart) || (cutStart && FILES_ONLY.endsWith(body))) return "";
  return `${cutStart ? "…" : ""}${body}`;
}
