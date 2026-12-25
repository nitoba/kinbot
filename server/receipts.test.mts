// The receipt of what a bot did in apps without asking: what is in it comes only from the calls that went by and the answers that came
// back, through the real proxy and gate. What matters is what a person reads after each.
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { CallPlace } from "./call-approvals.mts";
import { createReceiptRoutes, lineView, type Onlooker } from "./receipt-routes.mts";
import { createReceiptStore, RECEIPT_LIMITS, type StoredLine } from "./receipt-store.mts";
import { fails } from "./fake-google.mts";
import { words } from "./receipt-calls.mts";
import { PLACE, setup } from "./receipts-testkit.mts";

const INSERT = "agenda.api.calendars.calendarEventsInsert";
const EVENT = {
  summary: "Consulta com a dentista",
  start: { dateTime: "2026-01-08T14:00:00-03:00" },
  end: { dateTime: "2026-01-08T15:00:00-03:00" },
};
const insert = { path: { calendarId: "primary" }, body: EVENT };
const paused = (requestId: string) => ({ structuredContent: { status: "approval-required", requestId } });

const change = (id: string) => ({
  path: "tools.agenda.api.calendars.calendarEventsPatch",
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
const OWNER: Onlooker = { owner: true, id: null, sees: () => true, may: () => true };
const looking = (rooms: string[], approves: string[]): Onlooker => {
  return {
    owner: false,
    id: "ana",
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
  await call(INSERT, { accountId: "acc", input: insert });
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
  assert.ok(!JSON.stringify(line).includes('"acc"'), "the call's arguments aren't kept");
});

test("what only reads leaves nothing; a tool that sounds like it but says it writes does", async (t) => {
  const { call, settled } = await setup(t);
  await call("agenda.api.calendars.calendarEventsList", {});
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
    { path: "tools.agenda.api.calendars.calendarEventsInsert", input: insert },
    {
      path: "tools.gmail.api.users.gmailUsersMessagesModify",
      input: { path: { userId: "me", id: "m1" }, body: { addLabelIds: ["X"] } },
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

const answering = (item: object) => () => ({
  structuredContent: { status: "completed", execution: { ok: true, value: item, toolCalls: [] } },
});

test("a line goes only when it is sure that nothing ran; a number alone, or the app's words, never say so", async (t) => {
  const { call, executor, settled } = await setup(t);
  const ends = async (...items: object[]) => {
    const before = (await settled()).filter((one) => one.what.kind !== "sheet").length;
    for (const item of items) {
      executor.state.on = answering(item);
      await call(INSERT, insert);
    }
    executor.state.on = null;
    return (await settled())
      .filter((one) => one.what.kind !== "sheet")
      .slice(before)
      .map((one) => one.outcome);
  };
  assert.deepEqual(
    await ends(
      { ok: false, error: { kind: "UnknownTool", message: "No tool" } },
      fails.input(["input.body.start.date: Expected string"]),
      fails.notYet(),
      fails.denied(),
    ),
    [],
  );
  const insertion = "POST /calendars/{calendarId}/events";
  assert.deepEqual(
    await ends(
      fails.app(insertion, 403, "Forbidden"),
      fails.app(insertion, 500, "Backend Error"),
      fails.app(insertion, 400, "Missing end time."),
      fails.silent(insertion),
      fails.thrown("InputInvalid (HTTP 422): Input failed validation"),
      // A number with a name nobody knows: it may have come from the app, midway.
      { ok: false, error: { kind: "ToolFailure", message: "no", response: { code: "QuotaExceeded", status: 403 } } },
      { ok: false, error: { kind: "ToolFailure", message: "no", response: { code: "InputInvalid", status: 500 } } },
    ),
    Array(7).fill("error"),
  );
  assert.deepEqual(await ends(fails.tooLarge()), ["done"], "it ran: only its answer didn't fit");
});

test("whose account it is, in Google's words for too many requests, is written nowhere", async (t) => {
  const { call, executor, settled, logged, dir } = await setup(t);
  executor.state.on = answering(fails.limited("me@x.test"));
  const { answer } = await call(INSERT, insert);
  assert.ok(JSON.stringify(answer).includes("me@x.test"), "the bot that asked gets its answer whole");
  executor.state.on = null;
  assert.equal((await settled())[0]!.outcome, "error");
  const kept = await fs.readFile(path.join(dir, "receipts", "atlas.json"), "utf8");
  assert.ok(![kept, ...logged].some((text) => text.includes("me@x.test")));
});

test("a message nobody had a place for never ran; one Executor's door turned down by its size may have", async (t) => {
  const { call, executor, settled } = await setup(t);
  executor.state.room = 0;
  await call(INSERT, insert);
  executor.state.room = 64;
  assert.deepEqual(await settled(), []);
  executor.state.on = () => 413;
  await call(INSERT, insert).catch(() => {});
  executor.state.on = null;
  assert.deepEqual(
    (await settled()).filter((one) => one.what.kind !== "sheet").map((one) => one.outcome),
    ["unanswered"],
  );
});

test("a program is a program; only when Executor itself lists nothing but reads is it left out", async (t) => {
  const { tool, executor, lines } = await setup(t);
  executor.state.on = ran("tools.agenda.api.calendars.calendarEventsList", "tools.search");
  await tool("execute", { code: "reads" });
  executor.state.on = ran(
    "tools.agenda.api.calendars.calendarEventsList",
    "tools.gmail.api.users.gmailUsersMessagesSend",
  );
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

// The answers of Executor 1.6.12, as its `formatExecuteResult` and `formatPausedExecution` write them (packages/core/execution/src/
// engine.ts, tag v1.6.12) and its MCP server sends them (packages/hosts/mcp/src/tool-server.ts).
const LINE_1 = {
  completed: {
    content: [{ type: "text", text: '{\n  "id": "e"\n}' }],
    structuredContent: { status: "completed", result: { id: "e" }, logs: [] },
  },
  error: {
    content: [{ type: "text", text: "Error: boom" }],
    structuredContent: { status: "error", error: "boom", logs: [] },
    isError: true,
  },
  waiting: (executionId: string) => ({
    content: [{ type: "text", text: `Execution paused: Allow it?\n\nexecutionId: ${executionId}` }],
    structuredContent: {
      status: "waiting_for_interaction",
      executionId,
      interaction: {
        kind: "form",
        message: "Allow it?",
        instructions: "Ask the user whether to approve the paused tool call.",
        address: "google.user.main.calendar.events.insert",
        args: {},
        requestedSchema: {},
      },
    },
  }),
};

test("a program of Executor 1.6.12 is done, wrong or waiting as it says, and one that waited stays one line", async (t) => {
  const { tool, executor, lines } = await setup(t);
  executor.state.on = () => LINE_1.completed;
  await tool("execute", { code: "fine" });
  executor.state.on = () => LINE_1.error;
  await tool("execute", { code: "wrong" });
  const ends = async (count: number) =>
    (await lines((now) => now.length >= count && now.every((one) => one.outcome !== "sent"))).map((one) => one.outcome);
  assert.deepEqual(await ends(2), ["done", "error"]);
  executor.state.on = () => LINE_1.waiting("exec_1");
  await tool("execute", { code: "asks" });
  const [, , waits] = await lines((now) => now[2]?.outcome === "paused");
  assert.equal(shown(waits!)!.outcome, "waiting");
  // It asks again, by another name, and then ends.
  executor.state.on = () => LINE_1.waiting("exec_2");
  await tool("resume", { executionId: "exec_1", action: "accept", content: "{}" });
  await lines((now) => now[2]?.requestId === "exec_2" && now[2].outcome === "paused");
  executor.state.on = () => LINE_1.completed;
  await tool("resume", { requestId: "none", executionId: "exec_2", action: "accept", content: "{}" });
  assert.deepEqual(await ends(3), ["done", "error", "done"]);
  // One answered in Executor's own page, where the bot says neither yes nor no.
  executor.state.on = () => ({
    content: [{ type: "text", text: "User approval required." }],
    structuredContent: {
      status: "user_approval_required",
      executionId: "exec_3",
      approvalUrl: "http://executor.test/resume/exec_3",
      resumePrompt: "Tell them.",
    },
  });
  await tool("execute", { code: "asks in the page" });
  await lines((now) => now[3]?.outcome === "paused");
  executor.state.on = () => LINE_1.completed;
  await tool("resume", { executionId: "exec_3" });
  assert.deepEqual(await ends(4), ["done", "error", "done", "done"]);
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

test("a tool that asks something midway stays in sight, whatever it is answered", async (t) => {
  const { call, tool, executor, lines } = await setup(t);
  executor.state.asks = () => ["input"];
  await call(INSERT, insert);
  const [waits] = await lines(([one]) => one?.outcome === "paused");
  assert.equal(shown(waits!)!.outcome, "waiting", "it had started: part of it may be done");
  const [first] = [...executor.waiting.keys()];
  await tool("resume", { requestId: first, response: { action: "cancel" } });
  const [after] = await lines(([one]) => one?.outcome !== "paused" && one?.outcome !== "sent");
  assert.equal(shown(after!)!.outcome, "error");
  // A yes first, and the question after it.
  executor.state.asks = () => ["approval", "input"];
  await call(INSERT, insert);
  const [, second] = await lines((all) => all[1]?.outcome === "paused");
  assert.equal(shown(second!), null);
  await tool("resume", { requestId: second!.requestId, response: { action: "accept" } });
  await lines((all) => all[1]?.outcome === "paused" && all[1].requestId !== second!.requestId);
  const [, third] = (await lines(() => true)) as [StoredLine, StoredLine];
  assert.equal(shown(third)!.outcome, "waiting");
  await tool("resume", { requestId: third.requestId, response: { action: "accept" } });
  await lines((all) => all[1]?.outcome === "done");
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
    `﻿${JSON.stringify(message(900, "call", { calls: { path: `tools.${INSERT}`, input: { accountId: "acc", input: insert } } }))}`,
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
  // Windows keeps no such thing: there the folder is the person's own.
  if (process.platform !== "win32") assert.equal((await fs.stat(path.join(folder, "atlas.json"))).mode & 0o077, 0);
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
  const ask = async (who: Onlooker, query: string) => {
    let said: any;
    const routes = createReceiptRoutes({
      store,
      onlooker: () => who,
      botName: async () => "Atlas",
      send: (_res, status, body) => void (said = { status, body }),
    });
    await routes.handle({ method: "GET" } as never, {} as never, new URL(`http://x/api/receipts?${query}`));
    return said.body;
  };
  const day = `bot=atlas&since=${encodeURIComponent(new Date(0).toISOString())}`;
  const reader = await ask(looking(["sales"], []), day);
  assert.deepEqual(
    reader.lines.map((one: any) => one.id),
    ["sales"],
  );
  assert.deepEqual(reader.lines[0].what, { kind: "hidden", of: "event" });
  assert.equal(reader.lines[0].mayUndo, false);
  assert.ok(!JSON.stringify(reader).includes("Terapia") && !JSON.stringify(reader).includes("Create event"));
  const approver = await ask(looking(["sales"], ["sales"]), "room=sales");
  assert.equal(approver.lines[0].what.title, "Terapia");
  assert.equal(approver.lines[0].mayUndo, true);
  const owner = await ask(OWNER, day);
  assert.equal(owner.lines.length, 5);
  assert.deepEqual(owner.elsewhere, [{ app: "Google Agenda", count: 1 }]);
  // One that may be of two conversations is in neither's, only in the bot's day.
  const chat = await ask(OWNER, "thread=chat-1");
  assert.deepEqual(
    chat.lines.map((one: any) => one.id),
    ["own"],
  );
});

test("when each thing was done in a private chat can't be found by asking again and again: they are counted by whole days", async (t) => {
  const { dir } = await setup(t);
  const store = createReceiptStore({ dir: path.join(dir, "receipts") });
  const today = new Date();
  const at = (days: number, hours: number) =>
    new Date(today.getFullYear(), today.getMonth(), today.getDate() - days, hours, 30).toISOString();
  const from = [{ threadId: "p", rooms: [], privateChat: true }];
  await store.add("atlas", [
    stored({ id: "before", at: at(2, 9), from }),
    stored({ id: "morning", at: at(1, 9), from }),
    stored({ id: "evening", at: at(1, 21), from }),
  ]);
  const count = async (since: string) => {
    let said: any;
    const routes = createReceiptRoutes({
      store,
      onlooker: () => OWNER,
      botName: async () => "Atlas",
      send: (_res, _status, body) => void (said = body),
    });
    const url = `http://x/api/receipts?bot=atlas&since=${encodeURIComponent(since)}`;
    await routes.handle({ method: "GET" } as never, {} as never, new URL(url));
    return said.elsewhere[0]?.count ?? 0;
  };
  const asked = await Promise.all([at(1, 0), at(1, 9), at(1, 12), at(1, 22)].map(count));
  assert.deepEqual(asked, [2, 2, 2, 2], "the same through the whole day");
  assert.deepEqual(await Promise.all([at(2, 23), at(0, 0)].map(count)), [3, 0]);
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
  let said: any;
  const routes = createReceiptRoutes({
    store,
    onlooker: () => OWNER,
    botName: async () => "Atlas",
    send: (_res, _status, body) => void (said = body),
  });
  await routes.handle({ method: "GET" } as never, {} as never, new URL("http://x/api/receipts?thread=chat-1"));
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
