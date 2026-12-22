// (organizations stage 4) Custom roles where no route of the test gateway reaches them: who answers what a room's bots wait on,
// what a bot's own tools do while it answers such a person, and which bots they talk alone with.
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { createDmRoutes } from "./dm-routes.mts";
import { gated, ORG_A } from "./fake-gate.mts";
import { createGuestToolGuard, guestToolPerm } from "./guest-turn-tools.mts";
import { createPrivateChats } from "./private-chats.mts";
import { createPrivateChatRules } from "./private-chat-rules.mts";
import type { Membership } from "./principal.mts";
import { createAnswerStore } from "./request-answers.mts";
import { whoLabel } from "./room-author.mts";
import { authorMayPost, mayAddBot, peopleDirectory } from "./room-directory.mts";
import { answerRuleFor, createRoomRequests } from "./room-requests.mts";
import type { Room } from "./rooms.mts";
import { testDir } from "./testdirs.mts";
import { noPermissions, type Permissions } from "../shared/permissions.mts";

const ORG = "org_aaaaaaaaaaaa";
const custom = (change: (permissions: Permissions) => void): Membership => {
  const permissions = noPermissions();
  change(permissions);
  return { orgId: ORG, role: "visitor", rooms: [], roleId: "r", roleName: "Custom", custom: permissions };
};
const approver = custom((p) => {
  p.rooms = { read: { only: ["r1"] }, post: null, approve: { only: ["r1"] } };
});
const writer = custom((p) => {
  p.rooms = { read: { only: ["r1"] }, post: { only: ["r1"] }, approve: null };
});

const at = (held: Membership, kind: "approval" | "question", membersApprove = false) =>
  answerRuleFor(kind, held, { rooms: ["r1"], membersApprove });
const who = (personId: string) => ({ personId, name: personId, serverOwner: false });

test("a custom role approves where it says, whatever the room lets Members do, and answers questions where it writes", () => {
  assert.deepEqual(at(approver, "approval"), { ok: true });
  assert.deepEqual(at(approver, "question"), { ok: false, why: "visitors-read" });
  assert.deepEqual(at(writer, "approval", true), { ok: false, why: "admins-approve" });
  assert.deepEqual(at(writer, "question"), { ok: true });
  assert.deepEqual(answerRuleFor("approval", approver, { rooms: ["r2"] }), { ok: false, why: "visitors-read" });
  // The built-in Member keeps the room's switch.
  const member: Membership = { orgId: ORG, role: "member", rooms: ["r1"] };
  assert.deepEqual(at(member, "approval", true), { ok: true });
  assert.deepEqual(at(member, "approval"), { ok: false, why: "admins-approve" });
});

test("an approval nobody asking can give falls to those whose role approves in that room", async () => {
  const held: Record<string, Membership> = { wri: writer, apr: approver };
  const room = {
    id: "r1",
    name: "Financeiro",
    members: [{ slug: "alpha", threadId: "t1" }],
    formerMembers: [],
    turns: [
      {
        id: "t",
        at: new Date().toISOString(),
        status: "done",
        runs: [{ slug: "alpha" }],
        author: { personId: "wri", name: "Wri", serverOwner: false, role: "visitor" },
      },
    ],
  } as unknown as Room;
  const sent: unknown[] = [];
  const requests = createRoomRequests({
    rooms: async () => [room],
    waiting: async () => [{ threadId: "t1", requestId: "q", what: "command", at: null }],
    roomOrg: () => ORG,
    botOrg: () => ORG,
    botName: () => "Alpha",
    directory: {
      roleOf: (personId) => held[personId]?.role ?? null,
      rights: (personId) => held[personId] ?? null,
      mayOpen: (personId) => personId in held,
      admins: () => [],
      approvers: (_, roomId) => (roomId === "r1" ? ["apr"] : []),
    },
    respond: async (...args) => void sent.push(args),
    answers: createAnswerStore({ file: path.join(testDir("roles-answers-"), "a.json") }),
  });
  assert.deepEqual(
    [...requests.pushAudience({ roomId: "r1", kind: "waiting", author: null, ask: "approval" }).people],
    ["apr"],
  );
  const [listed] = (await requests.list(who("wri"), "r1"))!;
  assert.deepEqual([listed!.mayAnswer, listed!.why], [false, "admins-approve"]);
  const refused = await requests.answer(who("wri"), "r1", { threadId: "t1", requestId: "q" }, { decision: "accept" });
  assert.equal(refused.status, 403);
  const done = await requests.answer(who("apr"), "r1", { threadId: "t1", requestId: "q" }, { decision: "accept" });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(sent.length, 1);
});

/** A room (a discussion, with `parentId`) with alpha in it and nothing said. */
const roomOf = (id: string, parentId?: string) =>
  ({
    id,
    name: id,
    ...(parentId ? { parentId } : {}),
    members: [{ slug: "alpha", threadId: `t-${id}` }],
    formerMembers: [],
    turns: [],
  }) as unknown as Room;

test("a role that approves only in a channel is told of, and answers, an approval in that channel's discussions", async () => {
  const onlyChannel = custom((p) => {
    p.rooms = { read: { only: ["chan"] }, post: null, approve: { only: ["chan"] } };
  });
  // A built-in member given the channel reads the discussions' requests as before: not through the directory.
  const member: Membership = { orgId: ORG, role: "member", rooms: ["chan"] };
  const held: Record<string, Membership> = { apr: onlyChannel, mem: member };
  const store = {
    roleOf: (actor: { kind: string; personId?: string }) => held[actor.personId ?? ""]?.role ?? null,
    rights: (personId: string) => held[personId] ?? null,
    roster: () => Object.entries(held).map(([personId, one]) => ({ ...one, personId })),
  };
  const directory = peopleDirectory(store as never);
  assert.equal(directory.mayOpen("apr", "disc", ORG, "chan"), true);
  assert.equal(directory.mayOpen("mem", "disc", ORG, "chan"), false, "a built-in role reads as before");
  assert.deepEqual(directory.approvers!(ORG, "disc", "chan"), ["apr"]);
  assert.deepEqual(directory.approvers!(ORG, "disc"), []);
  const sent: unknown[] = [];
  const requests = createRoomRequests({
    rooms: async () => [roomOf("chan"), roomOf("disc", "chan")],
    waiting: async () => [{ threadId: "t-disc", requestId: "q", what: "command", at: null }],
    roomOrg: () => ORG,
    botOrg: () => ORG,
    botName: () => "Alpha",
    directory,
    respond: async (...args) => void sent.push(args),
    answers: createAnswerStore({ file: path.join(testDir("roles-answers-"), "a.json") }),
  });
  const push = requests.pushAudience({
    roomId: "disc",
    kind: "waiting",
    author: null,
    ask: "approval",
    parentId: "chan",
  });
  assert.deepEqual([...push.people], ["apr"]);
  const [listed] = (await requests.list(who("apr"), "disc"))!;
  assert.equal(listed!.mayAnswer, true);
  const done = await requests.answer(
    who("apr"),
    "disc",
    { threadId: "t-disc", requestId: "q" },
    { decision: "accept" },
  );
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(sent.length, 1);
});

test("in a custom role's turn, a bot's admin tools run only with that tool's permission, as it stands now", async () => {
  const turn = {
    status: "running",
    author: { personId: "p1", name: "Bia", serverOwner: false, role: "visitor", roleName: "Cofre" },
  };
  let now: Membership | null = custom((p) => {
    p.org.vault = true;
    p.bots.manage = { only: ["beta"] };
  });
  const guard = createGuestToolGuard(async () => [{ id: "r1", members: [{ slug: "alpha" }], turns: [turn] }]);
  guard.readsRights(() => now);
  assert.equal(await guard("alpha", "admin", "vault_list"), null);
  assert.match((await guard("alpha", "admin", "schedule_task"))!, /only an admin/);
  assert.match((await guard("alpha", "admin", "self_change_setting"))!, /only an admin/); // manages beta, not alpha
  assert.match((await guard("alpha", "server-owner", "bot_create"))!, /server's owner/);
  // Executor's tools are told with no name; a memory asked without the tool's name says its own permission.
  assert.match((await guard("alpha", "admin"))!, /only an admin/);
  assert.match((await guard("alpha", "admin", undefined, "bots.manage"))!, /only an admin/);
  now = custom(() => {});
  assert.match((await guard("alpha", "admin", "vault_list"))!, /only an admin/);
  now = null;
  assert.match((await guard("alpha", "admin", "vault_list"))!, /only an admin/);
  assert.deepEqual(
    ["vault_fill_password", "memory_remember", "routine_check_set", "delete_scheduled_task", "executor_send_file"].map(
      guestToolPerm,
    ),
    ["org.vault", "bots.manage", "org.routines", "org.routines", "org.connectors"],
  );
  assert.equal(
    whoLabel({ name: "Bia", role: "visitor", roleName: 'Cofre") (Owner' }),
    "Bia (Cofre Owner · custom role)",
  );
});

test("in a bot's prompt a custom role is always marked custom, so a name that imitates a built-in one passes for none", () => {
  for (const [roleName, said] of [
    ["\u0410dmin", "\u0410dmin"], // a Cyrillic А
    ["Admin.", "Admin."],
    ["Owners", "Owners"],
    ["Financeiro júnior", "Financeiro júnior"],
  ])
    assert.equal(whoLabel({ name: "Ana", role: "visitor", roleName }), `Ana (${said} · custom role)`, roleName);
  // The built-in roles read as before, on one line.
  assert.equal(whoLabel({ name: "Ana", role: "admin" }), "Ana (Admin)");
  assert.equal(whoLabel({ name: "Ana", role: "visitor", roleName: "Line\nbreak" }), "Ana (Line break · custom role)");
});

test("a custom role talks alone with the bots it names, in a room of theirs or not, and no other", async () => {
  const dir = testDir("roles-dm-");
  let held: Membership = custom((p) => {
    p.bots.private = { only: ["rel"] };
  });
  const rooms = [{ id: "r1", parentId: null, members: [{ slug: "alpha" }] }];
  const chats = createPrivateChats({
    file: path.join(dir, "private-chats.json"),
    people: { ready: () => true, membership: () => held },
    world: {
      ready: () => true,
      orgExists: () => true,
      botOrg: () => ORG,
      roomOrg: () => ORG,
      rooms: async () => rooms,
      bots: async () => [
        { slug: "alpha", name: "Alpha" },
        { slug: "rel", name: "Rel" },
      ],
      blockers: async () => [],
    },
    rules: createPrivateChatRules({ file: path.join(dir, "rules.json") }),
  });
  const open = async () => (await chats.home("p1", ORG, () => false))?.bots.map((bot) => bot.slug);
  assert.deepEqual(await open(), ["rel"]);
  const chat = await chats.create({ personId: "p1", name: "Bia" }, ORG, "rel", "");
  await assert.rejects(chats.create({ personId: "p1", name: "Bia" }, ORG, "alpha", ""), /no such bot/);
  assert.equal(chats.mayRun((await chats.get(chat.id))!), null);
  held = custom((p) => {
    p.bots.private = { only: ["alpha"] };
  });
  assert.deepEqual(await open(), ["alpha"]);
  assert.deepEqual(await chats.closedReason((await chats.get(chat.id))!), { why: "no-room" });
  assert.match(chats.mayRun((await chats.get(chat.id))!)!, /can't talk alone/);
  held = custom(() => {});
  assert.equal(await chats.home("p1", ORG, () => false), null);
});

test("the private chats' switches of a custom role are those of the rooms and bots inside its scope", async () => {
  const held = custom((p) => {
    p.rooms.read = { only: ["r1"] };
    p.bots.manage = { only: ["alpha"] };
    p.org.settings = true;
  });
  held.orgId = ORG_A;
  const changed: string[] = [];
  const answers: { status: number; body: any }[] = [];
  const routes = createDmRoutes({
    rules: {
      snapshot: () => ({ bots: {}, rooms: {}, membersApprove: [] }),
      setBot: async (slug: string) => void changed.push(slug),
      setRoom: async (room: string) => void changed.push(room),
      setMembersApprove: async (room: string) => void changed.push(room),
    },
    named: async () => ({
      bots: [
        { slug: "alpha", name: "Alpha" },
        { slug: "rel", name: "Rel" },
      ],
      rooms: [
        { id: "r1", name: "Um" },
        { id: "r2", name: "Dois" },
      ],
    }),
    world: { orgExists: () => true },
    viewerOf: async () => ({ personId: "p1", name: "Bia", serverOwner: false }),
    roleOf: () => null,
    rights: () => held,
    roomsChanged: () => {},
    send: (_: unknown, status: number, body: unknown) => void answers.push({ status, body }),
    readBody: async () => ({ membersApprove: { r2: true } }),
    requireJson: () => {},
    checkOrigin: () => true,
  } as never);
  const ask = async (method: string) => {
    const { req, url } = await gated(
      { kind: "person", personId: "p1", memberships: [held] },
      method,
      `/api/organizations/${ORG_A}/private-chats`,
    );
    await routes.handle(req, {} as never, url);
    return answers.at(-1)!;
  };
  const seen = await ask("GET");
  assert.deepEqual(
    [seen.body.rooms.map((room: { id: string }) => room.id), seen.body.bots.map((bot: { slug: string }) => bot.slug)],
    [["r1"], ["alpha"]],
  );
  assert.equal((await ask("PUT")).status, 404);
  assert.deepEqual(changed, []);
});

test("turning on Members approve in a room takes approving there; leaving it as it is, or turning it off, doesn't", async () => {
  const held = custom((p) => {
    p.rooms = { read: { only: ["r1", "r2"] }, post: null, approve: { only: ["r2"] } };
    p.org.settings = true;
  });
  held.orgId = ORG_A;
  let on = ["r1"];
  let body: object = {};
  const changed: [string, boolean][] = [];
  const answers: { status: number; body: any }[] = [];
  const routes = createDmRoutes({
    rules: {
      snapshot: () => ({ bots: {}, rooms: {}, membersApprove: on }),
      setBot: async () => {},
      setRoom: async (room: string) => void changed.push([room, true]),
      setMembersApprove: async (room: string, to: boolean) => void changed.push([room, to]),
    },
    named: async () => ({
      bots: [],
      rooms: [
        { id: "r1", name: "Um" },
        { id: "r2", name: "Dois" },
      ],
    }),
    world: { orgExists: () => true },
    viewerOf: async () => ({ personId: "p1", name: "Bia", serverOwner: false }),
    roleOf: () => null,
    rights: () => held,
    roomsChanged: () => {},
    send: (_: unknown, status: number, answer: unknown) => void answers.push({ status, body: answer }),
    readBody: async () => body,
    requireJson: () => {},
    checkOrigin: () => true,
  } as never);
  const put = async (next: object) => {
    body = next;
    changed.length = 0;
    const { req, url } = await gated(
      { kind: "person", personId: "p1", memberships: [held] },
      "PUT",
      `/api/organizations/${ORG_A}/private-chats`,
    );
    await routes.handle(req, {} as never, url);
    return answers.at(-1)!;
  };
  assert.equal((await put({ membersApprove: { r1: true, r2: true } })).status, 200, "r1 was on already");
  assert.equal((await put({ membersApprove: { r1: false } })).status, 200);
  on = [];
  const refused = await put({ rooms: { r2: true }, membersApprove: { r1: true, r2: true } });
  assert.deepEqual([refused.status, refused.body.code], [403, "above-role"]);
  assert.deepEqual(changed, [], "nothing of a refused request is kept");
});

test("a custom role adds to a room only a bot of the organization it talks alone with or manages; a built-in one as before", () => {
  const org = (slug: string) => (slug === "bravo" ? "org_bbbbbbbbbbbb" : ORG);
  const held = custom((p) => {
    p.bots.private = { only: ["alpha"] };
    p.bots.manage = { only: ["rel"] };
    p.org.settings = true;
  });
  assert.deepEqual(
    ["alpha", "rel", "loja"].map((slug) => mayAddBot(held, slug, org)),
    [true, true, false],
  );
  const every = custom((p) => {
    p.bots.manage = { all: true };
  });
  assert.deepEqual([mayAddBot(every, "loja", org), mayAddBot(every, "bravo", org)], [true, false]);
  assert.equal(mayAddBot({ orgId: ORG, role: "admin", rooms: [] }, "loja", org), true);
  assert.equal(mayAddBot(null, "alpha", org), false);
});

test("a waiting message still has a writer: the role as it is now, in the room or a discussion's channel", () => {
  const author = { personId: "p1", name: "Bia", serverOwner: false, role: "visitor" };
  const may = (
    held: Membership | null,
    room = { id: "r1", parentId: null as string | null },
    turn: object = { author },
  ) => authorMayPost(turn, room, () => held);
  assert.equal(may(writer), true);
  assert.equal(may(writer, { id: "d1", parentId: "r1" }), true);
  assert.equal(may(approver), false, "reads, but doesn't write");
  assert.equal(may(null), false, "no role there any more");
  assert.equal(may({ orgId: ORG, role: "member", rooms: ["r1"] }), true);
  assert.equal(may({ orgId: ORG, role: "visitor", rooms: ["r1"] }), false);
  assert.equal(may(null, undefined, { author: { name: "?" } }), false, "an author that can't be read isn't the owner");
  assert.equal(may(null, undefined, {}), true, "a message with none is, from before accounts");
  // The server owner's and a program's aren't asked.
  assert.equal(may(null, undefined, { author: { ...author, serverOwner: true } }), true);
  assert.equal(may(null, undefined, { author, fromKey: "bridge" }), true);
});

test("a bot remembers for every bot only in the turn of someone who manages them all", async () => {
  let held = custom((p) => {
    p.bots.manage = { only: ["alpha"] };
  });
  const guard = createGuestToolGuard(async () => [
    {
      id: "r1",
      members: [{ slug: "alpha" }],
      turns: [{ status: "running", author: { personId: "p1", name: "Bia", serverOwner: false, role: "visitor" } }],
    },
  ]);
  guard.readsRights(() => held);
  const ask = (everyBot: boolean) => guard("alpha", "admin", undefined, "bots.manage", everyBot);
  assert.equal(await ask(false), null);
  assert.match((await ask(true))!, /only an admin/);
  held = custom((p) => {
    p.bots.manage = { all: true };
  });
  assert.equal(await ask(true), null);
});
