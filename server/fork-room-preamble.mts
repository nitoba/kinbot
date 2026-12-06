// fork: a room member's turn reaches T3 as one framed prompt (room-turn.mts `promptFor`): who the Bot is in the room,
// the room's rules, what was said, then "The user's message:" and the person's words, then "It's your turn, <name>.".
// T3 stores that whole prompt as the thread's user message, so its previews and search snippets would show the frame.
// `withoutRoomPreamble` keeps the words. It reads the frame line by line against the layout below, and a search
// snippet is a window T3 cuts anywhere, so its first and last lines may be pieces of a frame line.

const SLOT = /[^\n]/;
type Step = string | RegExp;
const steps = (...pieces: (string | RegExp)[]): Step[] =>
  pieces.flatMap<Step>((piece) => (typeof piece === "string" ? [...piece] : [piece]));

const MESSAGE = "The user's message:";
const TURN = steps("It's your turn, ", SLOT, ".");
// Every line the frame can hold before the person's words, from room-turn.mts `promptFor` and
// fork-room-discussions.mts `discussionHint`. fork-room-preamble.test.mts checks them against the real prompt.
const FRAME = [
  steps('[Room "#', SLOT, '" · with ', SLOT, "]"),
  steps(
    "You are ",
    SLOT,
    ", in a room with the user",
    SLOT,
    ". This is a shared conversation, not your private chat: keep private details from your one-to-one chats out of it. " +
      "Your final reply of this turn is the one message the room sees; keep it short. " +
      'If the user addresses you directly, answer briefly even if it is a single line; reply exactly "(pass)" only when the message is for the room in general and you have nothing to add.',
  ),
  steps(
    "Members speak in order and you see what they said before you in this turn. @mention a teammate only when you need their answer: it brings them back in.",
  ),
  steps(
    "Teammates in this room answer independently; they do not see your reply, and mentioning a teammate here does not wake it.",
  ),
  steps(
    "This room is a discussion: keep the work here. When it is done, call room_discussion_resolve (if you have it) with a one-line summary.",
  ),
  steps(
    'If the answer will take more than one message and you have room_discussion_open, call it (room "',
    SLOT,
    '") with a short title and your plan, then reply in this channel with one short line. Otherwise answer here.',
  ),
  steps("Recent room:"),
  steps("[replying to a message from the room]"),
  steps("The user attached: ", SLOT, "."),
  steps("The user sent these files without a message."),
  steps(MESSAGE),
];
/** A line piece this long of the frame's own wording is never the person's words. */
const EVIDENCE = 24;

/**
 * The most frame characters `text` can match as the line `line`, or -1 when it does not fit. With `cutStart` or `cutEnd`
 * the text may be a piece that starts or stops mid-line. A slot (a name, a list) matches any run of characters.
 */
function fit(text: string, line: Step[], cutStart: boolean, cutEnd: boolean): number {
  const skipSlots = (at: Map<number, number>) => {
    for (const [index, count] of at)
      if (line[index] instanceof RegExp) at.set(index + 1, Math.max(at.get(index + 1) ?? -1, count));
    return at;
  };
  let at = skipSlots(new Map(cutStart ? [...line.keys()].map((index) => [index, 0]) : [[0, 0]]));
  for (const char of text) {
    const next = new Map<number, number>();
    for (const [index, count] of at) {
      const step = line[index];
      if (typeof step === "string" ? step !== char : !step?.test(char)) continue;
      const to = typeof step === "string" ? index + 1 : index;
      next.set(to, Math.max(next.get(to) ?? -1, count + (typeof step === "string" ? 1 : 0)));
    }
    at = skipSlots(next);
    if (!at.size) return -1;
  }
  if (!cutEnd) return at.get(line.length) ?? -1;
  return Math.max(...at.values());
}

const frameFit = (text: string, cutStart: boolean, cutEnd: boolean) =>
  Math.max(...FRAME.map((line) => fit(text, line, cutStart, cutEnd)));

/** The words without a trailing "It's your turn, <name>." paragraph, whole or cut. */
function withoutTurn(lines: string[]) {
  const last = lines.findLastIndex((line) => line !== "");
  const turn = last > 0 && lines[last - 1] === "" && fit(lines[last]!, TURN, false, true) >= 0;
  return (turn ? lines.slice(0, last) : lines).join("\n").trim();
}

/**
 * The person's words in a room member's prompt, or in any window T3 cut out of one; other text comes back as it is.
 * Room history lines ("Beta: …") and the room's description are people's words too, so a window that holds only
 * those keeps them. Line breaks stay, for callers that keep a message's shape.
 */
export function withoutRoomPreamble(text: string): string {
  const lines = text.split("\n");
  const last = lines.length - 1;
  // The words follow the frame's last line, whole or cut at the window's start.
  const marker = lines.findIndex((line, index) => line === MESSAGE && (index === 0 || lines[index - 1] === ""));
  if (marker >= 0) return withoutTurn(lines.slice(marker + 1));
  if (last > 0 && lines[0] !== "" && MESSAGE.endsWith(lines[0]!)) return withoutTurn(lines.slice(1));
  // No marker: the window is all frame (and room history), or all words. A whole frame line, or enough of the frame's
  // wording, says which; a short piece alone could be the person's words ("You are right").
  const fits = lines.map((line, index) => (line === "" ? 0 : frameFit(line, index === 0, index === last)));
  const frame =
    lines.some((line, index) => line !== "" && (frameFit(line, false, false) >= 0 || fits[index]! >= EVIDENCE)) ||
    (last > 0 && fits.every((count) => count >= 0) && fits.reduce((sum, count) => sum + count, 0) >= EVIDENCE);
  if (!frame) return withoutTurn(lines);
  const kept = lines.map((line, index) => (line !== "" && fits[index]! >= 0 ? "" : line));
  return withoutTurn(kept).replace(/\n{3,}/g, "\n\n");
}
