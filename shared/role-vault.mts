// The logins somebody whose role has the Vault is told of (`GET /api/organizations/<org>/vault`, server/role-vault.mts), for the
// server and the app.
import type { RoleBot } from "./role-routines.mts";

export type RoleLogin = {
  id: string;
  type: "login";
  title: string;
  website: string;
  websites: string[];
  username: string;
  hints: string;
  domain: string;
  hasPassword: boolean;
  botCanRead: boolean;
  createdAt: string;
  updatedAt: string;
  /** The one asking typed the password it has now: only then is it theirs to see again, and to delete with a custom role. */
  mine: boolean;
  mayDelete: boolean;
  /** The bots in reach that may use it. */
  bots: string[];
  /** Whether bots out of reach use it too. */
  others: boolean;
};
export type RoleVaultView = {
  items: RoleLogin[];
  /** The bots in reach. */
  bots: RoleBot[];
  /** How many more items the organization's Vault has. */
  hidden: number;
};
