// The routines of an organization as a role that manages them sees them (`/api/organizations/<org>/routines`,
// server/role-routines.mts), for the server and the app.
import type { PausedWhy } from "./routine-authors.mts";

/** A bot a role reaches, as a page draws it. */
export type RoleBot = {
  slug: string;
  name: string;
  color: string | null;
  shape: string | null;
  material: string | null;
  avatarImage: string | null;
};
export type RoleSchedule =
  | { type: "fixed_time"; timeOfDay: string; weekdays?: number[] }
  | { type: "interval"; everyMs: number }
  | { type: "once"; runAt: string };

export type RoleRoutine = {
  id: string;
  bot: string;
  title: string;
  prompt: string;
  enabled: boolean;
  schedule: RoleSchedule;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastRunStatus: string | null;
  runCount: number;
  /** Whose rights it runs with; null: the server owner's. */
  author: { name: string; you: boolean; paused: PausedWhy | null } | null;
  /** The room it answers in; null: only its own history. */
  room: { id: string; name: string } | null;
  /** Whether the one looking may change it, run it and turn it on or off now. */
  mayChange: boolean;
  /** The server owner's, even after somebody changed it, is not somebody else's to delete. */
  mayDelete: boolean;
  /** The server owner turned it off: only they turn it on again, unless it is changed (and so becomes the person's). */
  ownerPaused: boolean;
};

export type RoleRoutinesView = {
  /** T3's clock, the one a time of day is on. */
  zone: string | null;
  routines: RoleRoutine[];
  /** The bots a new routine may be for. */
  bots: RoleBot[];
  /** The bots of the routines above, those a new one can't be for included. */
  faces: RoleBot[];
  /** How many more this organization's bots have that the role doesn't reach. */
  hidden: number;
  /** The last runs of each, as dots (`routine-history.mts` `health`). */
  health: Record<string, unknown>;
};
/** What a routine's run answered, by the run's id, beside its history. */
export type RoleRunAnswers = Record<string, string>;
export const MAX_ROUTINE_TITLE = 120;
export const MAX_ROUTINE_PROMPT = 8_000;
/** The shortest interval a role may give: each run is work the organization pays for. */
export const MIN_ROUTINE_EVERY_MS = 15 * 60_000;
