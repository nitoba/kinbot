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
export type Run = { id: string; status: string; userMessageId?: string; requestedAt?: string; queueHeld?: boolean };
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
export type PauseProjection = { runs?: Run[] | null; messages?: Message[] | null } | null;
export type BotPauseDeps = {
  file: string;
  /** The bots there are. One that isn't in a list that was read is gone, with its pause. */
  bots: () => Promise<{ slug: string; name: string }[]>;
  /** Whose work this would be; null when it is no bot's. Throws when that can't be told. */
  ownerOf: (environmentId: string | null, start: Start) => Promise<string | null>;
  /** The machine a bot runs on (null: this one). */
  environmentOf: (slug: string) => Promise<string | null>;
  /** The bot's conversations on its machine, asked now. Throws when it doesn't answer. */
  threads: (slug: string) => Promise<PauseThread[]>;
  /** The bot's routines on its machine, asked now. Throws when it doesn't answer. */
  tasks: (slug: string) => Promise<PauseTask[]>;
  projection: (environmentId: string | null, threadId: string) => Promise<PauseProjection>;
  dispatch: (environmentId: string | null, command: Command) => Promise<unknown>;
  setTaskEnabled: (environmentId: string | null, id: string, enabled: boolean) => Promise<unknown>;
  /** "Run now", of T3's or of Kinbot's own trigger. */
  runTask: (slug: string, id: string) => Promise<unknown>;
  /** Whether nothing else holds the routine off (a spend limit, its author's access). */
  mayResume: (id: string) => Promise<boolean>;
  /** Sends inside the bot's access queue, its level acknowledged first. */
  withAccess: (slug: string, threadId: string, send: () => Promise<unknown>) => Promise<unknown>;
  /** A room's turn, answered by this bot now. True when it already was. Throws when the room or the turn is gone. */
  answerInRoom: (roomId: string, turnId: string, slug: string) => Promise<unknown>;
  /** The room's turn a message of a member's conversation belongs to, or null. */
  roomTurn?: (
    threadId: string,
    messageId: string,
  ) => Promise<{ id: string; name: string; turnId: string; text: string; who?: string; private?: boolean } | null>;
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
