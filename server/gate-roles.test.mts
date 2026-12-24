// (organizations stage 4) The gatekeeper with custom roles: the built-in roles answer as their rank did, a custom role is held
// to its permissions and to the rooms and bots its scope names, on every kind of thing a request can name.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chatsInScope, threadBotsOf, threadRoomsOf, type GateWorld } from "./gate.mts";
import { gated, gateFor, membership, ORG_A, ORG_B, person, serverOwner, world } from "./fake-gate.mts";
import { can } from "./permission-check.mts";
import { ACTION_PERMISSION, ACTION_ROLE, roleRank, type OrgAction } from "./route-classes.mts";
import type { Membership } from "./principal.mts";
import { builtInPermissions, noPermissions, parsePermissions, type Permissions } from "../shared/permissions.mts";

const custom = (change: (permissions: Permissions) => void, orgId = ORG_A): Membership => {
  const permissions = noPermissions();
  change(permissions);
  return { orgId, role: "visitor", rooms: [], roleId: "r", roleName: "Custom", custom: permissions };
};

/** roomD1 is a discussion of roomA1. alpha is in roomA1, alpha2 in roomA2. */
const custumWorld: GateWorld = {
  ...world,
  roomOrg: (id) => (id === "roomD1" ? ORG_A : world.roomOrg(id)),
  roomParent: (id) => (id === "roomD1" ? "roomA1" : null),
  botRooms: (slug) => ({ alpha: ["roomA1"], alpha2: ["roomA2"] })[slug] ?? [],
  threadBot: (id) => ({ "thread:a": "alpha" })[decodeURIComponent(id)] ?? null,
  dmChat: (id) => ({ orgId: ORG_A, personId: id === "dm_0000000001" ? "p1" : "p2" }),
};

const allowed = async (held: Membership, method: string, address: string, headers: Record<string, string> = {}) =>
  (await gateFor(person(held), { world: custumWorld }).ask(method, address, headers)).allow;

test("for the four built-in roles, the permission of each action says what the role's rank said", () => {
  for (const role of ["visitor", "member", "admin", "owner"] as const)
    for (const [action, least] of Object.entries(ACTION_ROLE) as [OrgAction, keyof typeof ACTION_ROLE | string][]) {
      const needs = ACTION_PERMISSION[action];
      const byPermission = needs === null || needs.some((perm) => can({ role, rooms: [] }, perm));
      assert.equal(byPermission, roleRank(role) >= roleRank(least as never), `${role} ${action}`);
    }
});

test("a custom role reads, posts and answers only where its scope says, a discussion with its channel", async () => {
  const held = custom((p) => {
    p.rooms = { read: { only: ["roomA1", "roomA2"] }, post: { only: ["roomA1"] }, approve: null };
  });
  assert.equal(await allowed(held, "GET", "/api/rooms/roomA1"), true);
  assert.equal(await allowed(held, "GET", "/api/rooms/roomA2"), true);
  assert.equal(await allowed(held, "GET", "/api/rooms/roomD1"), true);
  assert.equal(await allowed(held, "GET", "/api/rooms/roomB1"), false);
  assert.equal(await allowed(held, "POST", "/api/rooms/roomA1/messages"), true);
  assert.equal(await allowed(held, "POST", "/api/rooms/roomD1/messages"), true);
  assert.equal(await allowed(held, "POST", "/api/rooms/roomA2/messages"), false);
  assert.equal(await allowed(held, "POST", `/api/rooms/roomA1/files`), true);
  assert.equal(await allowed(held, "POST", `/api/rooms/roomA2/files`), false);
  assert.equal(await allowed(held, "GET", `/api/rooms/roomA2/files/${"a".repeat(32)}`), true);
  assert.equal(await allowed(held, "POST", "/api/rooms/roomA2/requests/r1/answer"), false);
  assert.equal(await allowed(held, "PATCH", "/api/rooms/roomA1"), false);
  assert.equal(await allowed(held, "DELETE", "/api/rooms/roomA1"), false);
  // The list is filtered by the same scope.
  const { verdict } = await gated(person(held), "GET", "/api/rooms", { world: custumWorld });
  assert.ok(verdict.allow && verdict.scope);
  assert.equal(await verdict.scope.mayOpenRoom({ id: "roomA2" }), true);
  assert.equal(await verdict.scope.mayOpenRoom({ id: "roomD1" }), true);
  assert.equal(await verdict.scope.mayOpenRoom({ id: "roomB1" }), false);
});

test("a role that approves in a room answers what waits there even when it can't write", async () => {
  const held = custom((p) => {
    p.rooms = { read: { only: ["roomA1", "roomA2"] }, post: null, approve: { only: ["roomA1"] } };
  });
  assert.equal(await allowed(held, "POST", "/api/rooms/roomA1/requests/r1/approve"), true);
  assert.equal(await allowed(held, "POST", "/api/rooms/roomA2/requests/r1/approve"), false);
  assert.equal(await allowed(held, "POST", "/api/rooms/roomA1/messages"), false);
});

test("a role that manages some bots reaches only those; their faces go with what it sees", async () => {
  const held = custom((p) => {
    p.bots.manage = { only: ["alpha"] };
    p.org.vault = true;
  });
  for (const path of ["/api/bots/alpha", "/api/bots/alpha/vault"])
    assert.equal(await allowed(held, "GET", path), true, path);
  for (const path of ["/api/bots/alpha2", "/api/bots/alpha2/vault", "/api/bots/bravo"])
    assert.equal(await allowed(held, "GET", path), false, path);
  assert.equal(await allowed(held, "GET", "/api/bots/alpha/avatar.png"), true);
  assert.equal(await allowed(held, "GET", "/api/bots/alpha2/avatar.png"), false);
  // In a room it reads: the face of the bot there.
  const reader = custom((p) => {
    p.rooms.read = { only: ["roomA2"] };
  });
  assert.equal(await allowed(reader, "GET", "/api/bots/alpha2/badge.png"), true);
  assert.equal(await allowed(reader, "GET", "/api/bots/alpha/badge.png"), false);
  // The vault's items are the organization's; a bot's vault list also needs the bot.
  assert.equal(await allowed(held, "GET", "/api/vault/vaultA"), true);
  assert.equal(await allowed(held, "GET", "/api/vault/vaultB"), false);
  // Without the permission, nothing of it.
  assert.equal(await allowed(reader, "GET", "/api/vault/vaultA"), false);
  assert.equal(await allowed(reader, "GET", "/api/bots/alpha2"), false);
});

test("each organization switch opens its own routes and no others", async () => {
  const routes = {
    usage: ["GET", `/api/organizations/${ORG_A}/usage`],
    usageLimits: ["PUT", `/api/organizations/${ORG_A}/usage/limits`],
    people: ["GET", `/api/organizations/${ORG_A}/people`],
    connectors: ["GET", "/api/executor", { "x-kinbot-organization": ORG_A }],
    vault: ["GET", `/api/vault?org=${ORG_A}`],
    settings: ["GET", `/api/organizations/${ORG_A}/private-chats`],
    log: ["GET", `/api/organizations/${ORG_A}/log`],
  } as const;
  for (const [perm, [method, address, headers]] of Object.entries(routes)) {
    const one = custom((p) => {
      p.org[perm as keyof typeof routes] = true;
    });
    for (const [other, [m, a, h]] of Object.entries(routes))
      assert.equal(await allowed(one, m, a, h ?? {}), other === perm, `${perm} on ${other}`);
    assert.equal(
      await allowed(one, method, address.replace(ORG_A, ORG_B), headers ?? {}),
      method === "GET" && perm === "connectors",
    );
  }
  const manager = custom((p) => {
    p.org.people = true;
  });
  assert.equal(await allowed(manager, "GET", `/api/organizations/${ORG_A}/roles`), true);
  assert.equal(await allowed(manager, "POST", `/api/organizations/${ORG_A}/roles`), true);
  assert.equal(await allowed(manager, "GET", `/api/organizations/${ORG_B}/roles`), false);
  assert.equal(
    await allowed(
      custom(() => {}),
      "GET",
      `/api/organizations/${ORG_A}/roles`,
    ),
    false,
  );
  assert.equal(await allowed(membership(ORG_A, "member"), "GET", `/api/organizations/${ORG_A}/roles`), false);
});

test("private chats take the permission; answering another's approval takes approving everywhere", async () => {
  const talker = custom((p) => {
    p.bots.private = { only: ["alpha"] };
  });
  assert.equal(await allowed(talker, "GET", "/api/dm/dm_0000000001"), true);
  assert.equal(await allowed(talker, "GET", "/api/dm/dm_0000000002"), false); // another's
  assert.equal(
    await allowed(
      custom(() => {}),
      "GET",
      "/api/dm/dm_0000000001",
    ),
    false,
  );
  const approve = "/api/dm-requests/dm_0000000002/r1/approve";
  const everywhere = custom((p) => {
    p.rooms = { read: { all: true }, post: null, approve: { all: true } };
  });
  const somewhere = custom((p) => {
    p.rooms = { read: { all: true }, post: null, approve: { only: ["roomA1"] } };
  });
  assert.equal(await allowed(everywhere, "POST", approve), true);
  assert.equal(await allowed(somewhere, "POST", approve), false);
});

test("a role that manages some bots sees the links of their conversations only", async () => {
  const held = custom((p) => {
    p.bots.manage = { only: ["alpha"] };
  });
  const { verdict } = await gated(person(held), "GET", "/api/chat-links", { world: custumWorld });
  assert.ok(verdict.allow && verdict.scope);
  const claims = new Map([
    ["t-alpha", [ORG_A]],
    ["t-alpha2", [ORG_A]],
    ["t-unknown", [ORG_A]],
  ]);
  const bots = threadBotsOf({
    bots: [
      { slug: "alpha", mainThreadId: "t-alpha" },
      { slug: "alpha2", mainThreadId: "t-alpha2" },
    ],
    rooms: [],
  });
  const sees = chatsInScope(verdict.scope, claims, bots);
  assert.deepEqual([sees("t-alpha"), sees("t-alpha2"), sees("t-unknown")], [true, false, false]);
});

test("a request's permissions are refused when they name what no role can have, or don't make sense", () => {
  for (const [input, code] of [
    [{ org: { fullAccess: true } }, "never-grantable"],
    [{ t3: true }, "never-grantable"],
    [{ org: { machines: true } }, "never-grantable"],
    [{ org: { updates: true } }, "never-grantable"],
    [{ serverOwner: true }, "never-grantable"],
    [{ rooms: { approveAll: true } }, "never-grantable"],
    [{ org: { everything: true } }, "bad-permissions"],
    [{ org: { vault: "yes" } }, "bad-permissions"],
    [{ rooms: { read: { only: [] } } }, "bad-permissions"],
    [{ rooms: { read: { all: true, only: ["a"] } } }, "bad-permissions"],
    [{ rooms: { read: { only: ["a"] }, post: { only: ["b"] } } }, "bad-permissions"],
    [{ rooms: { post: { all: true } } }, "bad-permissions"],
    [{ rooms: { approve: { all: true } } }, "bad-permissions"],
    [{ org: { usageLimits: true } }, "bad-permissions"],
    [null, "bad-permissions"],
  ] as const)
    assert.deepEqual(parsePermissions(input), { ok: false, code }, JSON.stringify(input));
  assert.deepEqual(parsePermissions({}), { ok: true, permissions: noPermissions() });
  assert.deepEqual(parsePermissions(builtInPermissions("admin")), {
    ok: true,
    permissions: builtInPermissions("admin"),
  });
});

test("deleting a bot is its own permission, inside managing it: managing alone doesn't delete, and an old role can't", async () => {
  const manages = custom((p) => {
    p.bots.manage = { only: ["alpha", "alpha2"] };
  });
  assert.equal(await allowed(manages, "PUT", "/api/bots/alpha"), true);
  assert.equal(await allowed(manages, "DELETE", "/api/bots/alpha"), false, "managing doesn't delete");
  const deletes = custom((p) => {
    p.bots.manage = { only: ["alpha", "alpha2"] };
    p.bots.delete = { only: ["alpha"] };
  });
  assert.equal(await allowed(deletes, "DELETE", "/api/bots/alpha"), true);
  assert.equal(await allowed(deletes, "DELETE", "/api/bots/alpha2"), false, "only in its scope");
  assert.equal(await allowed(deletes, "DELETE", "/api/bots/bravo"), false, "never another organization's");
  // The built-in roles as before: admins and owners delete, members and visitors don't.
  for (const [role, may] of [
    ["admin", true],
    ["owner", true],
    ["member", false],
    ["visitor", false],
  ] as const)
    assert.equal(await allowed(membership(ORG_A, role), "DELETE", "/api/bots/alpha"), may, role);
  // Off by default, held only inside managing, and a role saved before it existed reads as not allowed.
  assert.equal(noPermissions().bots.delete, null);
  assert.deepEqual(
    [builtInPermissions("admin").bots.delete, builtInPermissions("owner").bots.delete],
    [{ all: true }, { all: true }],
  );
  assert.equal(builtInPermissions("member").bots.delete, null);
  const stored = parsePermissions({ bots: { manage: { all: true } } });
  assert.ok(stored.ok);
  assert.equal(can({ role: "visitor", custom: stored.permissions }, "bots.delete", "alpha"), false);
  for (const outside of [
    { bots: { delete: { all: true } } },
    { bots: { manage: { only: ["alpha"] }, delete: { only: ["alpha2"] } } },
    { bots: { manage: { only: ["alpha"] }, delete: { all: true } } },
  ])
    assert.deepEqual(parsePermissions(outside), { ok: false, code: "bad-permissions" }, JSON.stringify(outside));
});

const readsThread = async (held: Membership, at: GateWorld) =>
  (await gateFor(person(held), { world: at }).ask("GET", "/api/thread-meta?thread=thread%3Aa")).allow;
const managing = (bots: Permissions["bots"]["manage"], rooms: Permissions["rooms"]["read"]) =>
  custom((p) => {
    p.bots.manage = bots;
    p.rooms.read = rooms;
  });

test("a role that manages a bot has none of its conversations in rooms it doesn't read, whatever bots it manages", async () => {
  const roomOf = (id: string, parentId: string | null = null) => ({
    ...custumWorld,
    threadRoom: () => ({ id, parentId }),
  });
  for (const bots of [{ only: ["alpha"] }, { all: true as const }]) {
    assert.equal(await readsThread(managing(bots, { only: ["roomA1"] }), roomOf("roomA1")), true);
    assert.equal(await readsThread(managing(bots, { only: ["roomA1"] }), roomOf("roomD1", "roomA1")), true);
    assert.equal(await readsThread(managing(bots, { only: ["roomA2"] }), roomOf("roomA1")), false);
    assert.equal(
      await readsThread(managing(bots, null), { ...custumWorld, threadRoom: () => null }),
      true,
      "the bot's own chat",
    );
  }
  assert.equal(await readsThread(membership(ORG_A, "admin"), roomOf("roomA1")), true);
  // The lists of chats keep to the same.
  const rooms = [
    { id: "roomA1", members: [{ slug: "alpha", threadId: "t1" }] },
    { id: "roomD1", parentId: "roomA1", members: [{ slug: "alpha", threadId: "t2" }] },
    { id: "roomA2", members: [{ slug: "alpha", threadId: "t3" }] },
  ];
  const claims = new Map(["t1", "t2", "t3", "main"].map((id) => [id, [ORG_A]] as const));
  const bots = threadBotsOf({ bots: [{ slug: "alpha", mainThreadId: "main" }], rooms });
  const { verdict } = await gated(person(managing({ all: true }, { only: ["roomA1"] })), "GET", "/api/chat-titles", {
    world: custumWorld,
  });
  assert.ok(verdict.allow && verdict.scope);
  const sees = chatsInScope(verdict.scope, claims, bots, threadRoomsOf(rooms));
  assert.deepEqual(["t1", "t2", "t3", "main"].filter(sees), ["t1", "t2", "main"]);
});

test("a person opens no room and no discussion of the owner's kind: those routes stay the server owner's", async () => {
  const held = custom((p) => {
    p.rooms = { read: { all: true }, post: { all: true }, approve: { all: true } };
    p.bots = { private: { all: true }, manage: { all: true }, delete: { all: true } };
    p.org.settings = true;
  });
  assert.equal(await allowed(held, "PATCH", "/api/rooms/roomA1"), true);
  assert.equal(await allowed(held, "POST", "/api/rooms"), false);
  assert.equal(await allowed(held, "POST", "/api/rooms/roomA1/discussions"), false);
});

test("what a bot remembers, its conversations, skills, commands and ZIP are the server owner's, whoever manages it", async () => {
  const bot = "/api/bots/alpha";
  const memory = ["review", "settings", "turn", "entries", "notes", "notes/x.md", "page", "search?q=x"];
  const entry = ["keep", "decline", "forget", "restore"].map((action) => `entries/e1/${action}`);
  const owners = [
    ...["GET", "PUT", "POST", "DELETE"].flatMap((method) =>
      [...memory, "entries/e1", ...entry].map((path) => [method, `${bot}/memory/${path}`]),
    ),
    ["GET", `${bot}/export`],
    ["POST", `${bot}/chats`],
    ["POST", `${bot}/chats/thread%3Aa/reopen`],
    ["POST", `${bot}/chats/thread%3Aa/ensure`],
    ["POST", "/api/access/threads/thread%3Aa/ensure"],
    ["GET", "/api/chat-links"],
    ["GET", "/api/chat-titles"],
    ["GET", "/api/chat-titles?thread=thread%3Aa"],
    ["GET", "/api/thread-meta?thread=thread%3Aa"],
    ["GET", `${bot}/skills`],
    ["DELETE", `${bot}/skills/one`],
    ["GET", "/api/audit?bot=alpha"],
    ["GET", `${bot}/evidence/files`],
  ] as [string, string][];
  const one = custom((p) => {
    p.bots.manage = { only: ["alpha"] };
    p.bots.private = { only: ["alpha"] };
    p.bots.delete = { only: ["alpha"] };
  });
  for (const held of [one, membership(ORG_A, "admin"), membership(ORG_A, "owner")]) {
    assert.equal(await allowed(held, "GET", bot), true, "they do manage it");
    for (const [method, path] of owners)
      assert.equal(await allowed(held, method, path), false, `${held.role} ${method} ${path}`);
  }
  for (const [method, path] of owners) {
    const { verdict } = await gated(serverOwner, method, path);
    assert.equal(verdict.allow, true, `the owner's own ${method} ${path}`);
  }
});
