// The routes of the pages a custom role opens in a person's app (docs/internals.md, "The pages a role opens"), and what the gatekeeper
// asks for each: the organization the path names, and the switch of the role. Kept in a file of its own, like the people's, so
// `route-classes.mts` takes its rows from here and the handlers match the same patterns. Which bots and rooms are in it is the
// handler's to say (role-reach.mts).
import type { OrgRoute } from "./route-classes.mts";

export const ROLE_ROUTINES = /^\/api\/organizations\/(org_[a-f0-9]{12})\/routines$/;
export const ROLE_ROUTINE =
  /^\/api\/organizations\/(org_[a-f0-9]{12})\/routines\/([\w:.-]{1,200})(?:\/(run|history))?$/;
export const ROLE_BOTS = /^\/api\/organizations\/(org_[a-f0-9]{12})\/bots$/;
export const ROLE_CONNECTORS = /^\/api\/organizations\/(org_[a-f0-9]{12})\/connectors$/;
export const ROLE_VAULT = /^\/api\/organizations\/(org_[a-f0-9]{12})\/vault$/;
export const ROLE_VAULT_BOTS = /^\/api\/organizations\/(org_[a-f0-9]{12})\/vault\/([\w-]{1,64})\/bots$/;
/** An organization's name, colour and logo, as `/api/organizations/<org>` is the server owner's (which also deletes it). */
export const ROLE_LOOK = /^\/api\/organizations\/(org_[a-f0-9]{12})\/look$/;
export const ROLE_LOOK_LOGO = /^\/api\/organizations\/(org_[a-f0-9]{12})\/look\/logo$/;

const inOrg = { of: "org", from: "path" } as const;
export const ROLE_ROUTES: ReadonlyArray<readonly [RegExp, OrgRoute]> = [
  [ROLE_ROUTINES, { action: "routines.manage", about: inOrg }],
  [ROLE_ROUTINE, { action: "routines.manage", about: inOrg }],
  [ROLE_BOTS, { action: "bot.list", about: inOrg }],
  [ROLE_CONNECTORS, { action: "connectors.manage", about: inOrg }],
  [ROLE_VAULT, { action: "vault.manage", about: inOrg }],
  [ROLE_VAULT_BOTS, { action: "vault.manage", about: inOrg }],
  [ROLE_LOOK, { action: "organization.look", about: inOrg }],
  [ROLE_LOOK_LOGO, { action: "organization.look", about: inOrg }],
];
