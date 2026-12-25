// "The answer stopped here" (section 54): which answers count as cut, by what T3 writes of them, and that one goes on once.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { STOPPED_BY_PERSON } from "../shared/cut-answer.mts";
import { continueId } from "../shared/reserve.mts";
import { commandReceipts, wholeOf } from "../scripts/t3-rules.mts";
import { createCutAnswers, whyCut } from "./cut-answer.mts";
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
    sent: [] as { messageId: string; commandId: string; text: string }[],
  };
  const make = () => {
    const seen = async () => {
      return wholeOf({
        thread: t3.thread,
        runs: t3.runs,
        messages: t3.messages,
        turnItems: t3.items.map((item, index) => ({ id: `i${index}`, ...item })),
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
      projection: seen,
      whole: seen,
      withAccess: async (_slug, _thread, send) => send(),
      setTaskModel: async () => {},
      pins: { get: async () => null, hold: async () => false, adopted: async () => false, release: async () => {} },
      paidUse: async () => ({ usd: 0, unpriced: false }),
      usd: async () => 0,
      inRoom: async () => over.inRoom ?? false,
      hidden: async (id) => id === "private",
      now: () => at,
    });
    reserve.noticeShell({ kind: "snapshot", snapshot: { threads: [t3.thread, { ...t3.thread, id: "private" }] } });
    return { reserve, cuts: createCutAnswers({ reserve, file: path.join(dir, "cut-answers.json") }) };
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
  assert.deepEqual(await w.cuts.of("t1"), { runId: "r1", why: "you", at: "2026-12-25T12:59:00Z", unsure: [] });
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
    ["went", /went through\. Never make it again: .*ana@example\.com/u, /Nobody knows/u],
    ["not", /did not go through\. Make it now, once.*send_email.*ana@example\.com/u, /Nobody knows/u],
    [null, /Nobody knows whether these calls went through: mcp__gmail__send_email/u, /The person looked/u],
  ] as const) {
    const w = world(t);
    open(w);
    const cut = await w.cuts.of("t1");
    assert.deepEqual(cut?.open, { tool: "mcp__gmail__send_email", to: "ana@example.com" });
    await w.cuts.goOn("t1", "r1", said_);
    assert.match(w.t3.sent[0]!.text, says);
    assert.doesNotMatch(w.t3.sent[0]!.text, never);
  }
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
