// What the app and the gateway say to each other about a bot that is paused (section 54). The gateway keeps the pauses
// (`server/bot-pause.mts`); the app only shows them.

/** What happens to the work under way when a bot is paused. */
export type PauseRunning = "finish" | "stop";

/** Where a kept message came from: what its row in "Atlas is back" says, and whether it is answered by itself. */
export type KeptKind =
  /** The owner's, in one of the bot's own chats. The only kind sent by itself when the bot comes back. */
  | "own"
  | "room"
  /** A person's private chat: its words are theirs, so the owner reads only that there is one. */
  | "private"
  | "channel"
  /** Another bot asked. */
  | "bot"
  /** Kinbot itself, or a program. */
  | "other";

export type KeptMessage = {
  id: string;
  kind: KeptKind;
  at: string;
  /** Empty for a private chat. */
  text: string;
  files: number;
  threadId?: string;
  room?: { id: string; name: string };
  /** The person's name, the other bot's slug, or the channel. */
  who?: string;
  /** `waiting`: until the bot is back, or until somebody says "Answer". `going`: its turn is coming. `failed`: it couldn't be sent. */
  state: "waiting" | "going" | "failed";
};

export type MissedRoutine = {
  taskId: string;
  title: string;
  /** The last time it should have run. */
  at: string;
  count: number;
  state: "missed" | "running" | "failed";
};

/** A bot that is paused, or is back with something left to see. The bots that are neither aren't listed. */
export type BotPauseView = {
  slug: string;
  since: string;
  /** Null: until somebody brings it back. */
  until: string | null;
  phase: "paused" | "back";
  /** The conversations it is still finishing. "Nothing new starts", but it isn't at rest yet. */
  finishing: { threadId: string; title: string }[];
  /** Why it isn't fully paused: routines T3 still has on, work that didn't stop, or a computer that didn't answer. */
  trouble: { routines: { id: string; title: string; next: string | null }[]; work: number; unread: boolean } | null;
  endedAt?: string;
  /** The pause ended while the computer was off. */
  late?: boolean;
  kept: KeptMessage[];
  missed: MissedRoutine[];
  /** The routines it switched off and that come back with it: the others were off before. */
  held: string[];
};
export type BotPauses = { bots: BotPauseView[] };

/** What everybody else is told: that it is paused and until when, never why nor what waits. */
export type PauseNotice = { slug: string; until: string | null };

/** The code of a refusal because the bot is paused, on an HTTP answer and in T3's own shape on the page's socket. */
export const BOT_PAUSED = "bot-paused";
/** Why a room skipped a bot (`RoomTurn.skipped`). */
export const SKIPPED_PAUSED = "paused";

// The addresses of a pause (server/bot-pause-routes.mts), here so that the list of routes doesn't load the pause itself.
export const PAUSES_ROUTE = "/api/bot-pauses";
export const PAUSE_ROUTE =
  /^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/pause(?:\/(retry|all|leave)|\/(kept|missed)\/([^/]{1,900}))?$/u;
