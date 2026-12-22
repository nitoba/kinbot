// (organizations stage 3, front 1) A private chat is its person's alone: the gate and the routes keep every other person, the admins and
// the server's owner out of it (list, read, write, stop, files, requests, memory, live), and what it does for its person works.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ORG_A, ORG_B, isGate, privateKit, type PrivateKit } from "./fake-private-chats.mts";
import { waitFor } from "./fake-room-runtime.mts";
import { noPermissions } from "../shared/permissions.mts";

const KEY = "0123456789abcdef0123456789abcdef";
type Answer = Awaited<ReturnType<PrivateKit["call"]>>;
/** What the person sees of an answer: its status, or the gate's refusal. */
const code = (answer: Answer) => (isGate(answer) ? answer.gate : answer.status);
const OK = 200;

/** Every route a chat has, as a person other than its owner might try it. */
const routesOf = (id: string): [string, string, unknown?][] => [
  ["GET", `/api/dm/${id}`],
  ["PATCH", `/api/dm/${id}`, { title: "x" }],
  ["DELETE", `/api/dm/${id}`],
  ["POST", `/api/dm/${id}/messages`, { text: "hello" }],
  ["POST", `/api/dm/${id}/stop`, {}],
  ["POST", `/api/dm/${id}/files?name=a.txt`],
  ["GET", `/api/dm/${id}/files/${KEY}`],
  ["GET", `/api/dm/${id}/requests`],
  ["POST", `/api/dm/${id}/requests/r1/approve`, { threadId: "t" }],
  ["POST", `/api/dm/${id}/requests/r1/answer`, { threadId: "t", dismiss: true }],
  ["POST", `/api/dm/${id}/memory/0123456789ab/keep`, {}],
  ["POST", `/api/dm/${id}/memory/0123456789ab/decline`, {}],
];

test("nobody but the chat's own person reads, writes, stops, deletes or downloads from it: members, admins, the organization's owner, the server's owner", async (t) => {
  const kit = await privateKit();
  t.after(kit.done);
  const chat = await kit.chatFor("ana", ORG_A, "alpha");
  kit.held.adm![ORG_A]!.role = "admin";
  kit.held.own = { [ORG_A]: { role: "owner", rooms: [] } };
  for (const who of ["bia", "adm", "own", "vis", "carl", "nobody", "server-owner"])
    for (const [method, address, body] of routesOf(chat.id)) {
      const answer = await kit.call(who, method, address, body);
      assert.equal(code(answer), 404, `${who} ${method} ${address}`);
    }
  // Nothing happened to it, and nothing was said.
  const after = (await kit.chats.get(chat.id))!;
  assert.equal(after.turns.length, 0);
  assert.equal(kit.runtime.dispatched.length, 0);
  assert.deepEqual(kit.deleted, []);
});

test("a person lists only their own chats and bots, an admin's list has none of anybody else's", async (t) => {
  const kit = await privateKit();
  t.after(kit.done);
  const ana = await kit.chatFor("ana", ORG_A, "alpha");
  await kit.chatFor("bia", ORG_A, "alpha2");
  const adm = await kit.chatFor("adm", ORG_A, "alpha2");
  const list = async (who: string) => {
    const answer = await kit.call(who, "GET", "/api/dm");
    assert.ok(!isGate(answer), who);
    return answer.body.organizations as { orgId: string; bots: { slug: string }[]; chats: { id: string }[] }[];
  };
  assert.deepEqual(
    (await list("ana")).flatMap((org) => org.chats.map((chat) => chat.id)),
    [ana.id],
  );
  assert.deepEqual(
    (await list("adm")).flatMap((org) => org.chats.map((chat) => chat.id)),
    [adm.id],
    "an admin sees only their own",
  );
  assert.deepEqual(await list("server-owner"), [], "the server's owner has no private chats in the app");
  assert.deepEqual(
    (await list("carl")).map((org) => org.orgId),
    [ORG_B],
  );
  assert.equal(code(await kit.call("vis", "GET", "/api/dm")), 404, "a visitor has no private chats at all");
  assert.equal(code(await kit.call("nobody", "GET", "/api/dm")), 404);
  assert.equal(code(await kit.call({ kind: "anonymous" }, "GET", "/api/dm")), 401);
  assert.equal(code(await kit.call({ kind: "bot", slug: "alpha" }, "GET", "/api/dm")), 401);
  // Nothing of any chat is in the list but its own line: no message, no thread.
  const text = JSON.stringify(await list("ana"));
  assert.doesNotMatch(text, /thread|runId|messageId/);
});

test("a person starts a chat with a bot of their rooms; a bot of another room, organization or one that can't be shared is not found", async (t) => {
  const kit = await privateKit();
  t.after(kit.done);
  const made = await kit.call("ana", "POST", `/api/dm?org=${ORG_A}`, { slug: "alpha", title: "Faturas" });
  assert.ok(!isGate(made) && made.status === 201);
  assert.equal(made.body.chat.slug, "alpha");
  assert.equal(made.body.chat.title, "Faturas");
  assert.equal(made.body.chat.closed, null);
  assert.equal(code(await kit.call("ana", "POST", `/api/dm?org=${ORG_A}`, { slug: "alpha2" })), 404);
  assert.equal(code(await kit.call("ana", "POST", `/api/dm?org=${ORG_A}`, { slug: "bravo" })), 404);
  assert.equal(code(await kit.call("ana", "POST", `/api/dm?org=${ORG_B}`, { slug: "bravo" })), 404, "no role in B");
  assert.equal(code(await kit.call("ana", "POST", `/api/dm?org=${ORG_A}`, { slug: "cdx" })), 409, "can't be shared");
  assert.equal(code(await kit.call("vis", "POST", `/api/dm?org=${ORG_A}`, { slug: "alpha" })), 404, "a visitor");
  assert.equal(code(await kit.call("server-owner", "POST", `/api/dm?org=${ORG_A}`, { slug: "alpha" })), 404);
  assert.equal(code(await kit.call("ana", "POST", "/api/dm", { slug: "alpha" })), 404, "the organization is named");
});

test("a message goes to the bot as a private chat, is recorded as the person's, and answered", async (t) => {
  const kit = await privateKit();
  t.after(kit.done);
  const chat = await kit.chatFor("ana", ORG_A, "alpha");
  const sent = await kit.call("ana", "POST", `/api/dm/${chat.id}/messages`, { text: "Quanto falta pagar?" });
  assert.ok(!isGate(sent) && sent.status === 202, JSON.stringify(sent));
  assert.equal(sent.body.turn.text, "Quanto falta pagar?");
  assert.equal(sent.body.turn.author.name, "Ana Beatriz");
  assert.equal(sent.body.turn.author.role, "member");
  await waitFor(() => kit.runtime.dispatched.length === 1, "the dispatch");
  const prompt: string = kit.runtime.dispatched[0].text;
  assert.match(prompt, /private chat with Ana Beatriz \(Member\)/);
  assert.match(prompt, /Nobody else sees this conversation/);
  assert.match(prompt, /person> Quanto falta pagar\?/);
  assert.doesNotMatch(prompt, /in this room|shared conversation|a person in this room/);
  kit.runtime.complete(`thread-${chat.id}`, "Faltam R$ 8.430,00.");
  await waitFor(async () => (await kit.chats.get(chat.id))!.turns[0]!.status === "done", "the turn");
  const read = await kit.call("ana", "GET", `/api/dm/${chat.id}`);
  assert.ok(!isGate(read) && read.status === OK);
  assert.equal(read.body.chat.turns[0].replies[0].text, "Faltam R$ 8.430,00.");
  assert.equal(read.body.chat.turns[0].replies[0].status, "done");
  // The same reduced view a room has: no thread, run or message id, no model, no prompt.
  assert.doesNotMatch(JSON.stringify(read.body), /thread-|run-|messageId|runId|threadId|Nobody else sees/);
  await waitFor(() => kit.pushed.length > 0, "the push");
  assert.deepEqual(
    kit.pushed.map((push) => push.kind),
    ["finished"],
  );
});

test("a push of a private chat carries no word of it, and only its person hears a reply", async (t) => {
  const kit = await privateKit();
  t.after(kit.done);
  const chat = await kit.chatFor("ana", ORG_A, "alpha");
  await kit.call("ana", "POST", `/api/dm/${chat.id}/messages`, { text: "segredo da empresa" });
  await waitFor(() => kit.runtime.dispatched.length === 1, "the dispatch");
  kit.runtime.complete(`thread-${chat.id}`, "resposta confidencial");
  await waitFor(() => kit.pushes.length === 1, "the push");
  const [{ push, to }] = kit.pushes;
  assert.doesNotMatch(JSON.stringify(push), /segredo|confidencial|Ana/);
  assert.deepEqual([...to.audience.people], ["ana"]);
  assert.equal(to.audience.owner, false, "the server's owner isn't told either");
  assert.equal(push.url, `/?room=${chat.id}`);
});

test("a chat the admin turned off is read-only, with who turned it off; a message to it is refused", async (t) => {
  const kit = await privateKit();
  t.after(kit.done);
  const chat = await kit.chatFor("ana", ORG_A, "alpha");
  await kit.rules.setBot("alpha", true, { personId: "adm", name: "Bruno" });
  const refused = await kit.call("ana", "POST", `/api/dm/${chat.id}/messages`, { text: "oi" });
  assert.ok(!isGate(refused));
  assert.equal(refused.status, 409);
  assert.equal(refused.body.code, "off");
  assert.equal(refused.body.closed.off.by, "Bruno");
  assert.equal(kit.runtime.dispatched.length, 0);
  const read = await kit.call("ana", "GET", `/api/dm/${chat.id}`);
  assert.ok(!isGate(read) && read.status === OK);
  assert.equal(read.body.chat.closed.why, "off");
});

test("security: a message queued behind a running one doesn't run once the admin turned the room's private chats off", async (t) => {
  const kit = await privateKit();
  t.after(kit.done);
  const chat = await kit.chatFor("ana", ORG_A, "alpha");
  const first = await kit.call("ana", "POST", `/api/dm/${chat.id}/messages`, { text: "um" });
  assert.ok(!isGate(first) && first.status === 202);
  await waitFor(() => kit.runtime.dispatched.length === 1, "the first dispatch");
  const second = await kit.call("ana", "POST", `/api/dm/${chat.id}/messages`, { text: "dois" });
  assert.ok(!isGate(second) && second.status === 202 && second.body.queued === true, JSON.stringify(second));
  // The admin closes the one room Ana reaches alpha through (not the bot's own switch).
  await kit.rules.setRoom("roomA1", true, { personId: "adm", name: "Bruno" });
  kit.runtime.complete(`thread-${chat.id}`, "feito");
  await waitFor(async () => (await kit.chats.get(chat.id))!.turns[1]!.status !== "queued", "the queued turn's end");
  assert.equal((await kit.chats.get(chat.id))!.turns[1]!.status, "failed");
  assert.equal(kit.runtime.dispatched.length, 1, "the queued message never reached the bot");
});

test("a person deletes their own chat: its threads go too", async (t) => {
  const kit = await privateKit();
  t.after(kit.done);
  const chat = await kit.chatFor("ana", ORG_A, "alpha");
  const gone = await kit.call("ana", "DELETE", `/api/dm/${chat.id}`);
  assert.ok(!isGate(gone) && gone.status === OK);
  assert.equal(await kit.chats.get(chat.id), null);
  assert.deepEqual(kit.deleted, [chat.id]);
  assert.equal(code(await kit.call("ana", "GET", `/api/dm/${chat.id}`)), 404);
});

test("a delete says whose the chat is before it looks at the content type: another's is 404 whatever is sent", async (t) => {
  const kit = await privateKit();
  t.after(kit.done);
  const chat = await kit.chatFor("ana", ORG_A, "alpha");
  kit.notJson.value = true;
  for (const address of [`/api/dm/${chat.id}`, "/api/dm/dm_0123456789"])
    assert.equal(code(await kit.call("bia", "DELETE", address)), 404, `bia DELETE ${address}`);
  const own = await kit.call("ana", "DELETE", `/api/dm/${chat.id}`);
  assert.equal(code(own), 415, "the person's own delete still needs JSON");
  assert.ok(await kit.chats.get(chat.id), "and nothing went");
  assert.deepEqual(kit.deleted, []);
  kit.notJson.value = false;
  assert.equal(code(await kit.call("ana", "DELETE", `/api/dm/${chat.id}`)), OK);
});

test("what the live channel says is the person's own chats only; nobody else's, nor the server owner's, hears one", async (t) => {
  const kit = await privateKit();
  t.after(kit.done);
  const ana = await kit.chatFor("ana", ORG_A, "alpha");
  const bia = await kit.chatFor("bia", ORG_A, "alpha2");
  const adm = await kit.chatFor("adm", ORG_A, "alpha2");
  const heard = async (who: string) => {
    const channel = await kit.openLive(who);
    if ("gate" in channel) return channel.gate;
    const hello = channel.events().find((event) => event.type === "hello");
    channel.close();
    return hello?.data.rooms as string[] | undefined;
  };
  assert.deepEqual(await heard("ana"), [ana.id]);
  assert.deepEqual(await heard("bia"), [bia.id]);
  assert.deepEqual(await heard("adm"), [adm.id], "an admin hears their own and nothing else");
  assert.equal(await heard("vis"), 404);
  assert.equal(await heard("server-owner"), undefined, "the server's owner has no channel here");
  assert.equal(await heard("nobody"), 404);
});

test("the live channel tells a person a new message and a reply of theirs, and none of anybody else's", async (t) => {
  const kit = await privateKit();
  t.after(kit.done);
  const ana = await kit.chatFor("ana", ORG_A, "alpha");
  const bia = await kit.chatFor("bia", ORG_A, "alpha2");
  const channel = await kit.openLive("ana");
  assert.ok(!("gate" in channel));
  await kit.call("bia", "POST", `/api/dm/${bia.id}/messages`, { text: "o segredo da Bia" });
  await kit.call("ana", "POST", `/api/dm/${ana.id}/messages`, { text: "algo meu" });
  await waitFor(() => kit.runtime.dispatched.length === 2, "both dispatches");
  kit.runtime.complete(`thread-${ana.id}`, "resposta para Ana");
  await kit.live.tick();
  await waitFor(
    async () => (
      await kit.live.tick(),
      channel.events().some((event) => JSON.stringify(event).includes("resposta para Ana"))
    ),
    "the reply",
  );
  const said = JSON.stringify(channel.events());
  assert.match(said, /algo meu/);
  assert.match(said, /resposta para Ana/);
  assert.doesNotMatch(said, /Bia|segredo/);
  channel.close();
});

test("a custom role whose bots shrink keeps no way into the old chat with the bot that left; a built-in member as before", async (t) => {
  const kit = await privateKit();
  t.after(kit.done);
  const both = noPermissions();
  both.bots.private = { only: ["alpha", "alpha2"] };
  kit.held.ana = { [ORG_A]: { role: "visitor", rooms: [], custom: both } };
  const kept = await kit.chatFor("ana", ORG_A, "alpha");
  const left = await kit.chatFor("ana", ORG_A, "alpha2");
  assert.equal(code(await kit.call("ana", "GET", `/api/dm/${left.id}`)), OK);
  const one = noPermissions();
  one.bots.private = { only: ["alpha"] };
  kit.held.ana = { [ORG_A]: { role: "visitor", rooms: [], custom: one } };
  for (const [method, address, body] of routesOf(left.id))
    assert.equal(code(await kit.call("ana", method, address, body)), 404, `${method} ${address}`);
  assert.equal(code(await kit.call("ana", "GET", `/api/dm/${kept.id}`)), OK);
  const listed = await kit.call("ana", "GET", "/api/dm");
  assert.ok(!isGate(listed));
  assert.deepEqual(
    (listed.body.organizations as { chats: { id: string }[] }[]).flatMap((org) => org.chats.map((chat) => chat.id)),
    [kept.id],
  );
  // A built-in member's old chat stays theirs to read (closed, as before), whatever bots their rooms have now.
  const bias = await kit.chatFor("bia", ORG_A, "alpha2");
  kit.held.bia = { [ORG_A]: { role: "member", rooms: ["roomA1"] } };
  assert.equal(code(await kit.call("bia", "GET", `/api/dm/${bias.id}`)), OK);
});

test("the live channel leaves out a custom role's chat with a bot that left its scope", async (t) => {
  const kit = await privateKit();
  t.after(kit.done);
  const both = noPermissions();
  both.bots.private = { only: ["alpha", "alpha2"] };
  kit.held.ana = { [ORG_A]: { role: "visitor", rooms: [], custom: both } };
  const kept = await kit.chatFor("ana", ORG_A, "alpha");
  const left = await kit.chatFor("ana", ORG_A, "alpha2");
  const one = noPermissions();
  one.bots.private = { only: ["alpha"] };
  kit.held.ana = { [ORG_A]: { role: "visitor", rooms: [], custom: one } };
  const channel = await kit.openLive("ana");
  assert.ok(!("gate" in channel));
  await waitFor(() => channel.events().some((event) => event.type === "hello"), "the channel opens");
  const hello = channel.events().find((event) => event.type === "hello")!;
  assert.deepEqual(hello.data.rooms, [kept.id], `not ${left.id}`);
  channel.close();
});

test("a chat with a bot that left the person's role sends no more pushes, and its requests are nobody's to hear there", async (t) => {
  const kit = await privateKit();
  t.after(kit.done);
  const scope = (...bots: string[]) => {
    const permissions = noPermissions();
    permissions.bots.private = { only: bots };
    kit.held.ana = { [ORG_A]: { role: "visitor", rooms: [], custom: permissions } };
  };
  scope("alpha", "alpha2");
  const chat = await kit.chatFor("ana", ORG_A, "alpha2");
  const author = { personId: "ana", name: "Ana", serverOwner: false, role: "visitor" as const };
  const answered = () =>
    kit.notifier({ room: chat.id, kind: "finished", speaker: "alpha2", author } as Parameters<typeof kit.notifier>[0]);
  const asks = async () => {
    const before = kit.pushes.length;
    await kit.notifier({ room: chat.id, kind: "waiting", ask: "question", speaker: "alpha2", author } as Parameters<
      typeof kit.notifier
    >[0]);
    return kit.pushes
      .splice(before)
      .flatMap(({ to }) => [...to.audience.people, ...(to.audience.owner ? ["owner"] : [])]);
  };
  await answered();
  assert.deepEqual(kit.pushes.length, 1);
  assert.deepEqual(await asks(), ["ana"]);
  scope("alpha");
  for (const kind of ["finished", "failed"] as const)
    await kit.notifier({ room: chat.id, kind, speaker: "alpha2", author } as Parameters<typeof kit.notifier>[0]);
  assert.equal(kit.pushes.length, 1, "nothing more of a chat that isn't theirs to open");
  assert.deepEqual(await asks(), [], "nor is a question of it told to anybody else");
});

test("a private chat puts a fact in the memory every bot reads only for a person who may", async (t) => {
  const kit = await privateKit();
  t.after(kit.done);
  const chat = await kit.chatFor("ana", ORG_A, "alpha");
  await kit.chats.store.appendTurn(chat.id, {
    id: "t1",
    at: new Date().toISOString(),
    text: "x",
    mentions: [],
    replyTo: null,
    status: "running",
    runs: [],
  });
  const keep = async (text: string) => {
    await kit.memory.hold("alpha", { text, everyBot: true });
    const [card] = await kit.memory.list(chat.id);
    return { card: card!, decide: () => kit.memory.decide(chat, card!.id, true, { personId: "ana", name: "Ana" }) };
  };
  const first = await keep("The office is in Recife.");
  assert.equal(first.card.everyBot, true);
  kit.mayShare.value = false; // the role changed while the card waited
  await first.decide();
  assert.equal(kit.remembered.at(-1).args.everyBot, false);
  const second = await keep("The office moves in May.");
  assert.equal(second.card.everyBot, false, "the card says it is this bot's alone");
  kit.mayShare.value = true;
  await second.decide();
  assert.equal(kit.remembered.at(-1).args.everyBot, false);
});
