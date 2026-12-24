// What the tests of the pages a role opens share: two organizations with bots and rooms, people of each kind of role, and one door
// that asks the real gatekeeper before the handler, as the gateway does. What a person holds is a table the test changes.
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { installActionLog, type ActionLog, type LogEvent } from "./action-log.mts";
import { createGate } from "./gate.mts";
import type { Membership, Principal } from "./principal.mts";
import { createRoleReach, type ReachBot, type ReachRoom } from "./role-reach.mts";
import { noPermissions, type Permissions } from "../shared/permissions.mts";

export const ORG_A = "org_aaaaaaaaaaaa";
export const ORG_B = "org_bbbbbbbbbbbb";
type Handler = { handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<unknown> };
export type RoleAnswer = { status: number; body: any; gate: boolean; text: string };

/** A custom role's permissions: `org` switches by name, and the scopes given. */
export function permits(
  org: ReadonlyArray<keyof Permissions["org"]>,
  { rooms = {}, bots = {} }: { rooms?: Partial<Permissions["rooms"]>; bots?: Partial<Permissions["bots"]> } = {},
): Permissions {
  const all = noPermissions();
  Object.assign(all.rooms, rooms);
  Object.assign(all.bots, bots);
  for (const key of org) all.org[key] = true;
  return all;
}

export function roleKit() {
  const bots: ReachBot[] = [
    { slug: "fin", name: "Fin", color: "teal", projectId: "p-fin", mainThreadId: "main-fin" },
    { slug: "ops", name: "Ops", color: "blue", projectId: "p-ops", mainThreadId: "main-ops" },
    { slug: "far", name: "Far Secret", color: "red", projectId: "p-far", mainThreadId: "main-far" },
    { slug: "bee", name: "Bee Secret", color: "red", projectId: "p-bee", mainThreadId: "main-bee" },
  ];
  const botOrg: Record<string, string> = { fin: ORG_A, ops: ORG_A, far: ORG_A, bee: ORG_B };
  const rooms: ReachRoom[] = [
    { id: "r-fin", name: "Financeiro", members: [{ slug: "fin", threadId: "room-fin" }] },
    { id: "r-ops", name: "Operações", members: [{ slug: "ops", threadId: "room-ops" }] },
    { id: "r-far", name: "Sala Longe", members: [{ slug: "far", threadId: "room-far" }] },
    { id: "r-bee", name: "Sala Bee", members: [{ slug: "bee", threadId: "room-bee" }] },
  ];
  const roomOrg: Record<string, string> = { "r-fin": ORG_A, "r-ops": ORG_A, "r-far": ORG_A, "r-bee": ORG_B };
  /** What each person holds. `ana` and `bia` have custom roles the test sets; `carl` is of the other organization. */
  const held: Record<string, Membership[]> = {
    adm: [{ orgId: ORG_A, role: "admin", rooms: [] }],
    own: [{ orgId: ORG_A, role: "owner", rooms: [] }],
    mem: [{ orgId: ORG_A, role: "member", rooms: ["r-fin"] }],
    vis: [{ orgId: ORG_A, role: "visitor", rooms: ["r-fin"] }],
    carl: [{ orgId: ORG_B, role: "admin", rooms: [] }],
  };
  /** Gives somebody a custom role; null takes them out of the organization. */
  const give = (who: string, custom: Permissions | null, orgId = ORG_A) => {
    held[who] = custom ? [{ orgId, role: "visitor", rooms: [], custom, roleName: `Role of ${who}` }] : [];
  };
  const rights = (personId: string, orgId: string) => held[personId]?.find((one) => one.orgId === orgId) ?? null;
  const reach = createRoleReach({
    rights,
    bots: async () => bots,
    rooms: async () => rooms,
    botOrg: (slug) => botOrg[slug] ?? null,
    roomOrg: (id) => roomOrg[id] ?? null,
  });
  const world = {
    orgExists: (id: string): boolean => id === ORG_A || id === ORG_B,
    botOrg: (slug: string) => botOrg[slug] ?? null,
    roomOrg: (id: string) => roomOrg[id] ?? null,
    projectOrg: () => null,
    threadOrg: () => null,
    vaultItemOrg: (_id: string): string | null => null,
    ownsExecutor: () => true,
    botRooms: (slug: string) =>
      rooms.filter((room) => room.members.some((one) => one.slug === slug)).map(({ id }) => id),
  };
  const asking = new WeakMap<IncomingMessage, Principal>();
  const gate = createGate({
    resolve: async (req) => asking.get(req) ?? { kind: "anonymous" },
    world,
    log: () => {},
  });
  const logged: LogEvent[] = [];
  installActionLog({ record: (event: LogEvent) => void logged.push(event) } as unknown as ActionLog);

  /** One request, by `who`: a person's name above, `server-owner`, `nobody`, or `bot:<slug>`. */
  async function call(
    handler: Handler,
    who: string,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<RoleAnswer> {
    const text = body === undefined ? "" : JSON.stringify(body);
    const req = Object.assign(Readable.from(text ? [Buffer.from(text)] : []), {
      method,
      url: path,
      headers: text ? { "content-type": "application/json", "content-length": String(text.length) } : {},
    }) as unknown as IncomingMessage;
    const principal: Principal =
      who === "server-owner"
        ? { kind: "server-owner", personId: "owner" }
        : who === "nobody"
          ? { kind: "anonymous" }
          : who.startsWith("bot:")
            ? { kind: "bot", slug: who.slice(4) }
            : { kind: "person", personId: who, memberships: held[who] ?? [] };
    asking.set(req, principal);
    const url = new URL(path, "http://x");
    const verdict = await gate.check(req, url);
    if (!verdict.allow) return { status: verdict.status, body: null, gate: true, text: "" };
    const answer: RoleAnswer = { status: 0, body: null, gate: false, text: "" };
    const res = {
      setHeader() {},
      writeHead(status: number) {
        answer.status = status;
        return res;
      },
      end(said?: string) {
        answer.text = said ?? "";
        answer.body = said ? JSON.parse(said) : null;
      },
    } as unknown as ServerResponse;
    if (!(await handler.handle(req, res, url))) answer.status = 404;
    return answer;
  }
  const http = {
    send: (res: ServerResponse, status: number, body: unknown, headers: OutgoingHttpHeaders = {}) => {
      res.writeHead(status, headers);
      res.end(JSON.stringify(body));
    },
    readBody: async (req: IncomingMessage) => {
      let text = "";
      for await (const chunk of req) text += chunk;
      return text ? JSON.parse(text) : {};
    },
    requireJson: (req: IncomingMessage) => {
      if (!req.headers["content-type"]?.startsWith("application/json"))
        throw Object.assign(new Error("json"), { status: 415 });
    },
  };
  return { bots, botOrg, rooms, roomOrg, held, give, rights, reach, world, gate, logged, call, http };
}
export type RoleKit = ReturnType<typeof roleKit>;
