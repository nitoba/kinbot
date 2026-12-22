// What the private chats' tests share (organizations stage 3, front 1): two organizations with people of every role, rooms and bots,
// the chats' store with its rules, the room engine on it over a scripted T3, and the routes behind the real gate.
import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createDmRoutes } from "./dm-routes.mts";
import { ORG_A, ORG_B, request, world as baseWorld } from "./fake-gate.mts";
import { fakeRuntime } from "./fake-room-runtime.mts";
import { createGate, type GateWorld } from "./gate.mts";
import { createPrivateChatRules } from "./private-chat-rules.mts";
import { createPrivateChats, mayOpenChat } from "./private-chats.mts";
import { createPrivateMemory } from "./private-memory.mts";
import { createPrivateNotifier } from "./private-chat-push.mts";
import type { Membership, OrgRole, Principal } from "./principal.mts";
import { createAnswerStore } from "./request-answers.mts";
import { createRoomEngine } from "./room-turn.mts";
import { createRoomLive } from "./room-live.mts";
import { createRoomRequests, type Directory, type Viewer } from "./room-requests.mts";
import { createRoomReplies } from "./room-replies.mts";
import { createRooms, type Room } from "./rooms.mts";
import type { SpendDecision, TurnAttribution } from "../shared/room-people.mts";
import type { UsageEntry } from "./bot-usage.mts";
import type { Permissions } from "../shared/permissions.mts";
import { createOrgSpend } from "./org-spend.mts";
import { privateChatAttributions, roomAttributions } from "./room-author.mts";
import type { LiveTurn } from "./spend-live.mts";

export { ORG_A, ORG_B };

/** The rooms of the two organizations; `cdx` is a bot that can't be shared (Codex). */
export const ROOMS = [
  { id: "roomA1", members: [{ slug: "alpha" }, { slug: "cdx" }] },
  { id: "roomA2", members: [{ slug: "alpha2" }] },
  { id: "roomB1", members: [{ slug: "bravo" }] },
] as const;
const BOT_ORG: Record<string, string> = { alpha: ORG_A, alpha2: ORG_A, cdx: ORG_A, bravo: ORG_B };
const FACE = (slug: string) => ({ slug, name: slug.toUpperCase(), label: "", color: "gray", shape: "sphere" });

/** Everyone, by id, with the role they hold in each organization. */
/** A built-in role with its rooms, or (stage 4) a custom role's permissions, with `role: "visitor"` and no rooms. */
export type Held = Record<string, Record<string, { role: OrgRole; rooms: string[]; custom?: Permissions }>>;
export const PEOPLE: Held = {
  ana: { [ORG_A]: { role: "member", rooms: ["roomA1"] } }, // alpha, and cdx (blocked)
  bia: { [ORG_A]: { role: "member", rooms: ["roomA2"] } }, // alpha2 only
  adm: { [ORG_A]: { role: "admin", rooms: [] } }, // every bot of the organization
  vis: { [ORG_A]: { role: "visitor", rooms: ["roomA1"] } },
  carl: { [ORG_B]: { role: "member", rooms: ["roomB1"] } },
};

export const principalOf = (personId: string, held: Held = PEOPLE): Principal => ({
  kind: "person",
  personId,
  memberships: Object.entries(held[personId] ?? {}).map(([orgId, row]): Membership => ({
    orgId,
    role: row.role,
    rooms: row.rooms,
    ...(row.custom ? { roleId: "custom", roleName: "Custom", custom: row.custom } : {}),
  })),
});
export const serverOwnerPrincipal: Principal = { kind: "server-owner", personId: "server-owner" };

/** What a test may put in place of the real spend gate (one that throws, one that counts its calls). */
type SpendGateStandIn = {
  check: (attribution: TurnAttribution) => Promise<SpendDecision>;
  live?: (attribution: TurnAttribution, running: readonly LiveTurn[]) => Promise<SpendDecision>;
};

export async function privateKit({
  spendGate,
  nowMs = () => Date.now(),
}: { spendGate?: SpendGateStandIn; nowMs?: () => number } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "private-chats-"));
  const held: Held = JSON.parse(JSON.stringify(PEOPLE));
  const lived: string[] = [];
  const runtime = fakeRuntime();
  const rules = createPrivateChatRules({
    file: path.join(dir, "rules.json"),
    onChange: ({ rooms }) => void lived.push(...rooms),
  });
  const roomStore = createRooms({ file: path.join(dir, "rooms.json") });
  /** Bots the world can't share with people: Codex. */
  const blocked = new Set(["cdx"]);
  const gone = new Set<string>();
  /** A source of truth that doesn't answer now (the organizations before the first placing, no people store, the usage ledger). */
  const down = { orgs: false, people: false, ledger: false };
  /** Bots running something besides a private chat now (a room's turn, their main thread, a routine). */
  const busyElsewhere = new Set<string>();
  const worldOf = {
    orgExists: (id: string) => id === ORG_A || id === ORG_B,
    botOrg: (slug: string) => BOT_ORG[slug] ?? null,
    roomOrg: (id: string): string | null => ({ roomA1: ORG_A, roomA2: ORG_A, roomB1: ORG_B })[id] ?? null,
  };
  const chats = createPrivateChats({
    file: path.join(dir, "private-chats.json"),
    people: { ready: () => !down.people, membership: (personId, orgId) => held[personId]?.[orgId] ?? null },
    world: {
      ...worldOf,
      ready: () => !down.orgs,
      orgExists: (id) => !down.orgs && !gone.has(id) && worldOf.orgExists(id),
      rooms: async () => ROOMS.map((room) => ({ ...room, parentId: null })),
      bots: async () => Object.keys(BOT_ORG).map(FACE),
      blockers: async (slug) => (blocked.has(slug) ? ["codex"] : []),
    },
    rules,
    now: nowMs,
  });
  await chats.start();
  // The team's usage and limits (org-spend.mts), the real module over a ledger the test fills: one million input tokens cost $1.
  const ledger: UsageEntry[] = [];
  /** The rooms' turns the ledger may name (`roomTurns[roomId]`), for a room's spend next to a chat's. */
  const roomTurns: Record<string, any[]> = {};
  const spend = createOrgSpend({
    file: path.join(dir, "org-spend.json"),
    entries: async () => {
      if (down.ledger) throw new Error("the usage ledger can't be read");
      return ledger;
    },
    prices: async () => ({ priced: { input: 1, output: 5 } }),
    zone: async () => "UTC",
    sources: async () => [
      roomAttributions(
        ROOMS.map((room) => ({
          id: room.id,
          members: room.members.map((member) => ({ threadId: `th-${room.id}-${member.slug}` })),
          formerMembers: [],
          turns: roomTurns[room.id] ?? [],
        })),
        worldOf.roomOrg,
      ),
      privateChatAttributions(await chats.list()),
    ],
    rooms: async (orgId) =>
      ROOMS.filter((room) => worldOf.roomOrg(room.id) === orgId).map(({ id }) => ({ id, name: id })),
    people: (orgId) =>
      Object.entries(held)
        .filter(([, rows]) => rows[orgId])
        .map(([personId, rows]) => ({ personId, name: personId, role: rows[orgId]!.role })),
    now: nowMs,
  });
  const gateOfSpend: SpendGateStandIn & { orgOf: (roomId: string) => string | null } = {
    check: spendGate?.check ?? ((attribution) => spend.gate.check(attribution)),
    live: spendGate?.live ?? ((attribution, running) => spend.gate.live(attribution, running)),
    orgOf: worldOf.roomOrg,
  };
  const engineBots = new Map(
    Object.keys(BOT_ORG).map((slug) => [
      slug,
      { ...FACE(slug), projectId: `project-${slug}`, mainThreadId: `main-${slug}` },
    ]),
  );
  const pushed: any[] = [];
  const engine = createRoomEngine({
    rooms: chats.store,
    rpc: runtime,
    bots: async () => engineBots as never,
    defaults: async () => ({}),
    pollMs: 1,
    guestBlockers: async (slug) => (blocked.has(slug) ? ["codex"] : []),
    mayRun: (room) => chats.mayRun(room),
    mayStart: async (room) => ((await chats.closedReason(room)) ? { why: "closed" } : null),
    spend: gateOfSpend,
    notify: (payload) => {
      pushed.push(payload);
      void notifier(payload);
    },
  });
  const directory: Directory = {
    roleOf: (personId, orgId) => held[personId]?.[orgId]?.role ?? null,
    rights: (personId, orgId) => {
      const row = held[personId]?.[orgId];
      return row ? { orgId, ...row } : null;
    },
    mayOpen: (personId, chatId, orgId) => {
      const mark = chats.chatOf(chatId)?.privateChat;
      return (
        Boolean(mark && mark.orgId === orgId) && mayOpenChat(held[personId]?.[orgId] ?? null, personId, chatId, mark!)
      );
    },
    admins: (orgId) =>
      Object.entries(held)
        .filter(([, rows]) => rows[orgId]?.role === "admin" || rows[orgId]?.role === "owner")
        .map(([personId]) => personId),
  };
  const waiting: { threadId: string; requestId: string; what: string; at: string | null }[] = [];
  const responded: any[] = [];
  const answers = createAnswerStore({});
  const requests = createRoomRequests({
    rooms: () => chats.list(),
    waiting: async () => waiting,
    roomOrg: (id) => chats.chatOf(id)?.privateChat?.orgId ?? null,
    botOrg: (slug) => BOT_ORG[slug] ?? null,
    botName: (slug) => slug.toUpperCase(),
    directory,
    respond: async (threadId, requestId, input) => void responded.push({ threadId, requestId, input }),
    answers,
    approvalsToAdmins: true,
    logged: "private",
  });
  const remembered: any[] = [];
  /** Whether the person of a chat may write the memory every bot reads (a custom role: only one that manages them all). */
  const mayShare = { value: true };
  const memory = createPrivateMemory({
    mayShare: () => mayShare.value,
    file: path.join(dir, "memory.json"),
    now: nowMs,
    chats: () => chats.list(),
    othersRunning: async (slug) => busyElsewhere.has(slug),
    remember: async (slug, args, by) => {
      remembered.push({ slug, args, by });
      return { result: "saved", message: "ok" };
    },
  });
  const replies = createRoomReplies({
    rpc: runtime as never,
    faces: async () => new Map(Object.keys(BOT_ORG).map((slug) => [slug, { name: slug.toUpperCase() }])),
    mask: (value) => value,
  });
  const live = createRoomLive({
    rooms: () => chats.list(),
    replies,
    isBusy: (id) => engine.isBusy(id),
    requests: async (viewer, id) => requests.list(viewer, id),
  });
  const claimed: any[] = [];
  const sent: { status: number; body: any }[] = [];
  /** Set: the next requests come without a JSON content type (the gateway's `requireJson` refuses them, 415). */
  const notJson = { value: false };
  const world: GateWorld = {
    ...baseWorld,
    dmChat: (id) => {
      const mark = chats.chatOf(id)?.privateChat;
      return mark ? { orgId: mark.orgId, personId: mark.personId } : null;
    },
  };
  let principal: Principal = serverOwnerPrincipal;
  const gate = createGate({ resolve: async () => principal, world, log: () => {} });
  const names: Record<string, string> = { ana: "Ana Beatriz", bia: "Bia", adm: "Bruno", vis: "Vera", carl: "Carlos" };
  const viewerFor = (id: string): Viewer => ({
    personId: id,
    name: names[id] ?? id,
    serverOwner: id === "server-owner",
  });
  let bodies: unknown[] = [];
  const deleted: string[] = [];
  const routes = createDmRoutes({
    chats,
    engine,
    replies,
    faces: async () => new Map(Object.keys(BOT_ORG).map((slug) => [slug, FACE(slug)])),
    requests,
    memory,
    rules,
    claim: async (_chat, _person, requested) => {
      claimed.push(requested);
      return { attachments: [], release: async () => {} };
    },
    files: { handle: async () => false },
    spend: gateOfSpend,
    world: worldOf,
    roleOf: (personId, orgId) => held[personId]?.[orgId]?.role ?? null,
    rights: (personId, orgId) => {
      const row = held[personId]?.[orgId];
      return row ? { orgId, ...row } : null;
    },
    named: async (orgId) => ({
      bots: Object.keys(BOT_ORG)
        .filter((slug) => BOT_ORG[slug] === orgId)
        .map((slug) => ({ slug, name: slug.toUpperCase() })),
      rooms: ROOMS.filter((room) => worldOf.roomOrg(room.id) === orgId).map((room) => ({ id: room.id, name: room.id })),
    }),
    viewerOf: async () => viewerFor(principal.kind === "person" ? principal.personId : "server-owner"),
    sessionKey: () => "device",
    deleteChat: async (chat) => void deleted.push(chat.id),
    live,
    liveAccess: async (req, url) => {
      const verdict = await gate.check(req, url);
      return verdict.allow
        ? { scope: verdict.scope, viewer: viewerFor(principal.kind === "person" ? principal.personId : "server-owner") }
        : null;
    },
    roomsChanged: (ids) => void lived.push(...ids),
    send: (_res, status, body) => void sent.push({ status, body }),
    readBody: async () => bodies.shift(),
    requireJson: () => {
      if (notJson.value) throw Object.assign(new Error("content-type must be application/json"), { status: 415 });
    },
    checkOrigin: () => true,
  });

  /** One request, as `personId` (or the server owner), through the real gate and then the routes. `null`: the gate refused. */
  async function call(
    who: string | Principal,
    method: string,
    address: string,
    body?: unknown,
  ): Promise<{ status: number; body: any } | { gate: 401 | 404 }> {
    principal =
      typeof who === "string" ? (who === "server-owner" ? serverOwnerPrincipal : principalOf(who, held)) : who;
    const { req, url } = request(method, address);
    const verdict = await gate.check(req as IncomingMessage, url);
    if (!verdict.allow) return { gate: verdict.status };
    sent.length = 0;
    bodies = body === undefined ? [] : [body];
    const handled = await routes.handle(req, {} as ServerResponse, url);
    if (!handled) return { status: 0, body: null };
    return sent.at(-1) ?? { status: 0, body: null };
  }

  /** Opens the live channel as `who` and says what it was told. */
  async function openLive(
    who: string,
  ): Promise<{ gate: 401 | 404 } | { events: () => { type: string; data: any }[]; close: () => void }> {
    principal = who === "server-owner" ? serverOwnerPrincipal : principalOf(who, held);
    const { req, url } = request("GET", "/api/dm-live");
    (req as unknown as { on: () => void }).on = () => {};
    const written: string[] = [];
    const res = {
      writeHead: () => res,
      write: (chunk: unknown) => (written.push(String(chunk)), true),
      end: () => {},
      on: () => {},
      writableNeedDrain: false,
    } as unknown as ServerResponse;
    const verdict = await gate.check(req as IncomingMessage, url);
    if (!verdict.allow) return { gate: verdict.status };
    await routes.handle(req as IncomingMessage, res, url);
    return {
      events: () =>
        written
          .join("")
          .split("\n\n")
          .flatMap((block) => {
            const type = /^event: (.+)$/m.exec(block)?.[1];
            const data = /^data: (.+)$/m.exec(block)?.[1];
            return type && data ? [{ type, data: JSON.parse(data) }] : [];
          }),
      close: () => live.closeAll(),
    };
  }

  const notifier = createPrivateNotifier({
    chatOf: (id) => chats.chatOf(id),
    mayOpen: (personId, chat) => directory.mayOpen(personId, chat.id, chat.privateChat!.orgId),
    audienceOf: (event) => requests.pushAudience(event),
    botName: async (slug) => (slug ?? "").toUpperCase(),
    send: async (push, to) => void pushes.push({ push, to }),
  });
  const pushes: { push: any; to: { audience: { people: ReadonlySet<string>; owner: boolean } } }[] = [];

  return {
    dir,
    held,
    openLive,
    notifier,
    pushes,
    runtime,
    rules,
    roomStore,
    chats,
    engine,
    requests,
    memory,
    routes,
    live,
    call,
    notJson,
    pushed,
    waiting,
    responded,
    remembered,
    mayShare,
    claimed,
    deleted,
    lived,
    blocked,
    gone,
    down,
    busyElsewhere,
    answers,
    spend,
    ledger,
    roomTurns,
    /** A chat the person already has, with its thread, so a turn doesn't have to launch one. */
    async chatFor(personId: string, orgId: string, slug: string): Promise<Room> {
      const chat = await chats.create({ personId, name: names[personId] ?? personId }, orgId, slug, "");
      await chats.store.setMember(chat.id, slug, {
        threadId: `thread-${chat.id}`,
        status: "ready",
        runtimeMode: "auto",
      });
      return (await chats.get(chat.id))!;
    },
    async done() {
      live.closeAll();
      for (const chat of await chats.list()) await engine.stop(chat.id).catch(() => {});
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 });
    },
  };
}
export type PrivateKit = Awaited<ReturnType<typeof privateKit>>;
export const isGate = (answer: unknown): answer is { gate: 401 | 404 } =>
  !!answer && typeof answer === "object" && "gate" in answer;
