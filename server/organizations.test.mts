// (#306) Whose each thing is (rooms, routines, threads, with the tricky children and the adopted project), and `can()`.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ACTIONS,
  can,
  guestBlockers,
  roomMembersProblem,
  routineOrg,
  threadPlace,
  type Action,
  type Actor,
  type OrgBot,
  type OrgThread,
  type Resource,
} from "./organizations.mts";

const HOME = "org_home";
const WORK = "org_work";
const orgs: Record<string, string> = { ana: HOME, bia: HOME, casa: HOME, fin: WORK, adotado: HOME };
const botOrg = (slug: string) => orgs[slug] ?? null;

test("a room's members are all in its organization", () => {
  assert.equal(roomMembersProblem(HOME, [{ slug: "ana" }, { slug: "bia" }], botOrg), null);
  assert.match(roomMembersProblem(HOME, [{ slug: "ana" }, { slug: "fin" }], botOrg)!, /room's organization/);
  assert.match(roomMembersProblem(HOME, [{ slug: "ana" }, { slug: "nobody" }], botOrg)!, /room's organization/);
  assert.match(roomMembersProblem(null, [{ slug: "ana" }], botOrg)!, /isn't in an organization/);
});

test("a routine is its bot's; no bot or an ambiguous one is nobody's", () => {
  assert.equal(routineOrg({ slug: "fin" }, botOrg), WORK);
  assert.equal(routineOrg("ambiguous", botOrg), null);
  assert.equal(routineOrg(null, botOrg), null);
  assert.equal(routineOrg({ slug: "nobody" }, botOrg), null);
});

test("an adopted bot and a bot on another machine are flagged for organizations with guests", () => {
  assert.deepEqual(guestBlockers({ slug: "ana", environmentId: "local" }), []);
  assert.deepEqual(guestBlockers({ slug: "ana" }), []);
  assert.deepEqual(guestBlockers({ slug: "adotado", adopted: true, environmentId: "local" }), ["adopted-project"]);
  assert.deepEqual(guestBlockers({ slug: "fin", environmentId: "env-mac" }), ["other-machine"]);
  assert.deepEqual(guestBlockers({ slug: "x", adopted: true, environmentId: "env-mac" }), [
    "adopted-project",
    "other-machine",
  ]);
});

const bots: OrgBot[] = [
  { slug: "ana", projectId: "p-ana", mainThreadId: "t-ana" },
  { slug: "fin", projectId: "p-fin", mainThreadId: "t-fin" },
  { slug: "casa", projectId: "p-casa", mainThreadId: "t-casa" },
  { slug: "adotado", projectId: "p-owner", mainThreadId: "t-adotado", adopted: true },
];
const threads: OrgThread[] = [
  { id: "t-ana", projectId: "p-ana" },
  { id: "t-fin", projectId: "p-fin" },
  { id: "t-adotado", projectId: "p-owner" },
  { id: "room-ana", projectId: "p-ana" },
  { id: "chat-ana", projectId: "p-ana", tags: ["kinbot:chat"] },
  // a helper of Ana's main thread, and one of its own helpers
  { id: "helper", projectId: "p-ana", lineage: { parentThreadId: "t-ana", rootThreadId: "t-ana" } },
  { id: "helper2", projectId: "p-ana", lineage: { parentThreadId: "helper" } },
  { id: "side", projectId: "p-ana", lineage: { parentThreadId: "t-ana", sideChat: true } },
  // a child whose root is Fin's (another organization) but that lives in Ana's project
  { id: "crossed", projectId: "p-ana", lineage: { rootThreadId: "t-fin" } },
  // a child whose root is Ana's but that lives in Fin's project
  { id: "crossed2", projectId: "p-fin", lineage: { rootThreadId: "t-ana" } },
  // a child whose parent T3 doesn't have
  { id: "orphan", projectId: "p-ana", lineage: { parentThreadId: "gone" } },
  // a child Casa's main thread started in Ana's project (both in HOME)
  { id: "t-casa", projectId: "p-casa" },
  { id: "lent", projectId: "p-ana", lineage: { rootThreadId: "t-casa" } },
  // a child in a project no bot has
  { id: "elsewhere", projectId: "p-none", lineage: { rootThreadId: "t-ana" } },
  // what `t3_thread_launch` opened: no parent
  { id: "launched", projectId: "p-ana" },
  // the owner's own conversations in an adopted bot's project, and a child of the adopted bot's main thread
  { id: "owner-own", projectId: "p-owner" },
  { id: "adopted-helper", projectId: "p-owner", lineage: { rootThreadId: "t-adotado" } },
  { id: "adopted-chat", projectId: "p-owner", tags: ["kinbot:chat"] },
  // a loop T3 should never have, which must still end
  { id: "loop1", projectId: "p-ana", lineage: { parentThreadId: "loop2" } },
  { id: "loop2", projectId: "p-ana", lineage: { parentThreadId: "loop1" } },
];
const byId = (id: string) => threads.find((thread) => thread.id === id);
const place = (id: string) =>
  threadPlace(byId(id)!, { bots, roomThreads: new Map([["room-ana", "ana"]]), byId, botOrg });

test("a bot's main thread, room thread and tagged chat are its organization's", () => {
  assert.deepEqual(place("t-ana"), { org: HOME, slug: "ana", via: "bot" });
  assert.deepEqual(place("t-fin"), { org: WORK, slug: "fin", via: "bot" });
  assert.deepEqual(place("room-ana"), { org: HOME, slug: "ana", via: "bot" });
  assert.deepEqual(place("chat-ana"), { org: HOME, slug: "ana", via: "bot" });
});

test("a child counts only when its lineage's root and its project lead to the same organization", () => {
  assert.deepEqual(place("helper"), { org: HOME, slug: "ana", via: "lineage", startedBy: "ana" });
  assert.deepEqual(place("helper2"), { org: HOME, slug: "ana", via: "lineage", startedBy: "ana" });
  assert.deepEqual(place("side"), { org: HOME, slug: "ana", via: "lineage", startedBy: "ana" });
  // the bot it runs in is the project's; the one that started it is said apart
  assert.deepEqual(place("lent"), { org: HOME, slug: "ana", via: "lineage", startedBy: "casa" });
  assert.equal(place("crossed"), null);
  assert.equal(place("crossed2"), null);
  assert.equal(place("orphan"), null);
  assert.equal(place("elsewhere"), null);
  assert.equal(place("loop1"), null);
});

test("a thread with no parent in a bot's own project is the project's; in an adopted project it is nobody's", () => {
  assert.deepEqual(place("launched"), { org: HOME, slug: "ana", via: "project" });
  assert.equal(place("owner-own"), null, "the owner's own conversation is never the adopted bot's");
  assert.deepEqual(place("t-adotado"), { org: HOME, slug: "adotado", via: "bot" });
  assert.deepEqual(place("adopted-chat"), { org: HOME, slug: "adotado", via: "bot" });
  assert.deepEqual(place("adopted-helper"), { org: HOME, slug: "adotado", via: "lineage", startedBy: "adotado" });
});

test("a project two bots share says nothing about a thread in it", () => {
  const shared: OrgBot[] = [...bots, { slug: "bia", projectId: "p-ana", mainThreadId: "t-bia" }];
  assert.equal(threadPlace(byId("launched")!, { bots: shared, roomThreads: new Map(), byId, botOrg }), null);
  assert.equal(threadPlace(byId("helper")!, { bots: shared, roomThreads: new Map(), byId, botOrg }), null);
});

test("a bot with no organization places nothing", () => {
  assert.equal(threadPlace(byId("t-ana")!, { bots, roomThreads: new Map(), byId, botOrg: () => null }), null);
});

test("can(): the server's owner may do everything in the organizations they own, and nothing it doesn't know", () => {
  const owner: Actor = { kind: "server-owner", organizations: new Set([HOME, WORK]) };
  const examples: Record<string, Resource> = {
    server: { kind: "server" },
    organization: { kind: "organization", org: HOME },
    bot: { kind: "bot", org: WORK },
    room: { kind: "room", org: HOME },
    thread: { kind: "thread", org: HOME },
    routine: { kind: "routine", org: WORK },
  };
  for (const [action, about] of Object.entries(ACTIONS) as [Action, string][]) {
    // the right kind of thing: yes
    assert.equal(can(owner, action, examples[about]), true, action);
    // a thing no organization is sure of is the server owner's
    if (about !== "server" && about !== "organization")
      assert.equal(can(owner, action, { kind: about, org: null } as Resource), true, `${action} without org`);
    // an organization they don't own: no
    if (about !== "server")
      assert.equal(
        can(owner, action, { ...examples[about], org: "org_other" } as Resource),
        false,
        `${action} elsewhere`,
      );
    // the wrong kind of thing: no
    for (const [kind, resource] of Object.entries(examples))
      if (kind !== about) assert.equal(can(owner, action, resource), false, `${action} on ${kind}`);
  }
  assert.equal(can(owner, "nope" as Action, { kind: "server" }), false);
  assert.equal(can({ kind: "someone" } as unknown as Actor, "bot.read", examples.bot), false);
});
