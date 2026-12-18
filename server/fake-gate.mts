// Fake principals, a fake registry and fake requests for the gatekeeper's tests (gate*.test.mts). Nothing here opens a socket
// or a file: the gate reads only a request's method, headers and URL.
import type { IncomingMessage } from "node:http";
import { createGate, type GateWorld } from "./gate.mts";
import type { Membership, OrgRole, Principal } from "./principal.mts";

export const ORG_A = "org_aaaaaaaaaaaa";
export const ORG_B = "org_bbbbbbbbbbbb";

/** Two organizations, each with a bot, rooms, a vault item, a project and a conversation. */
export const world: GateWorld = {
  orgExists: (id) => id === ORG_A || id === ORG_B,
  botOrg: (slug) => ({ alpha: ORG_A, alpha2: ORG_A, bravo: ORG_B })[slug] ?? null,
  roomOrg: (id) => ({ roomA1: ORG_A, roomA2: ORG_A, roomB1: ORG_B })[id] ?? null,
  projectOrg: (id) => ({ projA: ORG_A, projB: ORG_B })[id] ?? null,
  threadOrg: (id) => ({ "thread:a": ORG_A, "thread:b": ORG_B })[decodeURIComponent(id)] ?? null,
  vaultItemOrg: (id) => ({ vaultA: ORG_A, vaultB: ORG_B })[id] ?? null,
  ownsExecutor: (id) => id === ORG_A || id === ORG_B,
};

export const serverOwner: Principal = { kind: "server-owner", personId: "owner" };
export const anonymous: Principal = { kind: "anonymous" };
export const bot: Principal = { kind: "bot", slug: "alpha" };

export const person = (...memberships: Membership[]): Principal => ({ kind: "person", personId: "p1", memberships });
export const membership = (orgId: string, role: OrgRole, rooms: string[] = []): Membership => ({ orgId, role, rooms });

/** A request as the gate reads it: method, address and headers. */
export function request(
  method: string,
  address: string,
  headers: Record<string, string> = {},
): { req: IncomingMessage; url: URL } {
  return {
    req: { method, url: address, headers } as unknown as IncomingMessage,
    url: new URL(address, "http://x"),
  };
}

/** A gate whose every request is made by `principal`, and what it logged. */
export function gateFor(principal: Principal, over: { world?: GateWorld; now?: () => number } = {}) {
  const lines: string[] = [];
  const gate = createGate({
    resolve: async () => principal,
    world: over.world ?? world,
    log: (line) => lines.push(line),
    now: over.now,
  });
  return {
    lines,
    /** The verdict for one request. */
    async ask(method: string, address: string, headers: Record<string, string> = {}) {
      const { req, url } = request(method, address, headers);
      return gate.check(req, url);
    },
  };
}

/** A request the gate has decided for `principal`: what a handler behind the gate is handed (`gateScopeOf`, `gatePrincipalOf`). */
export async function gated(
  principal: Principal,
  method: string,
  address: string,
  { headers = {}, world: over }: { headers?: Record<string, string>; world?: GateWorld } = {},
) {
  const { req, url } = request(method, address, headers);
  const gate = createGate({ resolve: async () => principal, world: over ?? world, log: () => {} });
  return { req, url, verdict: await gate.check(req, url) };
}
