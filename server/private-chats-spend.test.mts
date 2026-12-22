// (organizations stage 3) Private chats under the team's usage and limits: the real spend module (org-spend.mts) over a ledger the
// test fills, behind the real gate, the private chats' routes and their engine on a scripted T3. A person's message past their limit
// or the organization's is refused (429, with the zone the month turns in), a running turn stops when it crosses one, a bot can't
// start other work for them past it, and what a chat spends is that person's in their organization: the admin sees it only inside
// their total, never as a chat. The server owner's own conversations count for no organization.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import type { UsageEntry } from "./bot-usage.mts";
import { ORG_A, isGate, privateKit, type PrivateKit } from "./fake-private-chats.mts";
import { waitFor } from "./fake-room-runtime.mts";
import { createGuestToolGuard, guestToolNeed } from "./guest-turn-tools.mts";
import { privateChatAttributions } from "./room-author.mts";

const SECRET = "Quanto falta pagar ao fornecedor Acme?";
let counter = 0;
/** A finished turn in the usage ledger: `dollars` of input tokens (one million cost $1), today. */
const spent = (dollars: number, over: Partial<UsageEntry>): UsageEntry => ({
  key: `led-${++counter}`,
  day: new Date().toISOString().slice(0, 10),
  bot: "alpha",
  source: "bot",
  model: "priced",
  input: dollars * 1_000_000,
  cached: 0,
  cacheWrite: 0,
  output: 0,
  ...over,
});
const post = (kit: PrivateKit, who: string, chatId: string, text = SECRET) =>
  kit.call(who, "POST", `/api/dm/${chatId}/messages`, { text });
const nextMonth = () => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString();
};

test("a member at their limit can't write in a private chat: 429 person-limit with when it turns and the zone", async (t) => {
  const kit = await privateKit();
  t.after(kit.done);
  const chat = await kit.chatFor("ana", ORG_A, "alpha");
  // Ana's earlier talk in this chat cost $5: by its thread it is hers.
  kit.ledger.push(spent(5, { thread: `thread-${chat.id}`, run: "dm-run-1" }));
  await kit.spend.setLimit(ORG_A, { scope: "person", id: "ana", limitUsd: 5 });
  const answer = await post(kit, "ana", chat.id);
  assert.ok(!isGate(answer));
  assert.equal(answer.status, 429, JSON.stringify(answer.body));
  assert.equal(answer.body.code, "spend-limit");
  assert.equal(answer.body.reason, "person-limit");
  assert.equal(answer.body.resetsAt, nextMonth());
  assert.equal(answer.body.zone, "UTC");
  assert.equal((await kit.chats.get(chat.id))!.turns.length, 0, "the message wasn't taken");
  assert.equal(kit.runtime.dispatched.length, 0, "no bot ran");
  // Another person of the organization, under no limit, still talks.
  const bias = await kit.chatFor("bia", ORG_A, "alpha2");
  const theirs = await post(kit, "bia", bias.id, "oi");
  assert.ok(!isGate(theirs) && theirs.status === 202, JSON.stringify(theirs));
});

test("the organization's limit stops private chats too, whoever spent it", async (t) => {
  const kit = await privateKit();
  t.after(kit.done);
  const chat = await kit.chatFor("ana", ORG_A, "alpha");
  // Bia spent $3 in a room of the organization: the room's turn says it was hers.
  kit.roomTurns.roomA2 = [
    { author: { personId: "bia", name: "Bia", serverOwner: false, role: "member" }, runs: [{ runId: "room-run" }] },
  ];
  kit.ledger.push(spent(3, { run: "room-run", thread: "th-roomA2-alpha2", bot: "alpha2" }));
  await kit.spend.setLimit(ORG_A, { scope: "org", limitUsd: 3 });
  const answer = await post(kit, "ana", chat.id);
  assert.ok(!isGate(answer));
  assert.equal(answer.status, 429, JSON.stringify(answer.body));
  assert.equal(answer.body.reason, "org-limit");
  assert.equal(answer.body.zone, "UTC");
  assert.equal(kit.runtime.dispatched.length, 0);
});

test("a limit that applies but can't be checked refuses (not-checked), and so does a gate that throws", async (t) => {
  const kit = await privateKit();
  t.after(kit.done);
  const chat = await kit.chatFor("ana", ORG_A, "alpha");
  kit.down.ledger = true;
  await kit.spend.setLimit(ORG_A, { scope: "person", id: "ana", limitUsd: 50 });
  const answer = await post(kit, "ana", chat.id);
  assert.ok(!isGate(answer));
  assert.equal(answer.status, 429, JSON.stringify(answer.body));
  assert.equal(answer.body.code, "spend-limit");
  assert.equal(answer.body.reason, "not-checked");
  assert.match(answer.body.error, /couldn't check/);
  assert.equal(kit.runtime.dispatched.length, 0);
  // Read again, the same limit is far off: the message runs.
  kit.down.ledger = false;
  await kit.spend.refresh({ fresh: true });
  const later = await post(kit, "ana", chat.id, "oi");
  assert.ok(!isGate(later) && later.status === 202, JSON.stringify(later));

  const throwing = await privateKit({
    spendGate: {
      check: async () => {
        throw new Error("ledger unreadable");
      },
    },
  });
  t.after(throwing.done);
  const other = await throwing.chatFor("ana", ORG_A, "alpha");
  const refused = await post(throwing, "ana", other.id);
  assert.ok(!isGate(refused));
  assert.equal(refused.status, 429);
  assert.equal(refused.body.reason, "not-checked");
  assert.doesNotMatch(JSON.stringify(refused.body), /ledger unreadable/, "the error's own words stay in the log");
  assert.equal((await throwing.chats.get(other.id))!.turns.length, 0);
  assert.equal(throwing.runtime.dispatched.length, 0);
});

test("a running private-chat turn is stopped when it crosses the person's limit", async (t) => {
  const kit = await privateKit();
  t.after(kit.done);
  const chat = await kit.chatFor("ana", ORG_A, "alpha");
  const thread = `thread-${chat.id}`;
  await kit.spend.setLimit(ORG_A, { scope: "person", id: "ana", limitUsd: 5 });
  // T3's live figures: the run's provider turn has used $9 so far, and is still running.
  const call = kit.runtime.call.bind(kit.runtime);
  (kit.runtime as any).call = async (tag: string, payload: any) => {
    const projection = await call(tag, payload);
    if (tag !== "orchestration.getThreadProjection" || !projection.runs?.[0]) return projection;
    const runId = projection.runs[0].id;
    return {
      ...projection,
      thread: { id: payload.threadId },
      attempts: [{ id: "attempt-1", runId }],
      providerTurns: [
        {
          id: "pt-1",
          runAttemptId: "attempt-1",
          status: "running",
          model: "priced",
          tokenUsage: { inputTokens: 9_000_000, outputTokens: 0 },
        },
      ],
    };
  };
  const sent = await post(kit, "ana", chat.id);
  assert.ok(!isGate(sent) && sent.status === 202, JSON.stringify(sent));
  await waitFor(async () => (await kit.chats.get(chat.id))!.turns[0]!.status !== "running", "the turn ends");
  assert.ok(
    kit.runtime.dispatched.some((command: any) => command.type === "thread.stop" && command.threadId === thread),
    "the run was stopped",
  );
  const turn = (await kit.chats.get(chat.id))!.turns[0]!;
  assert.ok(turn.skipped?.some((one) => one.slug === "alpha" && one.reasons.includes("person-limit")));
});

test("what a private chat spends is its person's: in their own use and the admin's row for them, never as a chat", async (t) => {
  const kit = await privateKit();
  t.after(kit.done);
  const chat = await kit.chatFor("ana", ORG_A, "alpha");
  const sent = await post(kit, "ana", chat.id);
  assert.ok(!isGate(sent) && sent.status === 202);
  await waitFor(() => kit.runtime.dispatched.length === 1, "the dispatch");
  kit.runtime.complete(`thread-${chat.id}`, "Faltam R$ 8.430,00.");
  await waitFor(async () => (await kit.chats.get(chat.id))!.turns[0]!.status === "done", "the turn");
  const runId = (await kit.chats.get(chat.id))!.turns[0]!.runs[0]!.runId!;
  // The ledger names the run and its thread: $4 for the chat's turn, and $1 more in a delegation the chat's run opened.
  kit.ledger.push(spent(4, { run: runId, thread: `thread-${chat.id}` }), spent(1, { thread: "child-of-chat" }));
  await kit.chats.store.setTurnRun(chat.id, (await kit.chats.get(chat.id))!.turns[0]!.id, {
    slug: "alpha",
    runId,
    childThreadIds: ["child-of-chat"],
  });
  await kit.spend.refresh({ fresh: true });

  const view = await kit.spend.view(ORG_A);
  assert.equal(view.people.find((one) => one.personId === "ana")?.usd, 5, "the chat's dollars are Ana's");
  assert.equal(view.org.usd, 5);
  assert.ok(
    view.rooms.every((room) => room.usd === 0),
    "and no room's",
  );
  const own = await kit.spend.ownView("ana", [{ orgId: ORG_A, name: "A" }]);
  assert.equal(own.orgs[0]!.usd, 5, "her own use counts it");
  for (const text of [JSON.stringify(view), JSON.stringify(own)])
    for (const secret of [chat.id, `thread-${chat.id}`, "child-of-chat", runId, "Acme", "8.430", "privateChat"])
      assert.ok(!text.includes(secret), secret);
  // What the spend file keeps of a turn is whose it was: no chat id, no word of it.
  await kit.spend.setLimit(ORG_A, { scope: "org", limitUsd: 100 }); // writes the file now
  const kept = JSON.parse(await readFile(path.join(kit.dir, "org-spend.json"), "utf8"));
  for (const attribution of Object.values(kept.attributed))
    assert.deepEqual(attribution, { orgId: ORG_A, roomId: null, personId: "ana", privateChat: true });
  for (const secret of [chat.id, "Acme", "8.430"]) assert.ok(!JSON.stringify(kept.attributed).includes(secret), secret);
});

test("a bot in a private chat can't delegate past the person's limit, nor ever message another thread for them", async (t) => {
  const kit = await privateKit();
  t.after(kit.done);
  const chat = await kit.chatFor("ana", ORG_A, "alpha");
  kit.ledger.push(spent(5, { thread: `thread-${chat.id}` }));
  const sent = await post(kit, "ana", chat.id);
  assert.ok(!isGate(sent) && sent.status === 202, "under the limit when it started");
  await waitFor(() => kit.runtime.dispatched.length === 1, "the dispatch");
  const guard = createGuestToolGuard(async () => await kit.chats.list(), {
    check: (attribution) => kit.spend.gate.check(attribution),
    orgOf: () => null, // a private chat is never a room's: its organization is the chat's own
  });
  const ask = async (tool: string) => await guard("alpha", guestToolNeed(tool), tool);
  assert.equal(await ask("delegate_task"), null, "under the limit");
  // (custom roles) Another thread's run can't be told to be theirs: only an admin has a bot write there.
  for (const tool of ["t3_thread_send", "t3_thread_launch"])
    assert.match((await ask(tool)) ?? "", /only an admin/, tool);
  await kit.spend.setLimit(ORG_A, { scope: "person", id: "ana", limitUsd: 5 });
  assert.match((await ask("delegate_task")) ?? "", /reached their limit/);
  // A delegated task's thread is the chat's person's from its first read.
  const source = privateChatAttributions(await kit.chats.list());
  await kit.chats.store.setTurnRun(chat.id, (await kit.chats.get(chat.id))!.turns[0]!.id, {
    slug: "alpha",
    runId: "r-1",
    childThreadIds: ["delegated-thread"],
  });
  assert.equal(source({ thread: "delegated-thread" }), null, "a read from before the delegation");
  assert.deepEqual(privateChatAttributions(await kit.chats.list())({ thread: "delegated-thread" }), {
    orgId: ORG_A,
    roomId: null,
    personId: "ana",
    privateChat: true,
  });
});

test("the server owner is unaffected: their own conversations count for no organization and stop no private chat", async (t) => {
  const kit = await privateKit();
  t.after(kit.done);
  const chat = await kit.chatFor("ana", ORG_A, "alpha");
  // The owner's own talk with the bot (its main thread): $50, nobody's in the organization.
  kit.ledger.push(spent(50, { thread: "main-alpha", run: "owner-run" }));
  await kit.spend.setLimit(ORG_A, { scope: "org", limitUsd: 10 });
  const view = await kit.spend.view(ORG_A);
  assert.equal(view.org.usd, 0);
  assert.equal(view.other.usd, 0);
  const answer = await post(kit, "ana", chat.id, "oi");
  assert.ok(!isGate(answer) && answer.status === 202, JSON.stringify(answer));
  // And the owner has no private chat of a person to reach, limited or not.
  const owner = await post(kit, "server-owner", chat.id, "oi");
  assert.ok(isGate(owner) || owner.status === 404, JSON.stringify(owner));
});
