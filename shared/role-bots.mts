// The bots a role manages (`GET /api/organizations/<org>/bots`, server/role-bots.mts), for the server and the app.
import type { AccessLevel } from "./access-level.mts";
import type { RoleBot } from "./role-routines.mts";

export type ManagedBot = RoleBot & {
  /** What it does, in the words under its name. */
  label: string;
  /** Its own level; null when it follows the one of every bot. */
  accessLevel: AccessLevel | null;
  /** How much the server's owner lets it do before it asks: nobody else has it ask less. */
  ownersLevel: AccessLevel;
  /** The rooms it is in that the role reads, by name. */
  rooms: string[];
  /** The Main Bot is the whole server's: nobody else deletes it. */
  primary: boolean;
  mayDelete: boolean;
};
export type RoleBotsView = {
  bots: ManagedBot[];
  /** The level a bot with none of its own has. */
  defaultLevel: AccessLevel;
  /** How many more this organization has that the role doesn't manage. */
  hidden: number;
};
