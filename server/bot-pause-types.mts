// What a bot's pause (bot-pause.mts) reads of T3, and what it is given to work with.
import type { Start } from "./bot-pause-gate.mts";

export type Command = Record<string, unknown>;
export type PauseTask = {
  id: string;
  title?: string | null;
  enabled?: boolean;
  nextRunAt?: string | null;
  lastRunAt?: string | null;
  schedule?: {
    type?: string;
    timeOfDay?: string;
    weekdays?: readonly number[];
    everyMs?: number;
    runAt?: string;
  } | null;
};
export type PauseThread = {
  id: string;
  title?: string | null;
  projectId?: string | null;
  status: string;
  activityRunStatus?: string | null;
  activeRunId?: string | null;
  archivedAt?: string | null;
  lineage?: { parentThreadId?: string | null; rootThreadId?: string | null } | null;
};
export type Run = {
  id: string;
  status: string;
  userMessageId?: string;
  requestedAt?: string;
  startedAt?: string | null;
  queueHeld?: boolean;
};
export type Message = {
  id: string;
  text?: string;
  attachments?: unknown[];
  createdBy?: string;
  creationSource?: string;
  scheduledTaskId?: string | null;
  senderThreadId?: string | null;
  delegatedCompletion?: unknown;
  notification?: unknown;
};
/** Null: there is no such conversation. */
export type PauseProjection = {
  thread?: (Pick<PauseThread, "id" | "lineage" | "archivedAt"> & { deletedAt?: string | null }) | null;
  runs?: Run[] | null;
  messages?: Message[] | null;
  turnItems?: { type?: string; runId?: string | null }[] | null;
} | null;
export type BotPauseDeps = {
  file: string;
  /**
   * Whether a bot was deleted or let go, for sure: one whose files can't be read now isn't. Its pause and what waited for it go,
   * and its routines are given back.
   */
  gone: (slug: string) => Promise<boolean>;
  /** Whose work this would be; null when it is no bot's. Throws when that can't be told. */
  ownerOf: (environmentId: string | null, start: Start) => Promise<string | null>;
  /** The machine a bot runs on (null: this one). */
  environmentOf: (slug: string) => Promise<string | null>;
  /** The bot's conversations on its machine, asked now. Throws when it doesn't answer. */
  threads: (slug: string) => Promise<PauseThread[]>;
  /** The bot's routines on its machine, asked now. Throws when it doesn't answer. */
  tasks: (slug: string) => Promise<PauseTask[]>;
  /** Every routine on a machine, whoever's. */
  tasksOn: (environmentId: string | null) => Promise<PauseTask[]>;
  projection: (environmentId: string | null, threadId: string) => Promise<PauseProjection>;
  dispatch: (environmentId: string | null, command: Command) => Promise<unknown>;
  setTaskEnabled: (environmentId: string | null, id: string, enabled: boolean) => Promise<unknown>;
  /** "Run now", of T3's or of Kinbot's own trigger. */
  runTask: (slug: string, id: string) => Promise<unknown>;
  /** Until when a routine still runs, and how many times, when it has an end of its own; null when it has none. */
  endOf?: (id: string) => Promise<{ until: number; left: number } | null>;
  /** Before a kept message goes to a conversation. Throws (423) while something said there before it has to go first. */
  before?: (threadId: string) => Promise<void>;
  /** Whether something said before is still to go out in a conversation, or in any: the owner's messages there go after it. */
  owing?: (threadId?: string) => boolean;
  /** Whether nothing else holds the routine off (a spend limit, its author's access). "never": it ended, and stays off. */
  mayResume: (id: string) => Promise<boolean | "never">;
  /** Sends inside the bot's access queue, its level acknowledged first. */
  withAccess: (slug: string, threadId: string, send: () => Promise<unknown>) => Promise<unknown>;
  /** A room's turn, answered by this bot now. True when it already was. Throws when the room or the turn is gone. */
  answerInRoom: (roomId: string, turnId: string, slug: string) => Promise<unknown>;
  /** The room's turn a message of a member's conversation belongs to; "helper" in one a member of it opened, null when it is no room's. Throws when that can't be told. */
  roomTurn?: (
    thread: Pick<PauseThread, "id" | "lineage">,
    messageId: string,
  ) => Promise<
    { id: string; name: string; turnId: string; text: string; who?: string; private?: boolean } | "helper" | null
  >;
  /** The message of a room's turn came back from the bot without an answer, and waits: the turn says so and stops waiting. */
  heldInRoom?: (roomId: string, turnId: string, slug: string) => Promise<unknown>;
  /** A conversation's bot, for who asked. */
  botOfThread?: (threadId: string) => Promise<string | null>;
  /** The zone T3 runs the routines in. */
  zone: () => Promise<string>;
  /** "Atlas is paused until …", in the owner's language. */
  words: (slug: string, until: string | null) => Promise<string>;
  onChange?: () => void;
  now?: () => number;
  log?: (line: string) => void;
  tickMs?: number;
  sleep?: (ms: number) => Promise<void>;
};
