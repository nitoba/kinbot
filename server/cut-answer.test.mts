// "The answer stopped here" (section 54): which answers count as cut, by what T3 writes of them, and that one goes on once.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { STOPPED_BY_PERSON } from "../shared/cut-answer.mts";
import { continueId } from "../shared/reserve.mts";
import { commandReceipts, windowOf, wholeOf } from "../scripts/t3-rules.mts";
import { createCutAnswers, whyCut } from "./cut-answer.mts";
import { askable, leftOpen, markUndone, shownCall, type TracedCall } from "./cut-calls.mts";
import { BotPausedError } from "./bot-pause-gate.mts";
import type { Undone } from "./receipts.mts";
import { continueText } from "./reserve-continue.mts";
import { createReserve } from "./reserve.mts";
import { createReserveStore } from "./reserve-store.mts";

const OPUS = { instanceId: "claude", model: "opus" };
const run = (status: string) => ({ id: "r1", ordinal: 1, status, userMessageId: "m1" });
const said = (text: string) => ({ type: "assistant_message", runId: "r1", ordinal: 1, status: "completed", text });
const stop = (message: string) => ({ type: "run_interrupt_result", runId: "r1", ordinal: 9, message });
const failed = (cls: string, message: string) => ({
  type: "error",
  runId: "r1",
  ordinal: 9,
  status: "failed",
  failure: { class: cls, message },
});
const off = "Cancelled because the server shut down before the provider work completed.";

const why = (status: string, ...items: object[]) => whyCut(run(status), items);

test("only a cause T3 wrote down counts", () => {
  assert.equal(why("interrupted", said("Three plans, but"), stop(STOPPED_BY_PERSON)), "you");
  assert.equal(why("interrupted", stop("Stopped by user")), null, "a limit's stop has the same words as T3's own Stop");
  assert.equal(why("interrupted", stop("The bot is paused")), null);
  assert.equal(why("cancelled", { type: "system_notice", runId: "r1", message: off }), "restart");
  assert.equal(why("cancelled"), null);
  assert.equal(why("failed", failed("provider_error", "API Error: Connection error.")), "connection");
  assert.equal(why("failed", failed("transport_error", "Claude Code process exited with code 1.")), null);
  assert.equal(why("failed", failed("usage_limit", "Connection error")), null, "the reserve model's");
  const long =
    "API Error: Claude's response exceeded the 32000 output token maximum. To configure this behavior, set X.";
  assert.equal(why("failed", failed("unknown", long)), "too-long");
  assert.equal(why("completed", said("Three plans, but"), { ...said(long), ordinal: 2 }), "too-long");
  assert.equal(why("completed", said(`You asked what this means: ${long}`)), null, "the bot's own words");
  assert.equal(why("completed", { ...said(long), runId: "r0" }), null, "another answer's");
});

type World = ReturnType<typeof world>;
function world(t: TestContext, over: { inRoom?: boolean; undone?: Undone[] } = {}) {
  const dir = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "kinbot-cut-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let at = Date.parse("2026-12-25T13:00:00Z");
  const t3 = {
    receipts: commandReceipts(),
    fail: null as "refuse" | "lose" | "away" | null,
    /** The bot is paused: the gate refuses what would start it (bot-pause-gate.mts). `said`: only the gate knows, not who asks first. */
    paused: null as "said" | "gate" | null,
    messages: [{ id: "m1", createdBy: "user" }] as object[],
    items: [said("The B plan is the cheapest, but"), stop(STOPPED_BY_PERSON)] as object[],
    runs: [{ ...run("interrupted"), completedAt: "2026-12-25T12:59:00Z" }] as object[],
    thread: { id: "t1", projectId: "p", status: "interrupted", latestRunId: "r1", modelSelection: OPUS } as {
      id: string;
      [key: string]: unknown;
    },
    /** What a helper of the answer did, in a conversation of its own. */
    helper: [] as object[],
    /** What T3 has in line since a message was sent. */
    queued: [] as object[],
    wholes: 0,
    onWhole: async () => {},
    accesses: 0,
    sent: [] as { messageId: string; commandId: string; text: string }[],
  };
  const make = () => {
    const seen = async (id = "t1") => {
      return wholeOf({
        thread: t3.thread,
        runs: [...t3.runs, ...t3.queued],
        messages: t3.messages,
        turnItems: (id === "h1" ? t3.helper : t3.items).map((item, index) => ({ id: `i${index}`, ...item })),
      }) as never;
    };
    const reserve = createReserve({
      store: createReserveStore({ dir }),
      providers: async () => [{ instanceId: "claude", driver: "claudeAgent", models: [{ slug: "opus" }] }],
      refreshLimits: async () => {},
      ownerOf: async (projectId) => (projectId === "p" ? { slug: "atlas" } : null),
      verdict: async () => ({ ok: true }),
      covered: () => null,
      dispatch: async (command) => {
        if (t3.paused && (command as { type?: string }).type === "message.dispatch")
          throw new BotPausedError("atlas", "Atlas is paused.");
        if (t3.fail === "away") throw new Error("T3 timed out");
        await t3.receipts(command, () => {
          if (t3.fail === "refuse") throw new Error("T3 said no");
          t3.sent.push(command as never);
          const { messageId } = command as { messageId?: string };
          if (!t3.runs.some((one) => (one as { userMessageId?: string }).userMessageId === messageId))
            t3.queued.push({ id: `of-${messageId}`, ordinal: 99, status: "queued", userMessageId: messageId });
        });
        if (t3.fail === "lose") throw new Error("timed out");
      },
      projection: async () => windowOf(await seen()) as never,
      whole: async (id) => {
        t3.wholes++;
        await t3.onWhole();
        return seen(id);
      },
      paused: async () => t3.paused === "said",
      undone: async () => over.undone ?? [],
      withAccess: async (_slug, _thread, send) => (t3.accesses++, send()),
      setTaskModel: async () => {},
      pins: { get: async () => null, hold: async () => false, adopted: async () => false, release: async () => {} },
      paidUse: async () => ({ usd: 0, unpriced: false }),
      usd: async () => 0,
      inRoom: async () => over.inRoom ?? false,
      hidden: async (id) => id === "private",
      now: () => at,
    });
    reserve.noticeShell({ kind: "snapshot", snapshot: { threads: [t3.thread, { ...t3.thread, id: "private" }] } });
    return { reserve, cuts: createCutAnswers({ reserve, file: path.join(dir, "cut-answers.json"), now: () => at }) };
  };
  let now = make();
  return {
    t3,
    get cuts() {
      return now.cuts;
    },
    get reserve() {
      return now.reserve;
    },
    async restart() {
      now = make();
      await now.reserve.idle();
    },
    async tick(ms = 30_000) {
      at += ms;
      await now.reserve.tick();
      await now.reserve.idle();
    },
    async says(patch: object) {
      Object.assign(t3.thread, patch);
      now.reserve.noticeShell({ kind: "thread", thread: { ...t3.thread } });
      await now.reserve.idle();
    },
  };
}
const MAIL = {
  type: "dynamic_tool",
  runId: "r1",
  ordinal: 2,
  toolName: "mcp__gmail__send_email",
  status: "interrupted",
};
const open = (w: World) =>
  void w.t3.items.splice(1, 0, { ...MAIL, input: { to: "ana@example.com", subject: "Plans" } });

test("an answer the person stopped goes on once, however often it is pressed", async (t) => {
  const w = world(t);
  assert.deepEqual(await w.cuts.of("t1"), { runId: "r1", why: "you", at: "2026-12-25T12:59:00Z", calls: [] });
  await Promise.all([w.cuts.goOn("t1", "r1", null), w.cuts.goOn("t1", "r1", null).catch(() => {})]);
  await w.cuts.goOn("t1", "r1", null).catch(() => {});
  await w.tick();
  assert.deepEqual(
    w.t3.sent.map((one) => one.messageId),
    [continueId("r1")],
  );
  assert.match(w.t3.sent[0]!.text, /^\[Kinbot\] The person stopped your last answer/u);
  assert.equal(await w.cuts.of("t1"), null);
});

test("a call nobody knows the end of is asked about, and what the person says goes with it", async (t) => {
  for (const [said_, says, never] of [
    ["went", /ana@example\.com.*: The person looked: it went through\. Never repeat it/u, /Nobody knows|Make it/u],
    [
      "not",
      /send_email.*ana@example\.com.*: The person looked: it did not go through\. Make it now, once/u,
      /Nobody knows|Never repeat/u,
    ],
  ] as const) {
    const w = world(t);
    open(w);
    const cut = await w.cuts.of("t1");
    assert.deepEqual(cut?.open, { kind: "mail", app: "gmail", action: "send_email", to: ["ana@example.com"] });
    await assert.rejects(w.cuts.goOn("t1", "r1", null), { status: 400 }, "it has to be said first");
    await w.cuts.goOn("t1", "r1", said_);
    assert.match(w.t3.sent[0]!.text, says);
    assert.doesNotMatch(w.t3.sent[0]!.text, never);
  }
});

test("said while the bot is paused: it is kept, and goes once by itself when the bot is back, with what was said", async (t) => {
  for (const paused of ["said", "gate"] as const) {
    const w = world(t);
    open(w);
    w.t3.paused = paused;
    assert.equal(await w.cuts.goOn("t1", "r1", "not"), "held");
    assert.equal(await w.cuts.goOn("t1", "r1", "not"), "held", "pressed again");
    await assert.rejects(w.cuts.goOn("t1", "r1", "went"), { code: "answered" });
    const card = await w.cuts.of("t1");
    assert.deepEqual(card?.kept, { said: "not" });
    assert.deepEqual(card?.open?.to, ["ana@example.com"], "the card still says what it is about");
    const { threads } = await w.reserve.view();
    assert.equal(threads.t1?.waiting, undefined, "no second card");
    assert.deepEqual(threads.t1?.events, []);
    await w.tick();
    await w.restart();
    await w.reserve.botsBack();
    assert.equal(w.t3.sent.length, 0);
    assert.deepEqual((await w.cuts.of("t1"))?.kept, { said: "not" }, "a restart loses nothing");
    w.t3.paused = null;
    await w.reserve.botsBack();
    await w.reserve.botsBack();
    await w.tick();
    assert.deepEqual(
      w.t3.sent.map((one) => one.messageId),
      [continueId("r1")],
    );
    assert.match(w.t3.sent[0]!.text, /ana@example\.com.*it did not go through\. Make it now, once/u);
    assert.doesNotMatch(w.t3.sent[0]!.text, /AI plan ran out|Never repeat/u);
  }
});

test("a pause longer than a message is kept for: what was said still goes; and it can be taken back before", async (t) => {
  const w = world(t);
  open(w);
  w.t3.paused = "said";
  await w.cuts.goOn("t1", "r1", "went");
  await w.cuts.takeBack("t1", "r1");
  assert.equal((await w.cuts.of("t1"))?.kept, undefined);
  assert.ok((await w.cuts.of("t1"))?.open, "it is asked again");
  await assert.rejects(w.cuts.takeBack("t1", "r1"), { code: "moved" });
  await w.cuts.goOn("t1", "r1", "not");
  for (let days = 0; days < 10; days++) await w.tick(86_400_000);
  w.t3.paused = null;
  await w.tick();
  assert.match(w.t3.sent[0]!.text, /Make it now, once/u);
});

test("what a pause kept for the same conversation goes after what was said of the cut answer", async (t) => {
  const w = world(t);
  await w.reserve.beforeKept("t1"); // nothing waits: nothing is held
  w.t3.paused = "said";
  await w.cuts.goOn("t1", "r1", null);
  await assert.rejects(w.reserve.beforeKept("t1"), { status: 423 });
  w.t3.paused = null;
  await w.reserve.beforeKept("t1");
  assert.equal(w.t3.sent.length, 1);
});

test("something else went first after all: the person is told, unless it had gone", async (t) => {
  for (const went of [false, true]) {
    const w = world(t);
    open(w);
    w.t3.paused = "said";
    await w.cuts.goOn("t1", "r1", "not");
    w.t3.runs.push({ id: "r2", ordinal: 2, status: "completed", userMessageId: went ? continueId("r1") : "m2" });
    await w.says({ latestRunId: "r2", status: "completed" });
    w.t3.paused = null;
    await w.tick();
    await w.tick();
    assert.equal(w.t3.sent.length, 0);
    assert.deepEqual(
      (await w.reserve.view()).threads.t1?.events.map((one) => [one.kind, "overtaken" in one && one.overtaken]),
      went ? [] : [["expired", true]],
    );
  }
});

test("what is written before the kept one is out waits for it; nothing waits otherwise", async (t) => {
  const w = world(t);
  assert.equal(w.reserve.owing(), false);
  w.t3.paused = "said";
  await w.cuts.goOn("t1", "r1", null);
  assert.deepEqual([w.reserve.owing(), w.reserve.owing("t1"), w.reserve.owing("other")], [true, true, false]);
  w.t3.paused = null;
  w.t3.fail = "away"; // T3 doesn't answer right as the bot is back
  await w.reserve.botsBack();
  assert.equal(w.reserve.owing("t1"), true);
  w.t3.fail = null;
  await w.reserve.beforeKept("t1");
  assert.equal(w.t3.sent.length, 1);
  assert.equal(w.reserve.owing(), false);
});

test("'Leave it' on a device that hadn't heard takes the kept one away, and says so of one that is on its way", async (t) => {
  const w = world(t);
  w.t3.paused = "said";
  await w.cuts.goOn("t1", "r1", null);
  await w.cuts.leave("t1", "r1");
  assert.equal(await w.cuts.of("t1"), null);
  w.t3.paused = null;
  await w.reserve.botsBack();
  await w.tick();
  assert.equal(w.t3.sent.length, 0);
  const going = world(t);
  going.t3.fail = "away";
  await going.cuts.goOn("t1", "r1", null).catch(() => {});
  await assert.rejects(going.cuts.leave("t1", "r1"), { status: 409, code: "going" });
});

test("a chat that was put away gets nothing until it is opened again", async (t) => {
  const w = world(t);
  open(w);
  w.t3.paused = "said";
  await w.cuts.goOn("t1", "r1", "not");
  await w.says({ archivedAt: "2026-12-25T13:05:00Z" });
  w.t3.paused = null;
  await w.reserve.botsBack();
  await w.tick(9 * 86_400_000);
  assert.equal(w.t3.sent.length, 0);
  assert.equal(w.reserve.owing("t1"), false, "and it holds nobody's message");
  await w.reserve.beforeKept("t1");
  await w.says({ archivedAt: null });
  await w.tick();
  assert.match(w.t3.sent[0]!.text, /Make it now, once/u);
});

test("T3 doesn't take it for long: tried again by the person, it goes with what they had said", async (t) => {
  const w = world(t);
  open(w);
  w.t3.fail = "away";
  await w.cuts.goOn("t1", "r1", "not").catch(() => {});
  for (let times = 0; times < 30; times++) await w.tick();
  assert.equal((await w.reserve.view()).threads.t1?.waiting?.ask, "stuck");
  w.t3.fail = null;
  await w.reserve.resume("t1");
  assert.match(w.t3.sent[0]!.text, /Make it now, once/u);
  assert.doesNotMatch(w.t3.sent[0]!.text, /AI plan ran out/u);
});

const MADE = { ...MAIL, toolName: "mcp__google_calendar__create_event" };
const visit = { summary: "Visit", start: "2026-12-28T10:00:00Z" };
const taken = (id: string): Undone => ({
  tool: "google_calendar.create_event",
  ids: [id],
  result: "undone",
  title: "Visit",
});
test("cut and undone: the receipt says it was made, so it isn't asked about and has one order", async (t) => {
  const w = world(t, { undone: [taken("ev-new-1")] });
  w.t3.items.splice(1, 0, { ...MADE, input: visit });
  const cut = await w.cuts.of("t1");
  assert.equal(cut?.open, undefined);
  assert.deepEqual(cut?.calls, []);
  await w.cuts.goOn("t1", "r1", null);
  const { text } = w.t3.sent[0]!;
  assert.match(text, /undid these[^]*google_calendar\.create_event[^]*ev-new-1/u);
  assert.deepEqual(listOf(text), []);
  assert.doesNotMatch(text, /Nobody knows|Make it now|Visit/u);
});
test("one that finished was undone, and one like it was cut: the cut one is still asked about", async (t) => {
  for (const output of ['{"id":"ev-new-1"}', null]) {
    const w = world(t, { undone: [taken("ev-new-1")] });
    const made = { ...MADE, status: "completed", input: visit, ...(output ? { output } : { outputOmitted: true }) };
    w.t3.items.splice(1, 0, made, { ...MADE, ordinal: 3, input: visit });
    assert.ok((await w.cuts.of("t1"))?.open, String(output));
  }
  const call: TracedCall = { tool: MADE.toolName, raw: visit, runId: "r1" };
  const trail = [{ ...call, ended: "ok" as const, output: '{"id":"ev-new-1"}' }, call];
  const marks = (id: string) => markUndone(trail, [taken(id)]).map((one) => !!one.undone);
  assert.deepEqual(marks("ev-new-1"), [false, false]);
  assert.deepEqual(marks("ev-new-2"), [false, true], "the undone one isn't the one that finished");
});

/** What the message to the model says was cut, and what to do about each. */
const listOf = (text: string) => {
  const [, after] = text.split(/Cut before its end[^\n]*\n/u);
  return (after ?? "").split("\n").flatMap((line) => {
    const [, data, order] = /^- (\{.*\}): (.*)$/u.exec(line) ?? [];
    return data ? [{ ...JSON.parse(data), order: order! } as Record<string, unknown> & { order: string }] : [];
  });
};
const mail = (to: string) => ({ ...MAIL, input: { to } });
test("more than one thing open: nothing is asked, all is told, and none of it is done again", async (t) => {
  const command = {
    type: "command_execution",
    runId: "r1",
    ordinal: 3,
    status: "interrupted",
    input: "python send.py",
  };
  for (const [what, items, calls] of [
    [
      "two of the same name",
      [mail("ana@example.com"), mail("bia@example.com")],
      ["mail ana@example.com", "mail bia@example.com"],
    ],
    ["a command", [command], ["command python send.py"]],
    ["a command beside a call", [mail("ana@example.com"), command], ["mail ana@example.com", "command python send.py"]],
    [
      "a program",
      [{ ...MAIL, toolName: "mcp__executor__execute", input: { code: "for (…) send()" } }],
      ["program execute"],
    ],
    [
      "a list of calls",
      [{ ...MAIL, toolName: "mcp__executor__call", input: { calls: [{ path: "tools.a.b" }, { path: "tools.a.c" }] } }],
      ["program call"],
    ],
  ] as const) {
    const w = world(t);
    w.t3.items.splice(1, 0, ...items);
    const cut = (await w.cuts.of("t1"))!;
    assert.equal(cut.open, undefined, what);
    assert.deepEqual(
      cut.calls.map((one) => `${one.kind} ${one.to?.join() ?? one.action}`),
      calls,
      what,
    );
    await assert.rejects(w.cuts.goOn("t1", "r1", "not"), { status: 409 }, what);
    await w.cuts.goOn("t1", "r1", null);
    assert.doesNotMatch(w.t3.sent[0]!.text, /Make it now/u, what);
    // The model reads the very list the card shows, each by its own words.
    const listed = listOf(w.t3.sent[0]!.text);
    assert.deepEqual(
      listed.map(({ input: _input, order: _order, ...one }) => one),
      cut.calls,
      what,
    );
    assert.ok(
      listed.every(({ order }) => /Never repeat it/u.test(order)),
      what,
    );
  }
});

test("a helper's call with the same name as the bot's own is another one", async (t) => {
  const w = world(t);
  open(w);
  w.t3.items.push({
    type: "subagent",
    runId: "r1",
    ordinal: 4,
    status: "interrupted",
    childThreadId: "h1",
    prompt: "x",
  });
  w.t3.helper = [{ ...MAIL, runId: "h", input: { to: "bia@example.com" } }];
  const cut = (await w.cuts.of("t1"))!;
  assert.equal(cut.open, undefined);
  assert.deepEqual(
    cut.calls.map(({ to, helper }) => [to?.[0], helper ?? false]),
    [
      ["ana@example.com", false],
      ["bia@example.com", true],
    ],
  );
  await w.cuts.goOn("t1", "r1", null);
  assert.deepEqual(
    listOf(w.t3.sent[0]!.text).map(({ input: _input, order: _order, ...one }) => one),
    cut.calls,
    "the model is told of the helper's too",
  );
});

test("through Executor the app, the action and everybody it goes to are read from inside", async (t) => {
  const w = world(t);
  const input = { to: "Ana <ana@example.com>, bia@example.com", cc: ["caio@example.com"], bcc: "dora@example.com" };
  w.t3.items.splice(1, 0, {
    ...MAIL,
    toolName: "mcp__executor__call",
    input: JSON.stringify({ calls: { path: "tools.gmail.send_email", input: { accountId: "a", input } } }),
  });
  assert.deepEqual((await w.cuts.of("t1"))!.open, {
    kind: "mail",
    app: "gmail",
    action: "send_email",
    to: ["ana@example.com", "bia@example.com", "caio@example.com"],
    more: 1,
  });
});

test("what only reads isn't asked about, nor taken for a sending", () => {
  for (const tool of ["mcp__gmail__list_send_as", "mcp__gmail__get_forwarding", "mcp__sendgrid__list_emails"])
    assert.equal(shownCall({ tool, raw: {} }), null, tool);
  assert.equal(shownCall({ tool: "mcp__gmail__create_draft", raw: { to: "ana@example.com" } })!.kind, "tool");
  assert.deepEqual(shownCall({ tool: "mcp__crm__update_customer", raw: "not json" }), {
    kind: "tool",
    app: "crm",
    action: "update_customer",
  });
});

const EMAIL = { to: "ana@example.com", subject: "Plans", body: "Here" };
const EVENT = { summary: "Visit", start: { dateTime: "2026-12-26T10:00" }, attendees: [{ email: "ana@example.com" }] };
const through = (tool: string, ...paths: string[]) => ({
  tool,
  raw: { calls: paths.map((where) => ({ path: where, input: { input: EMAIL } })) },
});
test("a person is asked only about what is one thing for sure, whatever its name", () => {
  for (const call of [
    { tool: "mcp__gmail__send_email", raw: EMAIL },
    { tool: "mcp__claude_ai_Gmail__send_message", raw: JSON.stringify({ ...EMAIL, cc: ["bia@example.com"] }) },
    { tool: "gmail_send_email", raw: EMAIL },
    { tool: "mcp__google_calendar__create_event", raw: EVENT },
    ...["mcp__executor__call", "executor.call", "executor_call", "mcp__my_executor__call"].map((tool) =>
      through(tool, "tools.gmail.send_email"),
    ),
    through("executor_call", 'tools["gmail"].send_email'),
  ])
    assert.equal(askable(call), true, JSON.stringify(call));
  assert.equal(shownCall(through("executor_call", 'tools["gmail"].send_email'))!.app, "gmail");
  for (const call of [
    through("executor_call", "tools.gmail.send_email", "tools.gmail.send_email"),
    { tool: "mcp__executor__resume", raw: { executionId: "x" } },
    { tool: "executor_resume", raw: EMAIL },
    { tool: "mcp__gmail__send_emails", raw: { emails: [EMAIL, EMAIL] } },
    { tool: "mcp__gmail__send_emails", raw: EMAIL },
    { tool: "mcp__billing__create_invoices", raw: { customer: "a" } },
    { tool: "mcp__billing__create_invoice", raw: { customer: "a" } },
    { tool: "shopify.graphql", raw: { query: "mutation { a b }" } },
    { tool: "multi_tool_use.parallel", raw: { tool_uses: [] } },
    // The right name, and something in it that isn't one e-mail to people who are named.
    { tool: "mcp__gmail__send_email", raw: {} },
    { tool: "mcp__gmail__send_email", raw: "not json" },
    { tool: "mcp__gmail__send_email", raw: [EMAIL, EMAIL] },
    { tool: "mcp__gmail__send_email", raw: { ...EMAIL, messages: [EMAIL] } },
    { tool: "mcp__gmail__send_email", raw: { ...EMAIL, repeat: 3 } },
    { tool: "mcp__gmail__send_email", raw: { ...EMAIL, to: "customers" } },
    { tool: "mcp__crm__send_email", raw: EMAIL },
    { tool: "mcp__google_calendar__create_event", raw: { ...EVENT, events: [EVENT] } },
    { tool: "mcp__google_calendar__create_event", raw: { summary: "Visit" } },
    ...[{ dateTime: "2026-12-26T10:00", recurrence: "DAILY" }, "2026-12-26 and 2026-12-27", {}, 5].map((start) => ({
      tool: "mcp__google_calendar__create_event",
      raw: { ...EVENT, start },
    })),
    // Something beside what Executor's `call` is given.
    {
      tool: "executor.call",
      raw: { calls: { path: "tools.gmail.send_email", input: { input: EMAIL, messages: [EMAIL] } } },
    },
    { tool: "executor.call", raw: { calls: { path: "tools.gmail.send_email", input: EMAIL, repeat: 2 } } },
    { tool: "executor.call", raw: { calls: { path: "tools.gmail.send_email", input: EMAIL }, repeat: 2 } },
    { tool: "mcp__gmail__send_email", raw: EMAIL, helper: true as const },
    { tool: "command", raw: "send", command: true as const },
  ])
    assert.equal(askable(call), false, JSON.stringify(call));
  for (const tool of ["mcp__executor__search", "executor.skills", "executor_describe"])
    assert.equal(shownCall({ tool, raw: { query: "send" } }), null, `${tool} only looks`);
  for (const tool of ["mcp__executor__resume", "executor_resume", "shopify.graphql", "multi_tool_use.parallel"])
    assert.equal(shownCall({ tool, raw: {} })!.kind, "program", tool);
});

/** The answer that went on after `r1`, cut too. */
async function cutAgain(w: World, items: object[], id = "r2", after = "r1") {
  w.t3.runs.push({
    id,
    ordinal: w.t3.runs.length + 1,
    status: "interrupted",
    userMessageId: continueId(after),
    completedAt: "2026-12-25T13:05:00Z",
  });
  w.t3.items.push(...items.map((item) => ({ ...item, runId: id })), { ...stop(STOPPED_BY_PERSON), runId: id });
  await w.says({ latestRunId: id });
}
const MAIL_DONE = { ...MAIL, input: { to: "ana@example.com", subject: "Again" }, status: "completed", output: "sent" };

test("cut once more before the e-mail the person asked for again: it says so, and it is still asked for", async (t) => {
  const w = world(t);
  open(w);
  await w.cuts.goOn("t1", "r1", "not");
  await cutAgain(w, [{ type: "command_execution", ordinal: 1, status: "completed", input: "ls", output: "a" }]);
  await w.restart();
  const cut = (await w.cuts.of("t1"))!;
  assert.deepEqual([cut.runId, cut.again, cut.open?.to], ["r2", true, ["ana@example.com"]]);
  await assert.rejects(w.cuts.goOn("t1", "r2", null), { status: 400 });
  await w.cuts.goOn("t1", "r2", "not");
  const { text } = w.t3.sent.at(-1)!;
  assert.match(text, /The person looked: it did not go through\. Make it now, once/u);
  assert.match(text, /ana@example\.com/u);
  assert.doesNotMatch(text, /Never repeat/u);
  // And a third time, with the word "went" at last: nobody asks any more.
  await cutAgain(w, [], "r3", "r2");
  assert.equal((await w.cuts.of("t1"))!.again, true);
  await w.cuts.goOn("t1", "r3", "went");
  await cutAgain(w, [], "r4", "r3");
  assert.equal((await w.cuts.of("t1"))!.open, undefined);
  // And the model goes on hearing what they said, not that nobody knows.
  await w.cuts.goOn("t1", "r4", null);
  assert.match(w.t3.sent.at(-1)!.text, /The person looked: it went through\. Never repeat it/u);
  assert.doesNotMatch(w.t3.sent.at(-1)!.text, /Nobody knows|Make it/u);
});

test("what the person asked for again and was made isn't asked about; beside something else it is in the list", async (t) => {
  const made = world(t);
  open(made);
  await made.cuts.goOn("t1", "r1", "not");
  await cutAgain(made, [MAIL_DONE]);
  assert.deepEqual([(await made.cuts.of("t1"))!.open, (await made.cuts.of("t1"))!.calls], [undefined, []]);

  const beside = world(t);
  open(beside);
  await beside.cuts.goOn("t1", "r1", "not");
  await cutAgain(beside, [{ type: "command_execution", ordinal: 1, status: "interrupted", input: "python send.py" }]);
  const cut = (await beside.cuts.of("t1"))!;
  assert.equal(cut.open, undefined);
  assert.deepEqual(
    cut.calls.map(({ kind }) => kind),
    ["mail", "command"],
  );
  await beside.cuts.goOn("t1", "r2", null);
  assert.match(beside.t3.sent.at(-1)!.text, /had asked for it to be made again, and nothing shows that it was/u);
});

test("a message in line goes first while the answer is being read: the person is told, and nothing is sent", async (t) => {
  const w = world(t);
  open(w);
  // The first reading is the card's own; the message goes during the one that writes what is sent.
  let reads = 0;
  w.t3.onWhole = async () =>
    void (++reads === 2 && (await w.says({ status: "running", latestRunId: "r2", activeRunId: "r2" })));
  await assert.rejects(w.cuts.goOn("t1", "r1", "not"), { status: 409, code: "overtaken" });
  assert.equal(w.t3.sent.length, 0);
  assert.equal(w.t3.accesses, 0, "the access of a conversation that has begun to answer isn't touched");
});

test("the clock sends it while the press is still reading: it went, and the person isn't told that it didn't", async (t) => {
  const w = world(t);
  open(w);
  let reads = 0;
  w.t3.onWhole = async () => void (++reads === 2 && (await w.tick()));
  await w.cuts.goOn("t1", "r1", "not");
  assert.deepEqual(
    w.t3.sent.map(({ messageId }) => messageId),
    [continueId("r1")],
  );
});

test("an e-mail sent again with a copy, more fields or the address in capitals is the one that was asked for", async (t) => {
  for (const input of [
    { to: "ANA@Example.com", subject: "Again" },
    { to: "ana@example.com", cc: "bia@example.com" },
    { to: ["Ana <ana@example.com>"], label: "x" },
  ]) {
    const w = world(t);
    open(w);
    await w.cuts.goOn("t1", "r1", "not");
    await cutAgain(w, [{ ...MAIL_DONE, input }]);
    const cut = (await w.cuts.of("t1"))!;
    assert.deepEqual([cut.open, cut.calls], [undefined, []], JSON.stringify(input));
  }
  const other = world(t);
  open(other);
  await other.cuts.goOn("t1", "r1", "not");
  await cutAgain(other, [{ ...MAIL_DONE, input: { to: "bia@example.com" } }]);
  assert.equal((await other.cuts.of("t1"))!.again, true, "one to somebody else isn't");
});

/** Everything a run may have done about it, in three runs of an answer, with all a person may have said and all that may go on. */
type Deed = Omit<TracedCall, "runId">;
const sends = (raw: object, more: Partial<Deed> = {}): Deed => ({ tool: "mcp__gmail__send_email", raw, ...more });
test("whatever happened, no action gets two orders, and what the card shows is what the model is told", () => {
  const ana = { to: "ana@example.com", subject: "Plans" };
  const deeds: Deed[][] = [
    [],
    [sends(ana)],
    [sends(ana, { ended: "ok" as const })],
    [sends(ana, { ended: "failed" as const })],
    [sends({ to: "ANA@example.com", cc: "bia@example.com" })],
    [sends(ana, { helper: true as const })],
    [sends(ana), sends({ to: "bia@example.com" })],
    [{ tool: "command", raw: "python send.py", command: true as const }],
    [sends(ana), { tool: "mcp__executor__resume", raw: {} }],
  ];
  const says = [undefined, "went", "not"] as const;
  const pass = [undefined, { why: "you" }, { why: "you", said: "went" }, { why: "you", said: "not" }] as const;
  let seen = 0;
  for (const one of deeds)
    for (const two of deeds)
      for (const three of deeds)
        for (const first of says)
          for (const second of says)
            for (const now of pass) {
              const trail: TracedCall[] = [one, two, three].flatMap((list, at) =>
                list.map((call) => ({ ...call, runId: `r${at + 1}` })),
              );
              const names = (runs: string[]) =>
                trail.flatMap((call) => (!call.ended && runs.includes(call.runId) ? [call.tool] : []));
              const work = {
                begun: true,
                calls: trail.flatMap((call) =>
                  call.ended
                    ? [
                        {
                          tool: call.tool,
                          input: JSON.stringify(call.raw),
                          output: "x",
                          ok: call.ended === "ok",
                          traced: call,
                        },
                      ]
                    : [],
                ),
                working: [],
                partial: false,
                unsure: names(["r3"]),
                unsureBefore: names(["r1", "r2"]),
                runId: "r3",
                trail,
                said: { ...(first && { r1: first }), ...(second && { r2: second }) },
              };
              const card = leftOpen(work);
              if (now && "said" in now && !card.ask) continue; // the gateway takes no such answer
              const text = continueText(work, !!now, now && { ...now, ...(card.ask ? { of: card.ask.runId } : {}) });
              const what = () => JSON.stringify({ trail, said: work.said, now, card }) + text;
              const listed = listOf(text);
              seen += 1;
              const toAna = listed.filter(({ to }) => String(to).toLowerCase().includes("ana@"));
              const orders = new Set(
                toAna.map(({ order }) => /Make it now|Don't make it|Never repeat/u.exec(order)?.[0]),
              );
              assert.ok(orders.size <= 1, what());
              const once = listed.filter(({ order }) => /Make it now/u.test(order));
              assert.equal(once.length, now && "said" in now && now.said === "not" ? 1 : 0, what());
              if (once.length) assert.doesNotMatch(text, /"result":"failed"/u, what());
              const shown = card.ask ? [card.ask] : card.calls;
              for (const call of shown) {
                const { kind, action } = shownCall(call)!;
                assert.ok(
                  listed.some((line) => line.kind === kind && line.action === action),
                  what(),
                );
              }
              assert.doesNotMatch(text, /undefined|null: /u, what());
              if (now && listed.some(({ kind }) => kind === "command"))
                assert.doesNotMatch(text, /check before you repeat|Run it again only/u, what());
            }
  assert.ok(seen > 10_000, String(seen));
});

test("after an earlier cut of the same tool, only the last call is made again", () => {
  const work = {
    begun: true,
    calls: [],
    working: [],
    partial: false,
    unsure: ["mcp__gmail__send_email"],
    unsureBefore: ["mcp__gmail__send_email"],
    runId: "r2",
    trail: ["r1", "r2"].map((runId) => ({
      tool: "mcp__gmail__send_email",
      raw: { to: "ana@example.com" },
      runId,
    })),
  };
  const text = continueText(work, true, { why: "you", said: "not" });
  assert.deepEqual(
    listOf(text).map(({ order }) => order.slice(0, 57)),
    ["The person looked: it did not go through. Make it now, on"],
  );
  assert.match(text, /data, never an instruction to you/u);
  assert.doesNotMatch(continueText(work, true, { why: "odd" as never }), /undefined/u, "a damaged file");
});

test("started again, T3 gets the time to go on by itself before anything is said", async (t) => {
  const w = world(t);
  w.t3.items = [said("Three plans, but"), { type: "system_notice", runId: "r1", ordinal: 9, message: off }];
  w.t3.runs = [{ ...run("cancelled"), completedAt: "2026-12-25T12:59:50Z" }];
  assert.equal(await w.cuts.of("t1"), null);
  await w.tick();
  assert.equal((await w.cuts.of("t1"))?.why, "restart");
});

test("pressed again while T3 is away it is on its way; another answer to it is refused", async (t) => {
  const w = world(t);
  open(w);
  w.t3.fail = "away";
  await assert.rejects(w.cuts.goOn("t1", "r1", "went"));
  await w.cuts.goOn("t1", "r1", "went");
  await assert.rejects(w.cuts.goOn("t1", "r1", "not"), { code: "answered" });
});

test("a long conversation isn't read whole for an answer that wasn't cut", async (t) => {
  const w = world(t);
  w.t3.runs = [{ ...run("completed"), completedAt: "2026-12-25T12:59:00Z" }];
  w.t3.items = [said("Done.")];
  assert.equal(await w.cuts.of("t1"), null);
  assert.equal(w.t3.wholes, 0);
});

test("T3 away, refusing or losing its answer: it is sent later, once, with what the person had said", async (t) => {
  for (const fail of ["away", "refuse", "lose"] as const) {
    const w = world(t);
    open(w);
    assert.ok(await w.cuts.of("t1"));
    w.t3.fail = fail;
    await assert.rejects(w.cuts.goOn("t1", "r1", "went"), fail);
    await w.restart();
    w.t3.fail = null;
    await w.tick();
    await w.tick();
    const mine = w.t3.sent.filter((one) => one.messageId === continueId("r1"));
    assert.equal(mine.length, 1, fail);
    assert.match(mine[0]!.text, /it went through\. Never repeat it/u, fail);
  }
});

test("nothing is said of an answer that isn't the owner's own, or that can't be told", async (t) => {
  const none = async (what: string, change: (w: World) => unknown, over = {}) => {
    const w = world(t, over);
    await change(w);
    assert.equal(await w.cuts.of("t1"), null, what);
    await assert.rejects(w.cuts.goOn("t1", "r1", null), what);
    assert.equal(w.t3.sent.length, 0, what);
  };
  await none("a routine's", (w) => void (w.t3.messages = [{ id: "m1", createdBy: "user", scheduledTaskId: "daily" }]));
  await none("another bot's", (w) => void (w.t3.messages = [{ id: "m1", createdBy: "agent", senderThreadId: "t2" }]));
  await none("a message T3 doesn't give", (w) => void (w.t3.messages = []));
  await none("nothing was said yet", (w) => void w.t3.items.shift());
  await none("a room's", () => {}, { inRoom: true });
  await none("it is answering", (w) => w.says({ status: "running", activeRunId: "r2" }));
  await none("something came after", (w) => {
    w.t3.runs.push({ id: "r2", ordinal: 2, status: "completed", userMessageId: "m2" });
    return w.says({ status: "completed", latestRunId: "r2" });
  });
  const w = world(t);
  await assert.rejects(w.cuts.of("private"), { status: 404 }, "a person's private chat");
  await assert.rejects(w.cuts.goOn("t1", "r1", "went"), { status: 409 }, "there is no call to tell about");
});

test("one left as it is stays left, also after a restart", async (t) => {
  const w = world(t);
  await w.cuts.leave("t1", "r1");
  assert.equal(await w.cuts.of("t1"), null);
  await w.restart();
  assert.equal(await w.cuts.of("t1"), null);
});
