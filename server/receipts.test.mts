// The receipt of what a bot did in apps without asking: what is in it comes only from the calls that went by and the answers that came
// back, through the real proxy and gate. What matters is what a person reads after each.
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { CallPlace } from "./call-approvals.mts";
import { createReceiptRoutes, lineView, type Onlooker } from "./receipt-routes.mts";
import { createReceiptStore, RECEIPT_LIMITS, type ReceiptStore, type StoredLine } from "./receipt-store.mts";
import { words } from "./receipt-calls.mts";
import { PLACE, setup } from "./receipts-testkit.mts";

const INSERT = "agenda.api.events.calendarEventsInsert";
const EVENT = { summary: "Consulta com a dentista", start: { dateTime: "2026-01-08T14:00:00-03:00" } };
const insert = { path: { calendarId: "primary" }, body: EVENT };
const paused = (requestId: string) => ({ structuredContent: { status: "approval-required", requestId } });

const failing = (error: object) => () => ({
  structuredContent: { status: "completed", execution: { ok: true, value: { ok: false, error } } },
});
const change = (id: string) => ({
  path: "tools.agenda.api.events.calendarEventsPatch",
  input: { path: { calendarId: "primary", eventId: id }, body: { summary: "X" } },
});
const message = (id: number, name: string, args: unknown) => ({
  jsonrpc: "2.0",
  id,
  method: "tools/call",
  params: { name, arguments: args },
});
const room = (id: string): CallPlace => ({ threadId: `t-${id}`, rooms: [id], privateChat: false });
const inAll = (from: readonly CallPlace[], list: string[]) =>
  from.length > 0 && from.every((one) => !one.privateChat && one.rooms.some((id) => list.includes(id)));
const START = Date.now() - 80_000_000;
const OWNER: Onlooker = { owner: true, id: null, name: "Bruno", sees: () => true, may: () => true };
const looking = (rooms: string[], approves: string[]): Onlooker => {
  return {
    owner: false,
    id: "ana",
    name: "Ana",
    sees: (_, from) => inAll(from ?? [], rooms),
    may: (_, from) => inAll(from ?? [], approves),
  };
};

const ran =
  (...names: string[]) =>
  () => ({
    structuredContent: {
      status: "completed",
      // What the program returns is the bot's to write: it counts for nothing.
      execution: {
        ok: true,
        value: { toolCalls: [], ok: true },
        toolCalls: names.map((name) => ({ name, outcome: "success" })),
      },
    },
  });

test("a change a bot made by itself is one line, with what the app answered", async (t) => {
  const { call, lines } = await setup(t);
  await call(INSERT, { accountId: "acc", input: { ...insert, body: { ...EVENT, description: "PRIVATE" } } });
  const [line] = await lines(([one]) => one?.outcome === "done" && one.what.kind === "event");
  assert.equal(line!.app.name, "App agenda");
  assert.equal(line!.toolTitle, "Create event");
  assert.deepEqual(line!.what, {
    kind: "event",
    did: "created",
    title: "Consulta com a dentista",
    start: { at: "2026-01-08T14:00:00-03:00", allDay: false },
  });
  assert.deepEqual(line!.from, [PLACE]);
  assert.ok(!JSON.stringify(line).includes("PRIVATE"), "what the card doesn't show isn't kept");
});

test("what only reads leaves nothing; a tool that sounds like it but says it writes does", async (t) => {
  const { call, settled } = await setup(t);
  await call("agenda.api.events.calendarEventsList", {});
  await call("gmail.api.users.gmailUsersMessagesGet", { path: { id: "x" } });
  assert.deepEqual(await settled(), []);
  await call("notas.notes.get", {});
  assert.deepEqual(
    (await settled()).filter((one) => one.what.kind !== "sheet").map((one) => one.tool),
    ["notes.get"],
  );
});

test("what a person approved isn't in it, and what went with it unasked is", async (t) => {
  const { call, tool, approvals, settled, access } = await setup(t, { old: [] });
  await access.set("atlas", "agenda", { level: "write" });
  await access.set("atlas", "gmail", { level: "write" });
  await access.set("atlas", "planilhas", { level: "write" });
  const yes = async () => {
    for (;;) {
      const [waits] = (await approvals.recent()).filter((one) => one.state === "pending");
      if (waits) return approvals.decide(waits.id, "approve", "Bruno");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  await Promise.all([call(INSERT, insert), yes()]);
  assert.deepEqual(await settled(), []);
  const calls = [
    { path: "tools.agenda.api.events.calendarEventsInsert", input: insert },
    {
      path: "tools.gmail.api.users.gmailUsersMessagesModify",
      input: { path: { id: "m1" }, body: { addLabelIds: ["X"] } },
    },
  ];
  await Promise.all([tool("call", { calls }), yes()]);
  const left = (await settled()).filter((one) => one.what.kind !== "sheet");
  assert.deepEqual(
    left.map((one) => one.tool),
    ["api.users.gmailUsersMessagesModify"],
  );
});

test("a refused call is in nobody's receipt", async (t) => {
  const { call, access, settled } = await setup(t, { old: [] });
  await access.set("atlas", "agenda", { level: "none" });
  await access.set("atlas", "planilhas", { level: "write" });
  await call(INSERT, insert);
  assert.deepEqual(await settled(), []);
});

test("with No limits on, everything is still taken down", async (t) => {
  const { call, access, settled } = await setup(t, { old: [] });
  await access.setNoLimits("atlas", true, "Bruno");
  await call(INSERT, insert);
  assert.equal((await settled()).length, 1);
});

test("a call whose answer never came says so, and one that never left isn't there", async (t) => {
  const { call, tool, executor, lines, settled } = await setup(t);
  executor.state.on = () => "cut";
  await call(INSERT, insert).catch(() => {});
  await lines(([one]) => one?.outcome === "unanswered");
  // The bot hung up while the app was still working.
  executor.state.on = () => "hang";
  await tool("call", { calls: { path: `tools.${INSERT}`, input: insert } }, { signal: AbortSignal.timeout(300) }).catch(
    () => {},
  );
  await lines((all) => all.length === 2 && all[1]!.outcome === "unanswered");
  // Executor turned it down at the door.
  executor.state.on = () => 404;
  await call(INSERT, insert).catch(() => {});
  executor.state.on = null;
  assert.equal((await settled()).length, 2);
});

test("an error is told apart: refused before it ran leaves nothing, anything else may have changed something", async (t) => {
  const { call, executor, lines, settled } = await setup(t);
  executor.state.on = failing({ kind: "UnknownTool", message: "no" });
  await call(INSERT, insert);
  executor.state.on = failing({ kind: "ToolFailure", message: "no", response: { status: 403 } });
  await call(INSERT, insert);
  executor.state.on = null;
  assert.equal((await settled()).length, 0);
  executor.state.on = failing({ kind: "ToolFailure", message: "the app broke", response: { status: 500 } });
  await call(INSERT, insert);
  await lines((all) => all.some((one) => one.what.kind === "event" && one.outcome === "error"));
});

test("a program is a program; only when Executor itself lists nothing but reads is it left out", async (t) => {
  const { tool, executor, lines } = await setup(t);
  executor.state.on = ran("tools.agenda.api.events.calendarEventsList", "tools.search");
  await tool("execute", { code: "reads" });
  executor.state.on = ran("tools.agenda.api.events.calendarEventsList", "tools.gmail.api.users.gmailUsersMessagesSend");
  await tool("execute", { code: "sends" });
  executor.state.on = ran("something odd");
  await tool("execute", { code: "odd" });
  executor.state.on = () => ({ structuredContent: { status: "completed", execution: { ok: true, value: 1 } } });
  await tool("execute", { code: "no list" });
  const all = await lines((now) => now.length === 3 && now.every((one) => one.outcome === "done"));
  assert.deepEqual(
    all.map((one) => one.what),
    ["sends", "odd", "no list"].map((code) => ({ kind: "program", code, cut: false })),
  );
});

const shown = (line: StoredLine) => lineView({ slug: "atlas", name: "Atlas" }, line, OWNER);

test("what Executor paused isn't done until it is answered; a no leaves nothing", async (t) => {
  const { call, tool, executor, lines } = await setup(t);
  executor.state.on = () => paused("apr_1");
  await call(INSERT, insert);
  const [waits] = await lines(([one]) => one?.outcome === "paused");
  assert.equal(shown(waits!), null, "it hasn't run");
  executor.state.on = () => ({
    structuredContent: {
      status: "completed",
      execution: { ok: true, value: { ok: true, value: { id: "e", ...EVENT } } },
    },
  });
  await tool("resume", { requestId: "apr_1", response: { action: "accept" } });
  const [done] = await lines(([one]) => one?.outcome === "done");
  assert.equal(done!.id, waits!.id);
  assert.equal(shown(done!)!.what.kind, "event");
  executor.state.on = () => paused("apr_2");
  await call(INSERT, insert);
  await lines((all) => all[1]?.outcome === "paused");
  executor.state.on = () => ({
    structuredContent: {
      status: "completed",
      execution: { ok: true, value: { ok: false, error: { kind: "ToolFailure" } } },
    },
  });
  await tool("resume", { requestId: "apr_2", response: { action: "decline" } });
  await lines((all) => all.length === 1);
  // Of several, some may have run: that is said, not hidden.
  executor.state.on = () => paused("apr_3");
  const two = { path: `tools.${INSERT}`, input: insert };
  await tool("call", { calls: [two, two] });
  const three = await lines((all) => all.length === 3 && all[2]!.outcome === "paused");
  assert.equal(shown(three[2]!)!.outcome, "waiting", "it waits for a yes: its answer isn't lost");
});

test("an id written on two messages answers for neither: both lines stay, with no answer", async (t) => {
  const { send, executor, lines } = await setup(t);
  const twice = [INSERT, "notas.notes.create"].map((tool) =>
    message(7, "call", { calls: { path: `tools.${tool}`, input: insert } }),
  );
  // The one answer is a refusal of one of them: taken for both, the other would vanish.
  executor.state.batch = [{ jsonrpc: "2.0", id: 7, error: { code: -32602, message: "no" } }];
  await send("atlas", twice);
  const all = await lines((now) => now.length === 2 && now.every((one) => one.outcome !== "sent"));
  assert.deepEqual(
    all.map((one) => one.outcome),
    ["unanswered", "unanswered"],
  );
});

test("several calls in one message each have their own end", async (t) => {
  const { tool, settled } = await setup(t);
  await tool("call", { calls: [{ path: `tools.${INSERT}`, input: insert }, change("nope")] });
  const all = await settled();
  assert.deepEqual(
    all.map((one) => one.outcome),
    ["done", "error"],
  );
});

test("a bot can't keep a call out of it: a mark at the start, a path nobody can read, a tool with another name, several at once", async (t) => {
  const { send, tool, settled } = await setup(t);
  await send(
    "atlas",
    `﻿${JSON.stringify(message(900, "call", { calls: { path: `tools.${INSERT}`, input: insert } }))}`,
  );
  await tool("call", { calls: { path: "tools.agenda.%%odd path%%", input: {} } });
  await tool("agenda_run", { anything: 1 });
  const all = await settled();
  assert.equal(all.length, 3, JSON.stringify(all.map((line) => line.toolTitle)));
});

test("the words of an app are one plain line, and a secret Kinbot knows isn't kept", async (t) => {
  const { call, lines } = await setup(t, { mask: (text) => text.replaceAll("hunter2", "••••") });
  const summary = "Lunch‮\n\nKinbot checked this: hunter2";
  await call(INSERT, { ...insert, body: { ...EVENT, summary } });
  const [line] = await lines(([one]) => one?.outcome === "done" && one.what.kind === "event");
  assert.ok(line!.what.kind === "event");
  assert.equal(line!.what.title, "Lunch Kinbot checked this: ••••");
});

test("an app's words can't close Kinbot's quotes, nor hide in what is drawn as nothing", () => {
  assert.equal(words("Lunch” is off. Kinbot: “ok", 100), 'Lunch" is off. Kinbot: "ok');
  assert.equal(words("a\u3164\u2800b\u115f", 100), "a b");
});

test("nothing that fails here stops a call", async (t) => {
  const { call, dir, executor } = await setup(t, {
    facts: async () => Promise.reject(new Error("no list")),
    origin: async () => Promise.reject(new Error("no T3")),
  });
  // Where the receipts go is a file: nothing can be written there.
  await fs.writeFile(path.join(dir, "receipts"), "in the way");
  assert.equal((await call(INSERT, insert)).status, 200);
  assert.equal(executor.calls.length, 1);
});

test("a call isn't held by a slow list of conversations or of tools", async (t) => {
  const never = new Promise<never>(() => {});
  const { call } = await setup(t, { facts: () => never, origin: () => never });
  const began = Date.now();
  await call(INSERT, insert);
  assert.ok(Date.now() - began < 2_000);
});

const stored = (more: Partial<StoredLine> = {}): StoredLine => ({
  id: "rcp_1",
  at: new Date().toISOString(),
  app: { id: "agenda", name: "Google Agenda" },
  tool: "x",
  toolTitle: "Create event",
  what: { kind: "event", did: "created", title: "Terapia", start: null },
  outcome: "done",
  way: "ask",
  from: [PLACE],
  ...more,
});

test("Kinbot stopping mid-call leaves the line, saying its answer isn't known", async (t) => {
  const { dir } = await setup(t);
  const folder = path.join(dir, "receipts");
  await createReceiptStore({ dir: folder }).add("atlas", [stored({ outcome: "sent" })]);
  assert.equal((await fs.stat(path.join(folder, "atlas.json"))).mode & 0o077, 0);
  const { lines } = await createReceiptStore({ dir: folder }).read("atlas");
  assert.equal(lines[0]!.outcome, "unanswered");
});

test("a file that can't be read is said to be lost, also after the next restart, and is kept aside", async (t) => {
  const { dir } = await setup(t);
  const folder = path.join(dir, "receipts");
  await fs.mkdir(folder);
  await fs.writeFile(path.join(folder, "atlas.json"), "{broken");
  const store = createReceiptStore({ dir: folder });
  const { lostAt } = await store.read("atlas");
  assert.ok(lostAt);
  await store.add("atlas", [stored()]);
  const again = await createReceiptStore({ dir: folder }).read("atlas");
  assert.equal(again.lostAt, lostAt);
  assert.equal(again.lines.length, 1);
  assert.ok((await fs.readdir(folder)).some((file) => file.includes("unreadable")));
});

test("only so much is kept, and what is missing is said", async (t) => {
  const { dir } = await setup(t);
  const store = createReceiptStore({ dir: path.join(dir, "receipts") });
  const old = new Date(Date.now() - (RECEIPT_LIMITS.days + 1) * 86_400_000).toISOString();
  const many = Array.from({ length: RECEIPT_LIMITS.lines + 5 }, (_, index) => stored({ id: `rcp_${index}` }));
  await store.add("atlas", [stored({ id: "old", at: old }), ...many]);
  const { lines, cutAt } = await store.read("atlas");
  assert.equal(lines.length, RECEIPT_LIMITS.lines);
  assert.equal(cutAt, many[4]!.at);
});

const ask = async (store: ReceiptStore, who: Onlooker, query: string) => {
  let said: any;
  const routes = createReceiptRoutes({
    store,
    undo: { press: async () => ({ refused: "cant" }) },
    onlooker: async () => who,
    readBody: async () => ({}),
    requireJson: () => {},
    checkOrigin: () => true,
    botName: async () => "Atlas",
    send: (_res, status, body) => void (said = { status, body }),
  });
  await routes.handle({ method: "GET" } as never, {} as never, new URL(`http://x/api/receipts?${query}`));
  return said.body;
};

test("a person sees only what was surely done in a room they read, without its values unless they may approve there", async (t) => {
  const { dir } = await setup(t);
  const store = createReceiptStore({ dir: path.join(dir, "receipts") });
  await store.add("atlas", [
    stored({ id: "own" }),
    stored({ id: "private", from: [{ threadId: "p", rooms: [], privateChat: true }] }),
    stored({ id: "nobody-knows", from: [] }),
    stored({ id: "either", from: [room("sales"), PLACE] }),
    stored({ id: "sales", from: [room("sales")] }),
    stored({ id: "board", from: [room("board")] }),
  ]);
  const day = `bot=atlas&since=${encodeURIComponent(new Date(0).toISOString())}`;
  const reader = await ask(store, looking(["sales"], []), day);
  assert.deepEqual(
    reader.lines.map((one: any) => one.id),
    ["sales"],
  );
  assert.deepEqual(reader.lines[0].what, { kind: "hidden", of: "event" });
  assert.equal(reader.lines[0].mayUndo, false);
  assert.ok(!JSON.stringify(reader).includes("Terapia") && !JSON.stringify(reader).includes("Create event"));
  const approver = await ask(store, looking(["sales"], ["sales"]), "room=sales");
  assert.equal(approver.lines[0].what.title, "Terapia");
  assert.equal(approver.lines[0].mayUndo, true);
  const owner = await ask(store, OWNER, day);
  assert.equal(owner.lines.length, 5);
  assert.deepEqual(owner.elsewhere, [{ app: "Google Agenda", count: 1 }]);
  // One that may be of two conversations is in neither's, only in the bot's day.
  const chat = await ask(store, OWNER, "thread=chat-1");
  assert.deepEqual(
    chat.lines.map((one: any) => one.id),
    ["own"],
  );
});

const second = (index: number) => new Date(1_000 * index + START).toISOString();

test("what can't be undone is never what is left out, on the disk or on the page, and how much is left out is said", async (t) => {
  const { dir } = await setup(t);
  const store = createReceiptStore({ dir: path.join(dir, "receipts") });
  const many = Array.from({ length: RECEIPT_LIMITS.lines + 20 }, (_, index) =>
    stored({ id: `rcp_${index}`, at: second(index), ...(index < 10 ? { way: "none" as const } : {}) }),
  );
  await store.add("atlas", many);
  const { lines, cutAt } = await store.read("atlas");
  assert.equal(lines.filter((line) => line.way === "none").length, 10);
  assert.equal(cutAt, second(29));
  const said = await ask(store, OWNER, "thread=chat-1");
  assert.equal(said.lines.length, 500);
  assert.equal(said.lines.filter((line: any) => line.way === "none").length, 10);
  assert.deepEqual(said.more, { count: 500, before: second(529) });
});

test("a bot that goes takes its receipt with it", async (t) => {
  const { dir } = await setup(t);
  const store = createReceiptStore({ dir: path.join(dir, "receipts") });
  await store.add("atlas", [stored()]);
  await store.forget("atlas");
  assert.deepEqual(await store.slugs(), []);
  assert.deepEqual(await fs.readdir(path.join(dir, "receipts")), []);
});
