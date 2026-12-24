// What a profile's move says to the page (server/profile-move.mts has what it does): the steps, the preview before it, where it
// stands, and the notes about what doesn't come. The words are the web's (org.move.* in the catalog), chosen by these codes.

/** The steps, in order: the web shows them as the progress. */
export const MOVE_STEPS = [
  "stop",
  "read",
  "organization",
  "bots",
  "vault",
  "rooms",
  "memory",
  "routines",
  "finish",
] as const;
export type MoveStep = (typeof MOVE_STEPS)[number];

/** Something that doesn't come with the move, or that waits: said plainly in the result, never hidden. The web has its words. */
export type MoveNote = {
  code:
    | "chats" // every bot's conversations stay in the profile's T3 Code
    | "room-history" // so do the rooms'
    | "own-memory" // what a bot remembers only with the owner isn't in its folder
    | "adopted" // a bot made from a project of the person's own stays with it
    | "other-machine"
    | "unreadable-bot"
    | "links" // links in a bot's folder that would reach outside it
    | "room-skipped"
    | "room-renamed"
    | "discussions" // channel discussions
    | "routines-unreadable" // the profile's T3 didn't answer
    | "routines-paused"
    | "routines-waiting" // brought once the organization's AI account is connected
    | "routines-skipped"
    | "routines-failed"
    | "model-reset" // models, access levels and approval rules start as a new bot's
    | "account" // connect the organization's AI account
    | "old-environment"; // the profile's T3 Code is the person's own process
  count?: number;
  name?: string;
  detail?: string;
};

export type MoveBlocker =
  | "no-store"
  | "name-empty"
  | "name-long"
  | "name-taken"
  | "vault-key"
  | "vault-unreadable"
  | "rooms-unreadable"
  | "running"
  | "moved"
  | "sparse" // a bot's folder holds a file far bigger than the disk space it takes
  | "space"; // the bots' folders don't fit in the free disk space (less a margin)

export type MovePreview = {
  profile: { id: string; name: string; running: boolean; archived: boolean };
  /** The organization's name: the profile's, unless the person gave another. */
  organization: string;
  bots: Array<{ name: string; slug: string; becomes: string }>;
  rooms: Array<{ name: string; becomes: string; members: number }>;
  vault: { items: number };
  sharedMemory: boolean;
  /** Routines found in the profile's T3 Code; null when it didn't answer. */
  routines: number | null;
  size: { bytes: number; files: number; capped: boolean };
  notes: MoveNote[];
  blockers: MoveBlocker[];
};

export type MoveView = {
  profileId: string;
  profileName: string;
  /** `interrupted`: it was running when the gateway stopped. */
  state: "running" | "interrupted" | "failed" | "done" | "undone";
  step: MoveStep;
  steps: readonly MoveStep[];
  organization: { id: string | null; name: string };
  /** Why it stopped, in the owner's language. */
  error: string | null;
  /** The English behind `error`, when the gateway had no words for it. */
  errorDetail?: string;
  startedAt: string;
  finishedAt: string | null;
  counts: {
    bots: { done: number; total: number };
    rooms: { done: number; total: number };
    vault: { done: number; total: number };
    routines: { done: number; total: number };
  };
  notes: MoveNote[];
  canResume: boolean;
  canUndo: boolean;
};
