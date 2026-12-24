// The apps of an organization, for whoever's role has "Connectors" (docs/internals.md, "The pages a role opens"):
//   GET /api/organizations/<org>/connectors -> RoleConnectorsView
// Connecting, signing in again and taking an account away go through the routes the owner's page uses (`/api/executor/*`), which the
// gatekeeper opens only for an organization with an Executor of its own; what they tell and take from a person is narrowed here:
//   - an account that isn't in use isn't told, and can't be put to use: it is one somebody else signed in to. A person signs in.
//   - the first app of an Executor starts limited for every bot: with no limit is the server owner's to give.
//   - the bots a new app would limit are named only when the role reaches them.
// Never: Executor's address and token, the tools' answers, what is in an app, and which apps the server owner's own Executor has.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { ExecutorAccount, ExecutorApp } from "./executor-client.mts";
import { gatePrincipalOf, MORE_ACCESS_REFUSED } from "./gate.mts";
import { can } from "./permission-check.mts";
import type { RoleReach } from "./role-reach.mts";
import { ROLE_CONNECTORS } from "./role-route-classes.mts";
import { roleBot } from "./role-routines.mts";
import type { RoleApp, RoleConnectorsView } from "../shared/role-connectors.mts";

const linkedOnly = (accounts: readonly ExecutorAccount[]) => accounts.filter((account) => account.linked);
/** An app as somebody who isn't the server's owner is told it. */
export const appForPeople = (app: ExecutorApp): ExecutorApp => ({
  ...app,
  requirements: app.requirements.map((one) => ({ ...one, accounts: linkedOnly(one.accounts) })),
});

/** Why a person's request about an app's account is refused, or null. `account`: the one it names, if any. */
export function accountRefusal(app: ExecutorApp, input: unknown, connecting: boolean) {
  const { requirement, scope, account, linked } = (input ?? {}) as Record<string, unknown>;
  if (connecting && account === undefined) return null; // signing in to a new one
  const inUse = app.requirements
    .filter((one) => one.id === requirement && one.scope === scope)
    .some((one) => linkedOnly(one.accounts).some(({ id }) => id === account));
  // Told as not there: an account somebody else signed in to is not this person's to know of.
  if (!inUse) return { status: 404, body: { error: "This account isn't in use here. Sign in to add one." } };
  return !connecting && linked === true ? { status: 403, body: MORE_ACCESS_REFUSED } : null;
}

const roleApp = (app: ExecutorApp): RoleApp => {
  const accounts = app.requirements.flatMap((one) => linkedOnly(one.accounts));
  return {
    id: app.id,
    name: app.name,
    ...(app.icon ? { icon: app.icon } : {}),
    ...(app.domain ? { domain: app.domain } : {}),
    status: app.status,
    accounts: [...new Set(accounts.map(({ name }) => name))],
    again: accounts.some(({ signIn }) => signIn === "reconnect"),
  };
};

export type RoleConnectorsDeps = {
  reach: RoleReach;
  /** Whether the organization has an Executor of its own. */
  own: (orgId: string) => boolean;
  /** Its apps; null when it has none set up. Throws when it doesn't answer. */
  apps: (orgId: string) => Promise<ExecutorApp[] | null>;
  /** Whether a bot uses Executor at all. */
  uses: (slug: string) => boolean;
  mask: <T>(value: T) => T;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
};

export function createRoleConnectors(deps: RoleConnectorsDeps) {
  async function view(personId: string, orgId: string): Promise<RoleConnectorsView | null> {
    const found = deps.own(orgId) ? await deps.apps(orgId).catch(() => "silent" as const) : "shared";
    const reach = await deps.reach(personId, orgId);
    if (!reach || !can(reach.held, "org.connectors")) return null;
    if (found === "shared" || found === null || found === "silent")
      return { state: found ?? "off", apps: [], bots: [], moreBots: 0 };
    const using = reach.orgBots.filter((bot) => deps.uses(bot.slug));
    const mine = using.filter((bot) => reach.bots.includes(bot));
    return deps.mask({
      state: "ready",
      apps: found.map(roleApp),
      bots: mine.map(roleBot),
      moreBots: using.length - mine.length,
    });
  }
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      const match = ROLE_CONNECTORS.exec(url.pathname);
      if (!match) return false;
      const reply = (status: number, body: unknown) => (
        deps.send(res, status, body, { "cache-control": "no-store" }),
        true
      );
      const principal = gatePrincipalOf(req);
      const found = principal?.kind === "person" ? await view(principal.personId, match[1]!) : null;
      if (!found) return reply(404, { error: "not found" });
      return req.method === "GET" ? reply(200, found) : reply(405, { error: "Use GET" });
    },
    /** Of these bots' names, the ones a person's role reaches in the organization. */
    async named(req: IncomingMessage, orgId: string | null, names: readonly string[]): Promise<string[]> {
      const principal = gatePrincipalOf(req);
      if (principal?.kind !== "person" || !orgId) return [...names];
      const reach = await deps.reach(principal.personId, orgId);
      return names.filter((name) => reach?.bots.some((bot) => bot.name === name));
    },
  };
}
