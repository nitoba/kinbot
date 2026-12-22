import type { Permissions } from "../shared/permissions.mts";

export type OrgRole = "visitor" | "member" | "admin" | "owner";
/**
 * A person's place in an organization. A built-in role: `role`, and for a visitor or member `rooms` (the ids they may open;
 * an admin or owner opens every room, and keeps none). A custom role (stage 4): `roleId`, `roleName` and `custom`, its
 * permissions; `role` is then `visitor` and `rooms` empty, so anything that only reads the built-in role refuses them.
 */
export type Membership = {
  orgId: string;
  role: OrgRole;
  rooms: string[];
  roleId?: string;
  roleName?: string;
  custom?: Permissions;
};
export type Principal =
  | { kind: "server-owner"; personId: string } // the install's first account: today's behaviour, everything
  | { kind: "person"; personId: string; memberships: Membership[] } // anyone invited
  | { kind: "bot"; slug: string } // bot bearer on loopback
  | { kind: "anonymous" };
/** Resolves who a request is. Implemented by the people PR; the gate PR takes it as a dependency. */
export type PrincipalResolver = (req: import("node:http").IncomingMessage) => Promise<Principal>;
