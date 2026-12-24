// What the people's screens decide with no React (organizations stage 2, section 45): who the session says is signed in, what each
// role sees and may do, which addresses a person's app answers (everything else is "Not found"), what changed between two
// answers of the session, how a room's approvals read for each role, and how the people's list is ordered and locked.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  atLeast,
  blockerKey,
  invitableRoles,
  inviteSecretOfHash,
  isPerson,
  lastOwner,
  mayApprove,
  mayManagePeople,
  mayRemove,
  mayWrite,
  orderPeople,
  personOfSession,
  personRouteOf,
  personSettingsSections,
  roleLock,
  rolesOffered,
  roomIsBlocked,
  roomsSummary,
  searchPeople,
  splitReach,
  whatChanged,
  type PersonView,
  type SessionMembership,
} from "../src/lib/kinbot/people/model.ts";
import { authorOf, requestCards, requestKey } from "../src/lib/kinbot/people/roomFeed.ts";
import type { RoomRequestView } from "../../shared/room-people.mts";

const membership = (orgId: string, role: SessionMembership["role"], roomIds: string[]): SessionMembership => ({
  orgId,
  name: orgId,
  color: "teal",
  logo: null,
  role,
  roomIds,
  owner: { name: "Bruno" },
  invitedBy: { name: "Bruno" },
});
const view = (over: Partial<PersonView> & { id: string; name: string }): PersonView => ({
  email: `${over.id}@empresa.test`,
  color: null,
  role: "member",
  rooms: [],
  serverOwner: false,
  you: false,
  twoSteps: false,
  joinedAt: null,
  ...over,
});

test("the session's person is read with care: the invited have organizations, the owner has none, a bad shape is nobody", () => {
  const person = personOfSession({
    id: "p1",
    name: "Ana",
    email: "ana@empresa.test",
    color: "green",
    role: "person",
    memberships: [
      {
        orgId: "org_1",
        name: "Empresa",
        color: "teal",
        logo: null,
        role: "member",
        roomIds: ["a", 7, "b"],
        owner: { name: "Bruno" },
      },
      { orgId: "org_2", name: "Sem cargo", role: "boss", roomIds: [] },
      "nonsense",
    ],
  });
  assert.ok(isPerson(person));
  assert.deepEqual(
    person.memberships.map((m) => [m.orgId, m.role, m.roomIds, m.owner?.name]),
    [["org_1", "member", ["a", "b"], "Bruno"]],
  );
  const owner = personOfSession({ id: "o", name: "Bruno", email: "b@x.test", color: null, role: "owner" });
  assert.equal(owner?.memberships, undefined);
  assert.equal(isPerson(owner), false);
  assert.equal(personOfSession(null), undefined);
  assert.equal(personOfSession({ id: "x", role: "admin" }), undefined);
});

test("what each role may do: visitors read, members write, admins and owners approve and look after the people", () => {
  assert.deepEqual(
    [mayWrite("visitor"), mayWrite("member"), mayWrite("admin"), mayWrite(null)],
    [false, true, true, false],
  );
  assert.deepEqual([mayApprove("member"), mayApprove("admin"), mayApprove("owner")], [false, true, true]);
  assert.deepEqual(
    [mayManagePeople("member"), mayManagePeople("admin"), mayManagePeople("owner")],
    [false, true, true],
  );
  assert.equal(atLeast("admin", "member"), true);
  assert.deepEqual(personSettingsSections("member"), ["account", "appearance"]);
  assert.deepEqual(personSettingsSections("admin"), [
    "account",
    "appearance",
    "bots",
    "connectors",
    "vault",
    "organization",
    "people",
    "roles",
    "team-usage",
    "log",
  ]);
  assert.deepEqual(invitableRoles("admin"), ["visitor", "member"]);
  assert.deepEqual(invitableRoles("owner"), ["visitor", "member", "admin"]);
});

test("a person's address: a room and their pages are theirs, anything else is read as nothing", () => {
  assert.deepEqual(personRouteOf(""), { page: null, room: null, known: true });
  assert.deepEqual(personRouteOf("?page=home"), { page: "home", room: null, known: true });
  assert.deepEqual(personRouteOf("?room=abc123"), { page: "room", room: "abc123", known: true });
  assert.deepEqual(personRouteOf("?page=settings&section=people"), { page: "settings", room: null, known: true });
  for (const bad of [
    "?bot=alpha",
    "?page=work",
    "?page=map",
    "?thread=t1&environment=e",
    "?page=projects&item=abcd",
    "?page=memory&bot=x",
  ])
    assert.equal(personRouteOf(bad).known, false, bad);
  // An id that isn't a room's shape names no room.
  assert.equal(personRouteOf("?room=../../etc").room, null);
});

test("what changed between two answers of the session: organizations, rooms and roles that went or came", () => {
  const before = [membership("org_1", "member", ["a", "b"]), membership("org_2", "visitor", ["x"])];
  const now = [membership("org_1", "admin", ["a", "c"])];
  const change = whatChanged(before, now);
  assert.deepEqual(
    change.goneOrgs.map((org) => org.orgId),
    ["org_2"],
  );
  assert.deepEqual(change.goneRooms, [{ orgId: "org_1", roomId: "b" }]);
  assert.deepEqual(change.newRooms, ["c"]);
  assert.equal(change.roleChanged, true);
  assert.deepEqual(whatChanged(before, before), { goneOrgs: [], goneRooms: [], newRooms: [], roleChanged: false });
});

const bot = (slug: string, shareable: boolean, blockers: string[] = []) => ({
  slug,
  name: slug,
  shareable,
  blockers,
  apps: 1,
  vaultItems: 2,
});

const request = (over: Partial<RoomRequestView> = {}): RoomRequestView => ({
  state: "waiting",
  kind: "approval",
  roomId: "r1",
  threadId: "th1",
  requestId: "rq1",
  slug: "contas",
  botName: "Contas a pagar",
  what: "command",
  at: "2026-12-18T21:00:00.000Z",
  askedBy: null,
  forYou: false,
  mayAnswer: false,
  answered: null,
  ...over,
});
const answered = {
  by: { personId: "o", name: "Bruno", serverOwner: true },
  at: "2026-12-18T21:02:00.000Z",
  decision: "accept" as const,
};

test("a request reads by what the gateway says: whoever may answer gets the buttons, a Member is told, a Visitor doesn't see one open, everyone reads the receipt", () => {
  const requests = [request({ why: "admins-approve" }), request({ requestId: "rq2", state: "answered", answered })];
  assert.deepEqual(
    requestCards(requests, "member").map((card) => card.kind),
    ["told", "receipt"],
  );
  assert.deepEqual(
    requestCards([request({ mayAnswer: true, forYou: true }), requests[1]!], "admin").map((card) => card.kind),
    ["answer", "receipt"],
  );
  assert.deepEqual(
    requestCards(requests, "visitor").map((card) => card.kind),
    ["receipt"],
  );
  assert.deepEqual(
    requestCards([request({ why: "visitors-read" })], null).map((card) => card.kind),
    [],
    "a visitor's open one stays hidden whatever the role in view",
  );
  assert.equal(requestKey(request()), "th1:rq1", "named by its thread and its id");
});

test("a message names its author: you for the one looking, a name for anyone else, nothing when the gateway doesn't say", () => {
  const turn = { author: { personId: "p1", name: "Ana", serverOwner: false, role: "member" as const } };
  assert.deepEqual(authorOf(turn, "p1"), { name: "Ana", you: true, color: null, serverOwner: false });
  assert.deepEqual(authorOf(turn, "p2")?.you, false);
  assert.equal(authorOf({}, "p1"), null);
  assert.equal(authorOf({ ...turn, fromKey: "script" }, "p1"), null, "a program's message is the program's");
  assert.equal(
    authorOf({ author: { personId: "o", name: "Bruno", serverOwner: true, role: null } }, "p1")?.serverOwner,
    true,
  );
});

test("the people's list: you first, then by role; search finds a name or an e-mail; rooms sum up", () => {
  const people = [
    view({ id: "m", name: "Carlos", role: "member" }),
    view({ id: "o", name: "Bruno", role: "owner", serverOwner: true }),
    view({ id: "y", name: "Maria", role: "admin", you: true }),
    view({ id: "v", name: "Júlia", role: "visitor", email: "julia.r@gmail.com" }),
  ];
  assert.deepEqual(
    orderPeople(people).map((p) => p.name),
    ["Maria", "Bruno", "Carlos", "Júlia"],
  );
  assert.deepEqual(
    searchPeople(people, "gmail").map((p) => p.name),
    ["Júlia"],
  );
  assert.deepEqual(
    searchPeople(people, "julia").map((p) => p.name),
    ["Júlia"],
    "accents don't matter",
  );
  assert.equal(searchPeople(people, "  ").length, 4);
  assert.deepEqual(roomsSummary(["a", "b", "c", "gone"], { a: "Financeiro", b: "Fechamento mensal", c: "Pesquisa" }), {
    names: ["Financeiro", "Fechamento mensal"],
    more: 1,
    total: 3,
  });
});

test("who may change whom: nobody their own role or the server owner's; an admin only a visitor or a member; the last owner stays", () => {
  const [you, owner, admin, member] = [
    view({ id: "y", name: "Eu", role: "admin", you: true }),
    view({ id: "o", name: "Bruno", role: "owner", serverOwner: true }),
    view({ id: "a", name: "Outro Admin", role: "admin" }),
    view({ id: "m", name: "Carlos", role: "member" }),
  ];
  assert.equal(roleLock("admin", you), "you");
  assert.equal(roleLock("admin", owner), "server-owner");
  assert.equal(roleLock("admin", admin), "admin");
  assert.equal(roleLock("owner", admin), null);
  assert.equal(roleLock("admin", member), null);
  assert.deepEqual(rolesOffered("admin", member), ["visitor", "member"]);
  assert.deepEqual(rolesOffered("owner", member), ["visitor", "member", "admin", "owner"]);
  assert.deepEqual(rolesOffered("admin", admin), []);
  assert.deepEqual(
    [mayRemove("admin", member), mayRemove("admin", admin), mayRemove("owner", admin), mayRemove("owner", you)],
    [true, false, true, false],
  );
  // The server's owner owns every organization with no row of their own: never "the last owner".
  assert.equal(lastOwner([owner, member], owner), false);
  const solo = view({ id: "s", name: "Sozinha", role: "owner" });
  assert.equal(lastOwner([solo, member], solo), true);
  assert.equal(lastOwner([solo, view({ id: "s2", name: "Outra", role: "owner" })], solo), false);
});

test("an invite's reach: bots that can't be shared leave a room out when none can, and say why", () => {
  const mixed = { id: "r1", name: "Mista", bots: [bot("a", true), bot("b", false, ["codex"])] };
  const blocked = { id: "r2", name: "Bloqueada", bots: [bot("c", false, ["windows"])] };
  assert.deepEqual(
    splitReach(mixed).shareable.map((b) => b.slug),
    ["a"],
  );
  assert.equal(roomIsBlocked(mixed), false);
  assert.equal(roomIsBlocked(blocked), true);
  assert.equal(roomIsBlocked({ id: "r3", name: "Vazia", bots: [] }), false);
  assert.equal(blockerKey(["codex"]), "codex");
  assert.equal(blockerKey(["something-new"]), "not-isolated");
  assert.equal(blockerKey([]), "not-isolated");
});

test("an invite's link keeps its secret in the hash only", () => {
  assert.equal(
    inviteSecretOfHash("#invite=RrsXfZ9Q4UBbmRT9GrCAc4wl7dVd9-Xh6Grgad4Cvz8"),
    "RrsXfZ9Q4UBbmRT9GrCAc4wl7dVd9-Xh6Grgad4Cvz8",
  );
  assert.equal(inviteSecretOfHash("#invite=short"), null);
  assert.equal(inviteSecretOfHash("#password=RrsXfZ9Q4UBbmRT9GrCAc4wl7dVd9-Xh6Grgad4Cvz8"), null);
});

test("of the owner and the inviter, the session keeps names only: an e-mail sent anyway is not kept", () => {
  const person = personOfSession({
    id: "p1",
    name: "Ana",
    role: "person",
    memberships: [
      {
        orgId: "org_1",
        name: "Empresa",
        role: "member",
        roomIds: [],
        owner: { name: "Bruno", email: "bruno@empresa.test" },
        invitedBy: { name: "Carla", email: "carla@empresa.test" },
      },
      { orgId: "org_2", name: "Outra", role: "visitor", roomIds: [] },
    ],
  });
  assert.ok(isPerson(person));
  assert.deepEqual(person.memberships[0]!.owner, { name: "Bruno" });
  assert.deepEqual(person.memberships[0]!.invitedBy, { name: "Carla" });
  assert.equal(person.memberships[1]!.invitedBy, null);
});
