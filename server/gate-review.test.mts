// (#306, stage 2.1) The holes the gate's security review found, each kept closed: a list handler that answered every
// organization's chats, a bot's fields only the server's owner may change, the owner's Executor reached through a shared
// one, a person's event stream told of every room, and a conversation a forged claim gave to another organization.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { test } from "node:test";
import { createChatLinksRoutes, createChatLinksStore } from "./chat-links.mts";
import { createChatTitles, createChatTitlesRoutes } from "./chat-titles.mts";
import { ORG_A, ORG_B, gateFor, gated, membership, person, serverOwner, world } from "./fake-gate.mts";
import { chatsInScope, gateScopeOf, personRoomEvents, threadClaimsOf, threadOrgIn, type GateScope } from "./gate.mts";
import type { Principal } from "./principal.mts";
import { createBotRoutes } from "./routes/bots.mts";
import { tmpdir } from "node:os";

const adminA = person(membership(ORG_A, "admin"));
const folder = () => mkdtempSync(path.join(tmpdir(), "kinbot-gate-review-"));

/** Org A's bots talk in thread:a and thread:a2, org B's in thread:b; room roomB1 (org B) answers in thread:room-b. */
const claims = threadClaimsOf({
  bots: [
    { slug: "alpha", mainThreadId: "thread:a" },
    { slug: "alpha2", mainThreadId: "thread:a2" },
    { slug: "bravo", mainThreadId: "thread:b" },
  ],
  rooms: [{ id: "roomB1", members: [{ threadId: "thread:room-b" }] }],
  botOrg: (slug) => world.botOrg(slug) as string | null,
  roomOrg: (id) => world.roomOrg(id) as string | null,
});
const visible = async (req: IncomingMessage) => {
  const scope = gateScopeOf(req);
  return scope ? chatsInScope(scope, claims) : null;
};

/** What a route handler answered. */
function answer() {
  const said: { status?: number; body?: any } = {};
  return {
    said,
    send: (_res: ServerResponse, status: number, body: unknown) => Object.assign(said, { status, body }),
  };
}

test("an admin of A lists only A's chat titles; the server's owner still lists every one", async () => {
  const store = createChatTitles({ file: path.join(folder(), "chat-titles.json") });
  for (const id of ["thread:a", "thread:b", "thread:room-b", "thread:nobody"]) await store.set(id, "hand");
  const ask = async (principal: Principal) => {
    const { req, url, verdict } = await gated(principal, "GET", "/api/chat-titles");
    assert.ok(verdict.allow);
    const { said, send } = answer();
    const routes = createChatTitlesRoutes({
      store,
      send,
      readBody: async () => ({}),
      requireJson: () => {},
      checkOrigin: () => true,
      visible,
    });
    await routes.handle(req, {} as ServerResponse, url);
    return Object.keys(said.body.titles).toSorted();
  };
  assert.deepEqual(await ask(adminA), ["thread:a"]);
  assert.deepEqual(await ask(serverOwner), ["thread:a", "thread:b", "thread:nobody", "thread:room-b"]);
  // A list of chats is an admin's: a member of A is refused before any handler.
  assert.equal(
    (await gateFor(person(membership(ORG_A, "member", ["roomA1"]))).ask("GET", "/api/chat-titles")).allow,
    false,
  );
});

test("an admin of A lists only links between A's chats", async () => {
  const store = createChatLinksStore({ file: path.join(folder(), "chat-links.json") });
  await store.link({ from: "thread:a", to: "thread:b" }); // half B's: not A's to see
  await store.link({ from: "thread:room-b", to: "thread:a" });
  await store.link({ from: "thread:a2", to: "thread:a" });
  const ask = async (principal: Principal) => {
    const { req, url, verdict } = await gated(principal, "GET", "/api/chat-links?thread=thread:a");
    assert.ok(verdict.allow);
    const { said, send } = answer();
    const routes = createChatLinksRoutes({
      store,
      send,
      readBody: async () => ({}),
      requireJson: () => {},
      checkOrigin: () => true,
      visible,
    });
    await routes.handle(req, {} as ServerResponse, url);
    return said.body.links;
  };
  assert.deepEqual(await ask(adminA), { "thread:a2": "thread:a" });
  assert.deepEqual(await ask(serverOwner), {
    "thread:a": "thread:b",
    "thread:room-b": "thread:a",
    "thread:a2": "thread:a",
  });
});

test("a conversation two bots or rooms claim is nobody's: a forged main conversation never opens another organization's", async () => {
  assert.equal(threadOrgIn(claims, "thread:room-b"), ORG_B);
  assert.equal(threadOrgIn(claims, "thread%3Aa"), ORG_A);
  assert.equal(threadOrgIn(claims, "thread:nobody"), null);
  // alpha (org A) says its main conversation is the thread org B's room answers in.
  const forged = threadClaimsOf({
    bots: [{ slug: "alpha", mainThreadId: "thread:room-b" }],
    rooms: [{ id: "roomB1", members: [{ threadId: "thread:room-b" }] }],
    botOrg: (slug) => world.botOrg(slug) as string | null,
    roomOrg: (id) => world.roomOrg(id) as string | null,
  });
  assert.equal(threadOrgIn(forged, "thread:room-b"), null);
  const who = gateFor(adminA, { world: { ...world, threadOrg: (id) => threadOrgIn(forged, id) } });
  assert.equal((await who.ask("GET", "/api/thread-meta?thread=thread:room-b")).allow, false);
  assert.equal((await who.ask("POST", "/api/access/threads/thread:room-b/ensure")).allow, false);
  // Two bots of one organization claiming one conversation is wrong all the same.
  const twice = threadClaimsOf({
    bots: [
      { slug: "alpha", mainThreadId: "thread:x" },
      { slug: "alpha2", mainThreadId: "thread:x" },
    ],
    rooms: [],
    botOrg: (slug) => world.botOrg(slug) as string | null,
    roomOrg: () => null,
  });
  assert.equal(threadOrgIn(twice, "thread:x"), null);
});

/** `PUT /api/bots/alpha` (or DELETE) as `principal`, with a bot registry that records what it was asked to save. */
async function changeBot(principal: Principal, method: "PUT" | "DELETE", patch: unknown = {}, primary = false) {
  const saved: unknown[] = [];
  const removed: string[] = [];
  const { req, url, verdict } = await gated(principal, method, "/api/bots/alpha");
  assert.ok(verdict.allow);
  const { said, send } = answer();
  const bot = { slug: "alpha", name: "Alpha", primary };
  const routes = createBotRoutes({
    appDir: folder(),
    getBot: async () => bot,
    saveBot: async (_slug: string, value: unknown) => (saved.push(value), bot),
    removeBot: async (slug: string) => (removed.push(slug), []),
    events: { emit: () => {} },
    send,
    readBody: async () => patch,
    requireJson: () => {},
    codingWorkPatch: (value: unknown) => value,
  } as unknown as Parameters<typeof createBotRoutes>[0]);
  assert.equal(await routes.handle(req, {} as ServerResponse, url), true);
  return { said, saved, removed };
}

test("an admin changes how a bot looks and behaves, never what only the server's owner may", async () => {
  for (const patch of [
    { mainThreadId: "thread:room-b" },
    { projectId: "projB" },
    { primary: true },
    { creator: true },
    { environmentId: "e1" },
    { activeEnvironmentId: "e1" },
    { model: { instanceId: "codex", model: "x" } },
    { name: "Alpha", brief: "anything a bot.json holds" },
  ]) {
    const { said, saved } = await changeBot(adminA, "PUT", patch);
    assert.equal(said.status, 400, JSON.stringify(patch));
    assert.equal(said.body.code, "bot-field-not-yours");
    assert.deepEqual(saved, [], JSON.stringify(patch));
  }
  const kept = await changeBot(adminA, "PUT", { name: "Alfa", color: "#fff", pinned: true, executorApproval: "ask" });
  assert.equal(kept.said.status, 200);
  assert.deepEqual(kept.saved, [{ name: "Alfa", color: "#fff", pinned: true, executorApproval: "ask" }]);
  // The server's owner changes what they changed before.
  const owner = await changeBot(serverOwner, "PUT", { creator: true });
  assert.equal(owner.said.status, 200);
  assert.deepEqual(owner.saved, [{ creator: true }]);
});

test("only the server's owner deletes the Main Bot", async () => {
  const refused = await changeBot(adminA, "DELETE", undefined, true);
  assert.equal(refused.said.status, 400);
  assert.deepEqual(refused.removed, []);
  assert.deepEqual((await changeBot(adminA, "DELETE", undefined, false)).removed, ["alpha"]);
  assert.deepEqual((await changeBot(serverOwner, "DELETE", undefined, true)).removed, ["alpha"]);
});

test("an organization that uses the server owner's Executor doesn't open it to its admins", async () => {
  const shared = { ...world, ownsExecutor: (id: string) => id === ORG_B }; // A uses the first organization's
  const tab = { "x-kinbot-organization": ORG_A };
  const who = gateFor(adminA, { world: shared });
  for (const [method, address] of [
    ["GET", "/api/executor"],
    ["GET", "/api/executor/catalog"],
    ["POST", "/api/executor/install"],
    ["POST", "/api/executor/resolve-link"],
    ["GET", "/api/executor/apps/github"],
    ["GET", "/api/executor/connections/c1"],
  ] as const) {
    const verdict = await who.ask(method, address, tab);
    assert.ok(!verdict.allow && verdict.status === 404, `${method} ${address}`);
  }
  assert.equal(
    (
      await gateFor(person(membership(ORG_B, "admin")), { world: shared }).ask("GET", "/api/executor", {
        "x-kinbot-organization": ORG_B,
      })
    ).allow,
    true,
  );
  assert.equal((await gateFor(serverOwner, { world: shared }).ask("GET", "/api/executor", tab)).allow, true);
});

test("a person's event stream hears of a room only when one they may open changed", async () => {
  const { req } = await gated(person(membership(ORG_A, "member", ["roomA1"])), "GET", "/api/events");
  const scope = gateScopeOf(req) as GateScope;
  let all = [
    { id: "roomA1", title: "one" },
    { id: "roomA2", title: "two" },
    { id: "roomB1", title: "three" },
  ];
  const hears = await personRoomEvents(scope, async () => all);
  const change = (id: string) =>
    (all = all.map((room) => (room.id === id ? { ...room, title: `${room.title}!` } : room)));
  change("roomB1");
  assert.equal(await hears("rooms"), false, "another organization's room");
  change("roomA2");
  assert.equal(await hears("rooms"), false, "a room of A the member wasn't given");
  change("roomA1");
  assert.equal(await hears("rooms"), true);
  assert.equal(await hears("rooms"), false, "nothing changed since");
  assert.equal(await hears("bots"), false);
});
