// (organizations stage 3, front 1) "Membros desta sala aprovam pedidos dos bots": an admin's switch on a room. On, a Member of that room
// answers its bots' approval requests; off, only admins do. It is the room's, never a private chat's, and never full access or "approve
// everything" (a decision is only "accept" or "decline", whoever takes it). A card open when the switch moves follows it.
import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import { test } from "node:test";
import { ORG_A, gated, serverOwner } from "./fake-gate.mts";
import { principalOf } from "./fake-private-chats.mts";
import { createPrivateChatRules } from "./private-chat-rules.mts";
import type { OrgRole } from "./principal.mts";
import { createAnswerStore } from "./request-answers.mts";
import { answerRule, createRoomRequests, type AnswerInput, type Viewer } from "./room-requests.mts";
import { createRoomLive } from "./room-live.mts";
import type { Room } from "./rooms.mts";
import { testDir } from "./testdirs.mts";
import path from "node:path";

const ROLES: Record<string, OrgRole> = { ana: "member", bia: "member", carla: "admin", vic: "visitor" };
const viewer = (personId: string, serverOwnerFlag = false): Viewer => ({
  personId,
  name: personId,
  serverOwner: serverOwnerFlag,
});
const turn = (author: string) => ({
  id: "t1",
  at: "2026-12-20T10:00:00.000Z",
  text: "pay",
  mentions: [],
  replyTo: null,
  status: "running",
  runs: [{ slug: "alpha", runId: "run-1" }],
  author: { personId: author, name: author, serverOwner: false, role: ROLES[author] ?? null },
});
const room = (id: string, author: string, thread = `t-${id}`): Room =>
  ({
    id,
    name: id,
    description: "",
    section: null,
    settings: { mode: "panel", lead: "alpha" },
    turns: [turn(author)],
    members: [{ slug: "alpha", threadId: thread }],
    formerMembers: [],
  }) as unknown as Room;

function kit(on: { value: Set<string> }) {
  // d1 is a discussion of the channel r1: the channel's switch is its.
  const rooms = [room("r1", "ana"), room("r2", "ana"), { ...room("d1", "ana"), parentId: "r1" } as Room];
  const sent: { threadId: string; input: AnswerInput }[] = [];
  const requests = createRoomRequests({
    rooms: async () => rooms,
    waiting: async () => [
      { threadId: "t-r1", requestId: "q1", what: "command", at: "2026-12-20T10:05:00.000Z" },
      { threadId: "t-r2", requestId: "q1", what: "command", at: "2026-12-20T10:05:00.000Z" },
      { threadId: "t-d1", requestId: "q1", what: "command", at: "2026-12-20T10:05:00.000Z" },
    ],
    roomOrg: () => "orgA",
    botOrg: () => "orgA",
    botName: () => "Alpha",
    directory: {
      roleOf: (personId) => ROLES[personId] ?? null,
      mayOpen: (personId) => ROLES[personId] !== undefined,
      admins: () => ["carla"],
    },
    respond: async (threadId, _requestId, input) => void sent.push({ threadId, input }),
    answers: createAnswerStore({}),
    membersApprove: (roomId) => on.value.has(roomId),
  });
  return { requests, sent, rooms };
}
const accept: AnswerInput = { decision: "accept" };
const ask = (k: ReturnType<typeof kit>, who: Viewer, roomId = "r1") =>
  k.requests.answer(who, roomId, { threadId: `t-${roomId}`, requestId: "q1" }, accept);

test("off, only admins approve; on, the room's Members do too, and only that room's", async () => {
  const on = { value: new Set<string>() };
  const k = kit(on);
  assert.equal((await ask(k, viewer("ana"))).status, 403, "off: not even the one who asked");
  assert.equal(((await ask(k, viewer("bia"))).body as { code: string }).code, "admins-approve");
  on.value.add("r1");
  assert.equal((await ask(k, viewer("bia"))).status, 200, "on: another Member of the room approves");
  assert.deepEqual(k.sent, [{ threadId: "t-r1", input: accept }]);
  assert.equal((await ask(k, viewer("bia"), "r2")).status, 403, "the room next door didn't turn it on");
  assert.equal((await ask(k, viewer("vic"), "r2")).status, 403);
  on.value.add("r2");
  assert.equal(
    ((await ask(k, viewer("vic"), "r2")).body as { code: string }).code,
    "visitors-read",
    "a Visitor never approves",
  );
  assert.equal((await ask(k, viewer("carla"), "r2")).status, 200, "admins always");
});

test("what a Member sees follows the switch: mayAnswer and why, and Needs you reaches the one who asked", async () => {
  const on = { value: new Set<string>() };
  const k = kit(on);
  const view = async (who: Viewer) => (await k.requests.list(who, "r1"))![0]!;
  assert.deepEqual([(await view(viewer("bia"))).mayAnswer, (await view(viewer("bia"))).why], [false, "admins-approve"]);
  assert.deepEqual((await k.requests.home(viewer("ana"))).needs, [], "off: it falls to the admins");
  on.value.add("r1");
  assert.equal((await view(viewer("bia"))).mayAnswer, true);
  assert.equal((await view(viewer("bia"))).why, undefined);
  assert.equal((await view(viewer("vic"))).mayAnswer, false);
  const needs = (await k.requests.home(viewer("ana"))).needs;
  assert.equal(needs.length, 2, "on: it falls to whoever asked, a Member (in r1 and its discussion d1, never r2)");
  assert.ok(needs.every((one) => one.mayAnswer));
  assert.equal(answerRule("approval", "member", true).ok, true);
  assert.equal(answerRule("approval", "visitor", true).ok, false);
  assert.equal(answerRule("approval", "member").ok, false);
});

test("a channel's switch covers its discussions; a switch named on a discussion alone gives nothing", async () => {
  const on = { value: new Set<string>(["d1"]) };
  const k = kit(on);
  const view = async (who: Viewer) => (await k.requests.list(who, "d1"))![0]!;
  assert.equal(
    (await ask(k, viewer("bia"), "d1")).status,
    403,
    "the discussion follows its channel (off), not its own id",
  );
  on.value = new Set(["r1"]);
  assert.equal((await view(viewer("bia"))).mayAnswer, true, "on in the channel: the discussion's card is answerable");
  assert.equal((await view(viewer("vic"))).mayAnswer, false, "never a Visitor");
  assert.deepEqual(
    [...k.requests.pushAudience({ roomId: "d1", kind: "waiting", author: turn("ana").author, ask: "approval" }).people],
    ["ana"],
    "the push reaches the Member who asked",
  );
  assert.equal((await ask(k, viewer("bia"), "d1")).status, 200, "a Member of the channel approves in its discussion");
  assert.deepEqual(k.sent, [{ threadId: "t-d1", input: accept }], "only accept or decline, as anywhere");
  on.value = new Set();
  assert.equal((await view(viewer("bia"))).mayAnswer, false, "off again");
});

test("a card open when the admin moves the switch is told at once, as the person who sees it", async () => {
  const dir = testDir("members-approve-");
  const rules = createPrivateChatRules({ file: path.join(dir, "rules.json"), onChange: () => live.poke("r1") });
  const on = { value: new Set<string>() };
  const k = kit(on);
  const live: ReturnType<typeof createRoomLive> = createRoomLive({
    rooms: async () => k.rooms,
    replies: { forRoom: async () => new Map() },
    isBusy: () => false,
    requests: (who, id) => k.requests.list(who, id),
  });
  const written: string[] = [];
  const res = {
    writeHead: () => res,
    write: (chunk: unknown) => (written.push(String(chunk)), true),
    end: () => {},
    on: () => {},
    writableNeedDrain: false,
  } as unknown as ServerResponse;
  const principal = principalOf("bia", { bia: { [ORG_A]: { role: "member", rooms: ["r1"] } } });
  const verdict = await gated(principal, "GET", "/api/room-live", {
    world: { ...(await import("./fake-gate.mts")).world, roomOrg: () => ORG_A },
  });
  assert.ok(verdict.verdict.allow);
  const access = { scope: verdict.verdict.allow ? verdict.verdict.scope : null, viewer: viewer("bia") };
  const req = { on: () => {} } as unknown as IncomingMessage;
  await live.open(req, res, access, async () => access, { session: "s" });
  const requestsEvents = () =>
    written
      .join("")
      .split("\n\n")
      .filter((block) => block.startsWith("event: requests"))
      .map(
        (block) => JSON.parse(/^data: (.+)$/m.exec(block)![1]!).requests as { roomId?: string; mayAnswer: boolean }[],
      );
  live.poke("r1");
  await live.tick();
  assert.equal(requestsEvents().at(-1)?.[0]?.mayAnswer, false, "the card says only admins approve");
  on.value.add("r1");
  await rules.setMembersApprove("r1", true); // the admin's switch: it pokes the live channel
  await live.tick();
  assert.equal(requestsEvents().at(-1)?.[0]?.mayAnswer, true, "the same card, now answerable, without reloading");
  on.value.delete("r1");
  await rules.setMembersApprove("r1", false);
  await live.tick();
  assert.equal(requestsEvents().at(-1)?.[0]?.mayAnswer, false, "and back");
  live.closeAll();
  void serverOwner;
});
