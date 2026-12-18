export type OrgRole = "visitor" | "member" | "admin" | "owner";
export type Membership = { orgId: string; role: OrgRole; rooms: string[] }; // rooms: room ids the person may open; admin/owner: all rooms of the org ([] means all for them)
export type Principal =
  | { kind: "server-owner"; personId: string } // the install's first account: today's behaviour, everything
  | { kind: "person"; personId: string; memberships: Membership[] } // anyone invited
  | { kind: "bot"; slug: string } // bot bearer on loopback
  | { kind: "anonymous" };
/** Resolves who a request is. Implemented by the people PR; the gate PR takes it as a dependency. */
export type PrincipalResolver = (req: import("node:http").IncomingMessage) => Promise<Principal>;
