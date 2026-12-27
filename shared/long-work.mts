// A command a room's bot left running when it answered (server/room-work.mts), as the room keeps it and the app shows it.

/** The longest a command may run in a room with a project folder, and in any other. */
export const LONGEST_MS = 6 * 60 * 60_000;
export const LONGEST_ELSEWHERE_MS = 2 * 60 * 60_000;

/** `ended`: it ended while the bot was answering something else, and only the bot was told how. `lost`: nobody knows how it ended. */
export type WorkEnd = "done" | "failed" | "stopped" | "ended" | "lost";
export type LongWork = {
  /** Claude's own id for it. */
  id: string;
  /** The call that started it, in T3. */
  item: string;
  threadId: string;
  /** What the bot called it. The bot's words, never Kinbot's. */
  what: string;
  startedAt: string;
  /** Somebody pressed "Stop" on it. */
  stopping?: true;
  end?: WorkEnd;
  endedAt?: string;
};
/** `GET /api/rooms/:id/work/:work`: the last lines the command wrote; null when they can't be read here. */
export type WorkOutput = { text: string | null; cut: boolean };

/** Why a turn ended with somebody still to speak. `limit`: how far the room let it go then, in rounds, replies, minutes or returns. */
export type TurnCut = {
  why: "restart" | "time" | "rounds" | "replies" | "member" | "returns";
  at: string;
  limit?: number;
};
/** How many times in a row a return may lead to another before a person has to say to go on. */
export const MAX_RETURNS = 10;
/** How many returns there may be in all since then, however many commands one answer left running. */
export const MAX_RETURNS_IN_ALL = 100;
/** Why a bot didn't go on by itself (`RoomTurn.skipped`): its conversation holds another folder, or more access than the bot has now. */
export const SKIPPED_FOLDER = "room-folder";
export const SKIPPED_LEVEL = "stricter-level";
/** Why nobody answered a program's message: the room has a project folder. */
export const SKIPPED_KEY = "key-in-folder";

type WithWork = { runs: readonly { slug: string; work?: readonly LongWork[] }[] };
export const workOf = (turns: readonly WithWork[]) =>
  turns.flatMap((turn) => turn.runs.flatMap(({ slug, work = [] }) => work.map((one) => ({ ...one, slug }))));
/** What a list says of one that goes on. */
export type RunningWork = { id: string; slug: string; what: string; startedAt: string };
export const runningWork = (turns: readonly WithWork[]): RunningWork[] =>
  goingOn(turns).map(({ id, slug, what, startedAt }) => ({ id, slug, what, startedAt }));
export const goingOn = (turns: readonly WithWork[]) => workOf(turns).filter((one) => !one.end);

/** T3's words when it won't change a conversation whose bot left a command running. */
export const STILL_RUNS = /still running background agents or commands/iu;
