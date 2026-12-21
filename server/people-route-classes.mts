// The routes of people, roles and invites, and who each is for (organizations stage 2): `org`, with the action the
// gatekeeper asks of the person's role in the organization the path names (people-rules.mts `PEOPLE_ACTIONS`), or `public` for
// what is guarded by a secret in the request (an invite's, a password link's). route-classes.mts takes its rows from here;
// a row's key is the literal as the route's code writes it (route-classes.test.mts reads them from the code).
import type { PeopleAction } from "./people-rules.mts";

export type PeopleRoute = {
  pattern: string | RegExp;
  class: "org" | "public";
  /** By method, for an `org` row: what the role has to be allowed to do. */
  actions?: Partial<Record<"GET" | "POST" | "PATCH" | "PUT" | "DELETE", PeopleAction>>;
};

export const PEOPLE_ROUTES: readonly PeopleRoute[] = [
  { pattern: /^\/api\/organizations\/(org_[a-f0-9]{12})\/people$/, class: "org", actions: { GET: "people.read" } },
  {
    pattern: /^\/api\/organizations\/(org_[a-f0-9]{12})\/people\/([0-9a-f-]{36})$/,
    class: "org",
    actions: { PATCH: "people.change", DELETE: "people.remove" },
  },
  {
    pattern: /^\/api\/organizations\/(org_[a-f0-9]{12})\/people\/([0-9a-f-]{36})\/password-link$/,
    class: "org",
    actions: { POST: "people.reset" },
  },
  {
    pattern: /^\/api\/organizations\/(org_[a-f0-9]{12})\/leave$/,
    class: "org",
    actions: { POST: "organization.leave" },
  },
  {
    pattern: /^\/api\/organizations\/(org_[a-f0-9]{12})\/invites$/,
    class: "org",
    actions: { GET: "invite.read", POST: "invite.create" },
  },
  {
    pattern: /^\/api\/organizations\/(org_[a-f0-9]{12})\/invites\/([0-9a-f-]{36})$/,
    class: "org",
    actions: { DELETE: "invite.cancel" },
  },
  {
    pattern: /^\/api\/organizations\/(org_[a-f0-9]{12})\/invites\/([0-9a-f-]{36})\/renew$/,
    class: "org",
    actions: { POST: "invite.renew" },
  },
  {
    pattern: /^\/api\/organizations\/(org_[a-f0-9]{12})\/invite-reach$/,
    class: "org",
    actions: { GET: "invite.reach" },
  },
  {
    pattern: /^\/api\/organizations\/(org_[a-f0-9]{12})\/roles$/,
    class: "org",
    actions: { GET: "roles.read", POST: "roles.change" },
  },
  {
    pattern: /^\/api\/organizations\/(org_[a-f0-9]{12})\/roles\/([0-9a-f-]{36})$/,
    class: "org",
    actions: { PATCH: "roles.change", DELETE: "roles.change" },
  },
  {
    pattern: /^\/api\/organizations\/(org_[a-f0-9]{12})\/usage$/,
    class: "org",
    actions: { GET: "usage.read" },
  },
  {
    pattern: /^\/api\/organizations\/(org_[a-f0-9]{12})\/usage\/limits$/,
    class: "org",
    actions: { PUT: "usage.limits" },
  },
  {
    pattern: /^\/api\/organizations\/(org_[a-f0-9]{12})\/log$/,
    class: "org",
    actions: { GET: "log.read" },
  },
  // Guarded by the invite's secret, which the request carries (a header for the info, the body for the accept).
  { pattern: "/api/invites/info", class: "public" },
  { pattern: "/api/invites/accept", class: "public" },
];

/**
 * The action the gatekeeper asks of a person's role for a request to one of these routes, or null for a path that isn't one
 * of them (or a method it doesn't answer).
 */
export function peopleAction(method: string, pathname: string): PeopleAction | null {
  for (const route of PEOPLE_ROUTES) {
    const matches = typeof route.pattern === "string" ? route.pattern === pathname : route.pattern.test(pathname);
    if (matches) return route.actions?.[method.toUpperCase() as keyof NonNullable<PeopleRoute["actions"]>] ?? null;
  }
  return null;
}
