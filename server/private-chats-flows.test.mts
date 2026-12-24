// (organizations stage 3, front 1) What a private chat does around its conversation: a memory the bot asks to keep waits for the
// person's yes, an approval it raises reaches the admins without a word of the chat, the tools of a private turn are the person's
// role's, and the admin's switches are the admins'.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ORG_A, ORG_B, isGate, privateKit } from "./fake-private-chats.mts";
import { waitFor } from "./fake-room-runtime.mts";
import { createGuestToolGuard, guestToolNeed } from "./guest-turn-tools.mts";
import { PRIVATE_FILES } from "./room-preamble.mts";
import { KEEP_MS, UNSURE_MESSAGE } from "./private-memory.mts";

const SECRET = "o fornecedor Acme trocou de CNPJ";
type Saved = { slug: string; args: Record<string, unknown>; by: { name: string } };
const savedOf = (kit: { remembered: unknown[] }) => kit.remembered as Saved[];

async function talking(kit: Awaited<ReturnType<typeof privateKit>>, person: string, slug: string, text = SECRET) {
  const chat = await kit.chatFor(person, ORG_A, slug);
  const sent = await kit.call(person, "POST", `/api/dm/${chat.id}/messages`, { text });
  assert.ok(!isGate(sent) && sent.status === 202, JSON.stringify(sent));
  await waitFor(() => kit.runtime.dispatched.some((one) => one.threadId === `thread-${chat.id}`), "the dispatch");
  const prompt = JSON.stringify(kit.runtime.dispatched.find((one) => one.threadId === `thread-${chat.id}`));
  assert.ok(prompt.includes(PRIVATE_FILES), "the bot is told to keep it out of the files its other conversations read");
  return chat;
}

test("a memory the bot asks to keep in a private chat waits for the person: nothing reaches the memory until they say yes", async (t) => {
  const kit = await privateKit();
  t.after(kit.done);
  const chat = await talking(kit, "ana", "alpha");
  const held = await kit.memory.hold("alpha", { text: "O fornecedor Acme mudou o CNPJ.", everyBot: true });
  assert.equal(held.held, true);
  assert.match((held as { message: string }).message, /waits for the person's yes/);
  assert.deepEqual(kit.remembered, [], "not in the memory, so not in the ledger an admin reads");
  const view = await kit.call("ana", "GET", `/api/dm/${chat.id}`);
  assert.ok(!isGate(view));
  assert.equal(view.body.chat.memory.length, 1);
  assert.equal(view.body.chat.memory[0].text, "O fornecedor Acme mudou o CNPJ.");
  assert.equal(view.body.chat.memory[0].everyBot, true);
  // Another person, an admin and the server's owner can neither see it nor decide it.
  const id = view.body.chat.memory[0].id as string;
  for (const who of ["bia", "adm", "server-owner"]) {
    const answer = await kit.call(who, "POST", `/api/dm/${chat.id}/memory/${id}/keep`, {});
    assert.equal(isGate(answer) ? answer.gate : answer.status, 404, who);
  }
  assert.deepEqual(kit.remembered, []);
  // Yes: saved as the bot's own call would have been, once.
  const kept = await kit.call("ana", "POST", `/api/dm/${chat.id}/memory/${id}/keep`, {});
  assert.ok(!isGate(kept) && kept.status === 200);
  assert.equal(savedOf(kit).length, 1);
  assert.equal(savedOf(kit)[0]!.slug, "alpha");
  assert.equal(savedOf(kit)[0]!.args.text, "O fornecedor Acme mudou o CNPJ.");
  assert.equal(savedOf(kit)[0]!.args.everyBot, true);
  assert.equal(savedOf(kit)[0]!.by.name, "Ana Beatriz");
  const twice = await kit.call("ana", "POST", `/api/dm/${chat.id}/memory/${id}/keep`, {});
  assert.ok(!isGate(twice) && twice.status === 404, "a card is decided once");
  assert.equal(savedOf(kit).length, 1);
});

test("security: a memory call is never placed in another person's chat when two chats with the bot run at once", async (t) => {
  const kit = await privateKit();
  t.after(kit.done);
  const ana = await talking(kit, "ana", "alpha", "Ana's own words");
  const adm = await talking(kit, "adm", "alpha", "Bruno's own words");
  const held = await kit.memory.hold("alpha", { text: "Ana está negociando salário com outra empresa" });
  assert.equal(held.held, true);
  assert.equal((held as { refused?: true }).refused, true, "refused, not kept");
  assert.deepEqual(await kit.memory.list(ana.id), []);
  assert.deepEqual(await kit.memory.list(adm.id), [], "never in the other person's chat");
  assert.deepEqual(kit.remembered, [], "nor in the bot's memory");
});

test("security: a memory call is refused while the bot also runs something else (a room, its main thread, a routine)", async (t) => {
  const kit = await privateKit();
  t.after(kit.done);
  const chat = await talking(kit, "ana", "alpha");
  kit.busyElsewhere.add("alpha");
  const held = await kit.memory.hold("alpha", { text: "Fato de outra conversa." });
  assert.deepEqual(held, { held: true, refused: true, message: UNSURE_MESSAGE });
  assert.deepEqual(await kit.memory.list(chat.id), []);
  assert.deepEqual(kit.remembered, []);
  // The bot doing nothing else: the call is the chat's again.
  kit.busyElsewhere.delete("alpha");
  assert.equal((await kit.memory.hold("alpha", { text: "Fato desta conversa." })).held, true);
  assert.equal((await kit.memory.list(chat.id)).length, 1);
});

test("a memory the person declines, or never decides, is never kept", async (t) => {
  let clock = Date.parse("2026-12-01T10:00:00Z");
  const kit = await privateKit({ nowMs: () => clock });
  t.after(kit.done);
  const chat = await talking(kit, "ana", "alpha");
  await kit.memory.hold("alpha", { text: "Fato um." });
  await kit.memory.hold("alpha", { text: "Fato dois." });
  const [one] = await kit.memory.list(chat.id);
  const declined = await kit.call("ana", "POST", `/api/dm/${chat.id}/memory/${one!.id}/decline`, {});
  assert.ok(!isGate(declined) && declined.status === 200);
  assert.deepEqual(kit.remembered, []);
  assert.equal((await kit.memory.list(chat.id)).length, 1);
  clock += KEEP_MS + 1000; // undecided: gone, and never stored
  assert.deepEqual(await kit.memory.list(chat.id), []);
  assert.deepEqual(kit.remembered, []);
});

test("a call that isn't a private chat's goes on as before, and a bot with no chat running holds nothing", async (t) => {
  const kit = await privateKit();
  t.after(kit.done);
  assert.deepEqual(await kit.memory.hold("alpha", { text: "No chat is running." }), { held: false });
  await talking(kit, "ana", "alpha");
  assert.deepEqual(await kit.memory.hold("alpha2", { text: "Another bot's." }), { held: false });
  assert.deepEqual(await kit.memory.hold("alpha", { text: "" }), {
    held: true,
    message: "text is required: one short fact, in your own words. Nothing was kept.",
  });
});

test("in a private chat a member's bot may ask to remember (held for their yes), but nothing else an admin's role would do", async (t) => {
  const kit = await privateKit();
  t.after(kit.done);
  await talking(kit, "ana", "alpha");
  const guard = createGuestToolGuard(async () => await kit.chats.list());
  assert.equal(
    await guard("alpha", guestToolNeed("memory_remember"), "memory_remember"),
    null,
    "held for the person's yes",
  );
  for (const tool of ["vault_list", "self_change_instructions", "schedule_task", "memory_remember"])
    assert.match(
      (await guard("alpha", guestToolNeed(tool))) ?? "",
      /an admin/,
      `${tool} asks an admin's role without the exception`,
    );
  for (const tool of ["vault_list", "self_change_instructions", "schedule_task"])
    assert.match(
      (await guard("alpha", guestToolNeed(tool), tool)) ?? "",
      /an admin/,
      `${tool} is an admin's even in a private chat`,
    );
  assert.match((await guard("alpha", guestToolNeed("bot_create"), "bot_create")) ?? "", /server's owner/);
  // The same person in a room: no exception.
  const inRoom = [
    {
      id: "roomA1",
      members: [{ slug: "alpha" }],
      turns: [{ status: "running", author: { personId: "ana", name: "Ana", serverOwner: false, role: "member" } }],
    },
  ];
  const roomGuard = createGuestToolGuard(async () => inRoom);
  assert.match((await roomGuard("alpha", guestToolNeed("memory_remember"), "memory_remember")) ?? "", /an admin/);
});

test("an approval from a private chat reaches the admins without a word of it; the person sees it in their chat", async (t) => {
  const kit = await privateKit();
  t.after(kit.done);
  const chat = await talking(kit, "ana", "alpha", "Pague R$ 1.240,00 ao fornecedor Acme");
  kit.waiting.push({ threadId: `thread-${chat.id}`, requestId: "1", what: "command", at: "2026-12-20T10:00:00.000Z" });
  const mine = await kit.call("ana", "GET", `/api/dm/${chat.id}/requests`);
  assert.ok(!isGate(mine) && mine.status === 200);
  assert.equal(mine.body.requests.length, 1);
  assert.equal(mine.body.requests[0].mayAnswer, false, "a member never approves");
  assert.equal(mine.body.requests[0].why, "admins-approve");
  assert.equal(mine.body.requests[0].threadId, `thread-${chat.id}`, "the same shape as a room's");
  // The admin's Needs you: who asked and what the bot wants to do. Nothing of the conversation.
  const needs = await kit.requests.privateNeeds({ personId: "adm", name: "Bruno", serverOwner: false });
  assert.equal(needs.length, 1);
  assert.equal(needs[0]!.private, true);
  assert.equal(needs[0]!.roomName, "");
  assert.equal(needs[0]!.askedBy?.name, "Ana Beatriz");
  assert.equal(needs[0]!.what, "command");
  assert.equal(needs[0]!.mayAnswer, true);
  assert.equal(needs[0]!.at, null, "security: not even when the chat was active");
  assert.doesNotMatch(JSON.stringify(needs), /Pague|Acme|R\$|a-sos|20\d\d-\d\d-\d\dT/);
  // Not for a member, another person, nor the server's owner (whose Needs you is T3's).
  assert.deepEqual(await kit.requests.privateNeeds({ personId: "bia", name: "Bia", serverOwner: false }), []);
  assert.deepEqual(await kit.requests.privateNeeds({ personId: "server-owner", name: "O", serverOwner: true }), []);
  // The person can't approve their own; nobody can through the chat's own routes but them.
  const own = await kit.call("ana", "POST", `/api/dm/${chat.id}/requests/1/approve`, { threadId: `thread-${chat.id}` });
  assert.ok(!isGate(own) && own.status === 403);
  assert.equal(own.body.code, "admins-approve");
  const sneaky = await kit.call("adm", "GET", `/api/dm/${chat.id}/requests`);
  assert.ok(isGate(sneaky) && sneaky.gate === 404, "an admin doesn't open the chat's own routes");
  // A member can't answer an approval at the admins' route; a visitor and another organization neither.
  for (const who of ["ana", "bia", "vis", "carl", "server-owner-no-chat"])
    assert.ok(
      isGate(await kit.call(who, "POST", `/api/dm-requests/${chat.id}/1/approve`, { threadId: `thread-${chat.id}` })),
      who,
    );
  assert.deepEqual(kit.responded, []);
  // An admin approves: only "accept" reaches T3. The second admin to try is told who was first.
  kit.held.dee = { [ORG_A]: { role: "admin", rooms: [] } };
  const done = await kit.call("adm", "POST", `/api/dm-requests/${chat.id}/1/approve`, {
    threadId: `thread-${chat.id}`,
    decision: "always",
  });
  assert.ok(!isGate(done) && done.status === 200, JSON.stringify(done));
  assert.deepEqual(kit.responded, [{ threadId: `thread-${chat.id}`, requestId: "1", input: { decision: "accept" } }]);
  const late = await kit.call("dee", "POST", `/api/dm-requests/${chat.id}/1/deny`, { threadId: `thread-${chat.id}` });
  assert.ok(!isGate(late) && late.status === 409);
  assert.equal(late.body.code, "already-answered");
  assert.equal(late.body.answered.by.name, "Bruno");
  assert.equal(kit.responded.length, 1);
  // The admin's answer to a question is never taken here: a private question is its person's.
  const question = await kit.call("adm", "POST", `/api/dm-requests/${chat.id}/1/approve`, { threadId: "x" });
  assert.ok(!isGate(question));
});

test("an approval's push reaches the admins (and the server's owner) with no word of the chat", async (t) => {
  const kit = await privateKit();
  t.after(kit.done);
  const chat = await talking(kit, "ana", "alpha", "texto privado");
  await kit.notifier({
    title: "x",
    body: "texto privado",
    url: "/",
    room: chat.id,
    kind: "waiting",
    speaker: "alpha",
    ask: "approval",
    author: (await kit.chats.get(chat.id))!.turns[0]!.author ?? null,
  });
  const to = kit.pushes.map(
    (one) => [...one.to.audience.people].toSorted().join(",") + (one.to.audience.owner ? "+owner" : ""),
  );
  // The admins, and the server's owner (who hears every approval). The person who asked is a member: it waits in their chat.
  assert.deepEqual(to, ["adm+owner"]);
  assert.equal(kit.pushes[0]!.push.body, "Waiting for an approval");
  assert.doesNotMatch(JSON.stringify(kit.pushes), /texto privado/);
});

test("the admin's switches are the admins': a member can't read or set them, another organization's rooms aren't theirs, and a set is told", async (t) => {
  const kit = await privateKit();
  t.after(kit.done);
  for (const who of ["ana", "vis", "carl"]) {
    const read = await kit.call(who, "GET", `/api/organizations/${ORG_A}/private-chats`);
    assert.ok(isGate(read) && read.gate === 404, who);
    const set = await kit.call(who, "PUT", `/api/organizations/${ORG_A}/private-chats`, {
      membersApprove: { roomA1: true },
    });
    assert.ok(isGate(set) && set.gate === 404, who);
  }
  assert.equal(kit.rules.membersApprove("roomA1"), false);
  const set = await kit.call("adm", "PUT", `/api/organizations/${ORG_A}/private-chats`, {
    bots: { alpha: true },
    rooms: { roomA2: true },
    membersApprove: { roomA1: true },
  });
  assert.ok(!isGate(set) && set.status === 200, JSON.stringify(set));
  assert.equal(set.body.rules.bots.alpha.by, "Bruno");
  assert.deepEqual(set.body.rules.membersApprove, ["roomA1"]);
  assert.ok(kit.lived.includes("roomA1"), "the live channels look again: an open card follows the switch");
  assert.equal(kit.rules.botOff("alpha")?.scope, "bot");
  // Not another organization's bot or room, and nothing at all is changed when one is named.
  const foreign = await kit.call("adm", "PUT", `/api/organizations/${ORG_A}/private-chats`, {
    bots: { bravo: true },
    rooms: { roomA1: true },
  });
  assert.ok(!isGate(foreign) && foreign.status === 404);
  assert.equal(kit.rules.roomOff("roomA1"), null);
  const wrong = await kit.call("adm", "PUT", `/api/organizations/${ORG_A}/private-chats`, { bots: { alpha: "yes" } });
  assert.ok(!isGate(wrong) && wrong.status === 400);
  // Off again, and the read shows only this organization's.
  await kit.call("adm", "PUT", `/api/organizations/${ORG_A}/private-chats`, { bots: { alpha: false } });
  await kit.rules.setBot("bravo", true, { personId: "x", name: "X" });
  const read = await kit.call("adm", "GET", `/api/organizations/${ORG_A}/private-chats`);
  assert.ok(!isGate(read));
  assert.deepEqual(Object.keys(read.body.rules.bots), []);
  assert.equal(
    isGate(await kit.call("adm", "GET", `/api/organizations/${ORG_B}/private-chats`)),
    true,
    "an admin of A has no say over B",
  );
});

test("an admin who stopped being one while the switches were on their way sets none", async (t) => {
  const kit = await privateKit();
  t.after(kit.done);
  const set = await kit.call("adm", "PUT", `/api/organizations/${ORG_A}/private-chats`, {
    get bots() {
      kit.held.adm = {};
      return { alpha: true };
    },
  });
  assert.ok(!isGate(set) && set.status === 404, JSON.stringify(set));
  assert.equal(kit.rules.botOff("alpha"), null);
});
