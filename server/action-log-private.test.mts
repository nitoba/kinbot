// The action log (stage 4) and what must never reach it: through the real gate, scripted private chats and room approvals whose
// titles, messages, questions and tool arguments carry a canary; after all of it the log's files hold none.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { ACTION_LOG_DB, createActionLog, installActionLog } from "./action-log.mts";
import { createGate } from "./gate.mts";
import { ORG_A, request, world } from "./fake-gate.mts";
import { isGate, ORG_B, principalOf, privateKit, serverOwnerPrincipal } from "./fake-private-chats.mts";
import { createAnswerStore } from "./request-answers.mts";
import { createRoomRequests } from "./room-requests.mts";

const CANARY = "CANARY-7f3a";

function installed(t: TestContext) {
  const dir = mkdtempSync(path.join(tmpdir(), "action-log-private-"));
  const log = createActionLog({ keysDir: dir });
  installActionLog(log);
  t.after(() => {
    installActionLog(null);
    log.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const bytes = () =>
    readdirSync(dir)
      .filter((name) => name.startsWith(ACTION_LOG_DB))
      .map((name) => readFileSync(path.join(dir, name), "latin1"))
      .join("");
  return { log, bytes };
}

test("a private chat leaves only facts in the log, that it was opened and that an admin answered an approval: never whose, its title, a message or a time", async (t) => {
  const { log, bytes } = installed(t);
  const kit = await privateKit();
  t.after(kit.done);
  const made = await kit.call("ana", "POST", `/api/dm?org=${ORG_A}`, { slug: "alpha", title: `${CANARY} title` });
  assert.ok(!isGate(made) && made.status === 201, JSON.stringify(made));
  const chat = made.body.chat.id as string;
  await kit.chats.store.setMember(chat, "alpha", { threadId: `thread-${chat}`, status: "ready", runtimeMode: "auto" });
  await kit.call("ana", "POST", `/api/dm/${chat}/messages`, { text: `${CANARY} message` });
  // The bot asks to run a command with something private in it: the person and then an admin answer.
  kit.waiting.push({ threadId: `thread-${chat}`, requestId: "1", what: "command", at: new Date().toISOString() });
  await kit.call("ana", "POST", `/api/dm/${chat}/requests/1/approve`, { threadId: `thread-${chat}` });
  const approved = await kit.call("adm", "POST", `/api/dm-requests/${chat}/1/approve`, { threadId: `thread-${chat}` });
  assert.ok(!isGate(approved) && approved.status === 200, JSON.stringify(approved));
  await kit.call("ana", "PATCH", `/api/dm/${chat}`, { title: `${CANARY} renamed` });

  // A second request, refused by the admin; the chat's own person answering writes nothing.
  kit.waiting.push({ threadId: `thread-${chat}`, requestId: "2", what: "file-read", at: new Date().toISOString() });
  const denied = await kit.call("adm", "POST", `/api/dm-requests/${chat}/2/deny`, { threadId: `thread-${chat}` });
  assert.ok(!isGate(denied) && denied.status === 200, JSON.stringify(denied));

  const entries = log.page(ORG_A).entries.toReversed();
  assert.deepEqual(
    entries.map((entry) => [entry.actor.id, entry.kind, entry.subject, entry.details]),
    [
      ["ana", "privacy.chat-opened", { id: "alpha", name: "ALPHA" }, {}],
      // (owner's decision) The fact alone: who answered, its kind and the bot. Not Ana, not the chat, not when it asked.
      ["adm", "approval.private", null, { what: "command", bot: "ALPHA", approved: true }],
      ["adm", "approval.private", null, { what: "file-read", bot: "ALPHA", approved: false }],
    ],
  );
  assert.ok(!bytes().includes(chat), "not the chat's id");
  assert.ok(!bytes().includes(`thread-${chat}`), "not its conversation");
  assert.equal(log.page(ORG_B).entries.length, 0);
  assert.ok(!bytes().includes(CANARY));
});

test("the admins' switches for private chats and for who approves are written, only when they change", async (t) => {
  const { log } = installed(t);
  const kit = await privateKit();
  t.after(kit.done);
  const rules = `/api/organizations/${ORG_A}/private-chats`;
  await kit.call("adm", "PUT", rules, { bots: { alpha: true }, membersApprove: { roomA1: true } });
  await kit.call("adm", "PUT", rules, { bots: { alpha: true }, rooms: { roomA2: false } }); // as they are
  await kit.call("adm", "PUT", rules, { bots: { alpha: false }, membersApprove: { roomA1: false } });
  assert.deepEqual(
    log
      .page(ORG_A)
      .entries.toReversed()
      .map((entry) => [entry.actor.id, entry.kind, entry.subject?.id, entry.details.on]),
    [
      ["adm", "privacy.bot", "alpha", false],
      ["adm", "privacy.members-approve", "roomA1", true],
      ["adm", "privacy.bot", "alpha", true],
      ["adm", "privacy.members-approve", "roomA1", false],
    ],
  );
});

test("a room's approval is written by its kind, bot and room: never what it asked, and a question's answer not at all", async (t) => {
  const { log, bytes } = installed(t);
  const rooms = [
    {
      id: "roomA1",
      name: "Financeiro",
      members: [{ slug: "alpha", threadId: "t-alpha" }],
      formerMembers: [],
      turns: [],
    },
    {
      id: "disc",
      name: `${CANARY} discussion title`,
      parentId: "roomA1",
      members: [{ slug: "alpha", threadId: "t-disc" }],
      formerMembers: [],
      turns: [],
    },
  ];
  const waiting = [
    { threadId: "t-alpha", requestId: "1", what: "command", at: null, args: `rm ${CANARY}` },
    { threadId: "t-alpha", requestId: "2", what: "file-read", at: null },
    { threadId: "t-disc", requestId: "3", what: "file-change", at: null },
    { threadId: "t-alpha", requestId: "4", what: "user_input", at: null },
  ];
  const requests = createRoomRequests({
    rooms: async () => rooms as never,
    waiting: async () => waiting,
    roomOrg: () => ORG_A,
    botOrg: () => ORG_A,
    botName: () => "Contas a pagar",
    directory: { roleOf: () => "admin", mayOpen: () => true, admins: () => [] },
    respond: async () => {},
    answers: createAnswerStore({}),
    logged: true,
  });
  const viewer = { personId: "adm", name: "Bruno", serverOwner: false };
  const answer = (requestId: string, threadId: string, input: never | object, room = "roomA1") =>
    requests.answer(viewer, room, { threadId, requestId }, input as never);
  assert.equal((await answer("1", "t-alpha", { decision: "accept" })).status, 200);
  assert.equal((await answer("2", "t-alpha", { decision: "decline" })).status, 200);
  assert.equal((await answer("3", "t-disc", { decision: "accept" }, "disc")).status, 200);
  assert.equal((await answer("4", "t-alpha", { answers: { q: `${CANARY} answer` } })).status, 200);
  assert.deepEqual(
    log
      .page(ORG_A)
      .entries.toReversed()
      .map((entry) => [entry.actor.id, entry.kind, entry.details]),
    [
      ["adm", "approval.approved", { what: "command", bot: "Contas a pagar", room: "Financeiro" }],
      ["adm", "approval.denied", { what: "file-read", bot: "Contas a pagar", room: "Financeiro" }],
      ["adm", "approval.approved", { what: "file-change", bot: "Contas a pagar", room: "Financeiro" }],
    ],
  );
  assert.ok(!bytes().includes(CANARY));
});

test("through the gate the log is 404 for a member, a visitor and another organization, and only read", async () => {
  const gate = createGate({
    resolve: async () => who,
    world,
    log: () => {},
  });
  let who = serverOwnerPrincipal;
  const check = async (person: string | null, org: string, method = "GET") => {
    who = person === null ? serverOwnerPrincipal : principalOf(person);
    const { req, url } = request(method, `/api/organizations/${org}/log`);
    const verdict = await gate.check(req, url);
    return verdict.allow ? 200 : verdict.status;
  };
  assert.equal(await check(null, ORG_A), 200, "the server's owner");
  assert.equal(await check("adm", ORG_A), 200);
  assert.equal(await check("ana", ORG_A), 404, "a member");
  assert.equal(await check("vis", ORG_A), 404, "a visitor");
  assert.equal(await check("carl", ORG_A), 404, "another organization's");
  assert.equal(await check("adm", ORG_B), 404);
  assert.equal(await check("adm", ORG_A, "POST"), 404, "nothing writes to it from outside");
});
