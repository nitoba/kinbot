// The apps of an organization as a role that manages connectors sees them (`GET /api/organizations/<org>/connectors`,
// server/role-connectors.mts), for the server and the app.
import type { RoleBot } from "./role-routines.mts";

export type RoleApp = {
  id: string;
  name: string;
  icon?: string;
  domain?: string;
  status: "connected" | "needs-connection" | "ready" | "unknown";
  /** The accounts it uses, by the name the app gives them. */
  accounts: string[];
  /** A sign-in of one of them ended: it has to be done again. */
  again: boolean;
};
export type RoleConnectorsView = {
  /**
   * `shared`: the organization's bots use the server owner's apps, which nobody else manages (nor is told of). `off`: nothing is set up
   * yet, which the server owner does. `silent`: it didn't answer.
   */
  state: "ready" | "shared" | "off" | "silent";
  apps: RoleApp[];
  /** The bots in reach that use these apps, and how many more do. */
  bots: RoleBot[];
  moreBots: number;
};
