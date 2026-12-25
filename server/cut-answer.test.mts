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
import { askable, shownCall } from "./cut-calls.mts";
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
function world(t: TestContext, over: { inRoom?: boolean } = {}) {
  const dir = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "kinbot-cut-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let at = Date.parse("2026-12-25T13:00:00Z");
  const t3 = {
    receipts: commandReceipts(),
    fail: null as "refuse" | "lose" | "away" | null,
    messages: [{ id: "m1", createdBy: "user" }] as object[],
    items: [said("The B plan is the cheapest, but"), stop(STOPPED_BY_PERSON)] as object[],
    runs: [{ ...run("interrupted"), completedAt: "2026-12-25T12:59:00Z" }] as object[],
    thread: { id: "t1", projectId: "p", status: "interrupted", latestRunId: "r1", modelSelection: OPUS } as {
      id: string;
      [key: string]: unknown;
    },
    /** What a helper of the answer did, in a conversation of its own. */
    helper: [] as object[],
    wholes: 0,
    onWhole: async () => {},
    accesses: 0,
    sent: [] as { messageId: string; commandId: string; text: string }[],
  };
  const make = () => {
    const seen = async (id = "t1") => {
      return wholeOf({
        thread: t3.thread,
        runs: t3.runs,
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
        if (t3.fail === "away") throw new Error("T3 timed out");
        await t3.receipts(command, () => {
          if (t3.fail === "refuse") throw new Error("T3 said no");
          t3.sent.push(command as never);
        });
        if (t3.fail === "lose") throw new Error("timed out");
      },
      projection: async () => windowOf(await seen()) as never,
      whole: async (id) => {
        t3.wholes++;
        await t3.onWhole();
        return seen(id);
      },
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
    async restart() {
      now = make();
      await now.reserve.idle();
    },
    async tick() {
      at += 30_000;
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
    ["went", /went through\. Never make it again\. .*ana@example\.com/u, /Nobody knows/u],
    ["not", /did not go through\. Make that one now, once.*send_email.*ana@example\.com/u, /Nobody knows/u],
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

/** What the message to the model says was cut, never to be done again. */
const listOf = (text: string) => {
  const [, after] = text.split(/Never repeat any of it[^\n]*\n/u);
  return (after ?? "")
    .split("\n")
    .filter((line) => line.startsWith("- {"))
    .map((line) => JSON.parse(line.slice(2)) as Record<string, unknown>);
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
    assert.doesNotMatch(w.t3.sent[0]!.text, /Make that one now/u, what);
    // The model reads the very list the card shows, each by its own words.
    const listed = listOf(w.t3.sent[0]!.text);
    assert.deepEqual(
      listed.map(({ input: _input, ...one }) => one),
      cut.calls,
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
    listOf(w.t3.sent[0]!.text).map(({ input: _input, ...one }) => one),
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
    { tool: "mcp__gmail__send_email", raw: EMAIL, helper: true as const },
    { tool: "command", raw: "send", command: true as const },
  ])
    assert.equal(askable(call), false, JSON.stringify(call));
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
  assert.match(text, /a call you had been asked to make again, and it did not go through\. Make that one now, once/u);
  assert.match(text, /ana@example\.com/u);
  assert.doesNotMatch(text, /Never repeat/u);
  // And a third time, with the word "went" at last: nobody asks any more.
  await cutAgain(w, [], "r3", "r2");
  assert.equal((await w.cuts.of("t1"))!.again, true);
  await w.cuts.goOn("t1", "r3", "went");
  await cutAgain(w, [], "r4", "r3");
  assert.equal((await w.cuts.of("t1"))!.open, undefined);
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
    ["command", "mail"],
  );
  await beside.cuts.goOn("t1", "r2", null);
  assert.match(beside.t3.sent.at(-1)!.text, /had asked for this one to be made again, and nothing shows that it was/u);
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
  assert.match(text, /Make that one now, once, and then go on; any earlier one like it stays as said above/u);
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
    assert.match(mine[0]!.text, /went through\. Never make it again/u, fail);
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
  await w.cuts.leave("r1");
  assert.equal(await w.cuts.of("t1"), null);
  await w.restart();
  assert.equal(await w.cuts.of("t1"), null);
});
