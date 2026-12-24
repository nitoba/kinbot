// The reserve model (#423) against a fake T3: when a conversation moves and comes back, what is kept, and what never happens.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { sameModel, type ModelSelection } from "../shared/model.mts";
import { continueId, type PlanProvider, type ReserveChoice, type ReserveSettings } from "../shared/reserve.mts";
import { createPinStore } from "./model-guard.mts";
import { createReserve, type PaidUse, type ReserveTask } from "./reserve.mts";
import { createReserveStore } from "./reserve-store.mts";

const HOUR = 3_600_000;
const START = Date.parse("2026-12-24T13:00:00Z");
const OPUS: ModelSelection = { instanceId: "claude", model: "opus", options: [{ id: "effort", value: "high" }] };
const GPT: ModelSelection = { instanceId: "codex", model: "gpt" };
const API: ModelSelection = { instanceId: "google", model: "gemini" };
const iso = (at: number) => new Date(at).toISOString();

const settle = async () => {
  for (let i = 0; i < 12; i++) await new Promise((resolve) => setTimeout(resolve, 3));
};

type World = Awaited<ReturnType<typeof world>>;
async function world(
  t: TestContext,
  settings: Partial<ReserveSettings> = {},
  over: { inRoom?: boolean; isolated?: boolean } = {},
) {
  const dir = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "kinbot-reserve-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let at = START;
  const window = (percent: number, resetsAt: number | null = START + 2 * HOUR) => ({
    id: "five_hour",
    usedPercent: percent,
    ...(resetsAt ? { resetsAt: iso(resetsAt) } : {}),
  });
  const plans: Record<string, PlanProvider> = {
    claude: {
      instanceId: "claude",
      driver: "claudeAgent",
      displayName: "Claude",
      models: [{ slug: "opus" }, { slug: "sonnet" }],
      usageLimits: { windows: [window(20)] },
    },
    codex: {
      instanceId: "codex",
      driver: "codex",
      displayName: "Codex",
      models: [{ slug: "gpt" }],
      usageLimits: { windows: [{ id: "primary", usedPercent: 10, resetsAt: iso(START + 3 * HOUR) }] },
    },
    google: {
      instanceId: "google",
      driver: "opencode",
      displayName: "Google",
      auth: { type: "apiKey" },
      models: [{ slug: "gemini" }],
    },
  };
  type Thread = Record<string, unknown> & { id: string; modelSelection: ModelSelection };
  const t3 = {
    threads: new Map<string, Thread>(),
    items: {} as Record<string, object[]>,
    sent: new Map<string, { threadId: string; text: string; model: ModelSelection }>(),
    commands: [] as Record<string, unknown>[],
    refuse: null as string | null,
    runs: [] as { id: string; userMessageId?: string }[],
    messages: [] as { id?: string; scheduledTaskId?: string }[],
    paid: { usd: 0, unpriced: false } as PaidUse,
  };
  const pins = createPinStore({ file: path.join(dir, "routine-models.json") });
  const taskModels = new Map<string, ModelSelection>();
  const make = () => {
    const store = createReserveStore({ dir });
    const reserve = createReserve({
      store,
      providers: async () => structuredClone(Object.values(plans)),
      refreshLimits: async () => {},
      ownerOf: async (projectId) => (projectId === "p" ? { slug: "atlas" } : null),
      verdict: async () => ({ ok: true }),
      isolated: () => over.isolated ?? false,
      dispatch: async (command) => {
        const sent = command as Record<string, any>;
        if (t3.refuse === sent.type) throw new Error("T3 said no");
        t3.commands.push(sent);
        if (sent.type === "thread.model-selection.set")
          t3.threads.get(sent.threadId)!.modelSelection = sent.modelSelection;
        if (sent.type === "message.dispatch" && !t3.sent.has(sent.commandId))
          t3.sent.set(sent.commandId, {
            threadId: sent.threadId,
            text: sent.text,
            model: t3.threads.get(sent.threadId)!.modelSelection,
          });
      },
      projection: async (threadId) => ({
        thread: { modelSelection: t3.threads.get(threadId)?.modelSelection },
        turnItems: t3.items[threadId] ?? [],
        runs: t3.runs,
        messages: t3.messages,
      }),
      withAccess: async (_slug, threadId, send) => {
        await reserve.beforeAnswer(threadId);
        return send();
      },
      setTaskModel: async (id, model) => void taskModels.set(id, model),
      pins: {
        get: async (id) => (await pins.get())[id]?.modelSelection ?? null,
        hold: (id, model) => pins.hold(id, model),
        release: (id, model) => pins.release(id, model),
      },
      paidUse: async () => t3.paid,
      usd: async (choice) => choice.limit?.amount ?? 0,
      inRoom: async () => over.inRoom ?? false,
      hidden: async (id) => id === "private",
      personsRoutine: (id) => id === "persons",
      now: () => at,
    });
    return { reserve, store };
  };
  let now = make();
  const shell = (id = "t1") => ({ kind: "thread", thread: structuredClone(t3.threads.get(id)!) });
  const api = {
    t3,
    pins,
    taskModels,
    get reserve() {
      return now.reserve;
    },
    get store() {
      return now.store;
    },
    window,
    plan: (id: string, percent: number, resetsAt?: number | null) =>
      void (plans[id]!.usageLimits = { windows: [window(percent, resetsAt)] }),
    plans,
    /** Time passes; what the plans say is read again. */
    pass: (ms: number) => void (at += ms),
    now: () => at,
    async add(id = "t1", more: object = {}) {
      t3.threads.set(id, { id, projectId: "p", status: "completed", modelSelection: OPUS, ...more });
      now.reserve.noticeShell(shell(id));
      await settle();
    },
    async change(patch: object, id = "t1") {
      Object.assign(t3.threads.get(id)!, patch);
      now.reserve.noticeShell(shell(id));
      await settle();
    },
    async stops(runId = "r1", resetAt: number | null = START + 2 * HOUR, id = "t1") {
      await api.change(
        {
          status: "failed",
          lastErrorClass: "usage_limit",
          latestRunId: runId,
          activeRunId: null,
          usageLimitResetAt: resetAt && iso(resetAt),
          latestRunCompletedAt: iso(at),
        },
        id,
      );
    },
    /** The next message of a conversation: which model answers it. */
    async ask(id = "t1") {
      at += 10_000;
      await now.reserve.beforeAnswer(id);
      return t3.threads.get(id)!.modelSelection;
    },
    async tick(ms = 30_000) {
      at += ms;
      await now.reserve.tick();
      await settle();
    },
    /** The gateway stops and starts again; T3 kept its own. */
    async restart() {
      now = make();
      now.reserve.noticeShell({ kind: "snapshot", snapshot: { threads: structuredClone([...t3.threads.values()]) } });
      await settle();
    },
    settle,
  };
  await now.reserve.setSettings({ on: true, at: 90, plans: { claude: { model: GPT } }, bots: {}, ...settings });
  await api.add();
  return api;
}
const kinds = async (w: World, id = "t1") => ((await w.store.state()).events[id] ?? []).map((event) => event.kind);

test("off, nothing moves, whatever the plan says", async (t) => {
  const w = await world(t, { on: false });
  w.plan("claude", 100);
  assert.deepEqual(await w.ask(), OPUS);
  await w.stops();
  assert.equal(w.t3.sent.size, 0);
  assert.equal(w.t3.commands.length, 0);
});

test("at the chosen percent the next answer is the reserve's; under it, and with 'only at the end', it isn't", async (t) => {
  const w = await world(t);
  w.plan("claude", 89);
  assert.deepEqual(await w.ask(), OPUS);
  w.plan("claude", 90);
  assert.deepEqual(await w.ask(), GPT);
  assert.deepEqual(await kinds(w), ["switched"]);
  const end = await world(t, { at: 100 });
  end.plan("claude", 99);
  assert.deepEqual(await end.ask(), OPUS);
  end.plan("claude", 100);
  assert.deepEqual(await end.ask(), GPT);
});

test("never in the middle of an answer", async (t) => {
  const w = await world(t);
  w.plan("claude", 95);
  await w.change({ status: "running", activeRunId: "r1", latestRunId: "r1" });
  assert.deepEqual(await w.ask(), OPUS);
});

test("it comes back, exactly as it was, at the first answer after the plan renews, and not before", async (t) => {
  const w = await world(t);
  w.plan("claude", 92);
  await w.ask();
  w.pass(1 * HOUR);
  w.plan("claude", 88); // it wavers around the threshold: no flapping
  assert.deepEqual(await w.ask(), GPT);
  w.pass(1 * HOUR);
  assert.deepEqual(await w.ask(), OPUS, "effort included");
  assert.deepEqual(await kinds(w), ["switched", "back"]);
});

test("a plan that renews without saying when needs a clear fall", async (t) => {
  const w = await world(t);
  w.plan("claude", 93, null);
  await w.ask();
  w.plan("claude", 85, null);
  assert.deepEqual(await w.ask(), GPT);
  w.plan("claude", 12, null);
  assert.deepEqual(await w.ask(), OPUS);
});

test("a plan that only says when it renews takes its conversations back then", async (t) => {
  const w = await world(t);
  w.plans.claude!.usageLimits = { windows: [], unavailable: { reason: "probeFailed" } };
  await w.stops();
  assert.deepEqual(await w.ask(), GPT);
  w.pass(2 * HOUR);
  assert.deepEqual(await w.ask(), OPUS);
});

test("'Go back now' holds until the plan really stops", async (t) => {
  const w = await world(t);
  w.plan("claude", 92);
  await w.ask();
  await w.reserve.goBack("t1");
  assert.deepEqual(await w.ask(), OPUS);
  w.plan("claude", 98);
  assert.deepEqual(await w.ask(), OPUS);
  w.plan("claude", 100);
  assert.deepEqual(await w.ask(), GPT);
});

test("a model picked by hand stays, on the reserve or near the end; T3's late event is no pick", async (t) => {
  const w = await world(t);
  w.plan("claude", 92);
  await w.ask();
  const sonnet = { instanceId: "claude", model: "sonnet" };
  // An event from before the move arrives after it: T3 still holds the reserve.
  w.reserve.noticeShell({
    kind: "thread",
    thread: { id: "t1", projectId: "p", status: "completed", modelSelection: OPUS },
  });
  await w.settle();
  assert.equal(Object.keys((await w.store.state()).moves).length, 1);
  w.reserve.noticeShell({
    kind: "thread",
    thread: { id: "t1", projectId: "p", status: "completed", modelSelection: GPT },
  });
  await w.settle();
  await w.change({ modelSelection: sonnet });
  assert.deepEqual(await w.ask(), sonnet);
  w.pass(3 * HOUR);
  assert.deepEqual(await w.ask(), sonnet, "and nothing puts the old one back");
});

test("a plan that stops an answer: it goes on once, in the reserve, told of the app calls already made", async (t) => {
  const w = await world(t, { at: 100 });
  w.t3.items.t1 = [
    { type: "assistant_message", runId: "r1", status: "completed", ordinal: 1 },
    {
      type: "dynamic_tool",
      runId: "r1",
      status: "completed",
      toolName: "gmail.send",
      input: { to: "ana" },
      output: "sent 42",
      ordinal: 2,
    },
  ];
  await w.stops();
  await w.change({ updatedAt: "again" }); // the shell says the same thing twice
  assert.deepEqual([...w.t3.sent.keys()], [continueId("r1")]);
  const sent = w.t3.sent.get(continueId("r1"))!;
  assert.deepEqual(sent.model, GPT);
  assert.match(sent.text, /gmail\.send.*sent 42/u);
  assert.ok(
    w.t3.commands.some(
      (command) => (command.limitRecovery as { autoResume?: boolean } | undefined)?.autoResume === false,
    ),
    "T3's own resume is off for this run",
  );
});

test("an app call nobody knows the end of is never gone past alone", async (t) => {
  const w = await world(t, { at: 100 });
  w.t3.items.t1 = [
    { type: "dynamic_tool", runId: "r1", status: "failed", toolName: "gmail.send", input: {}, ordinal: 1 },
  ];
  await w.stops();
  for (let i = 0; i < 4; i++) await w.tick(2 * HOUR);
  assert.equal(w.t3.sent.size, 0);
  assert.deepEqual((await w.reserve.view()).threads.t1?.waiting?.unsure, ["gmail.send"]);
  assert.deepEqual(w.t3.threads.get("t1")!.modelSelection, OPUS, "and nothing moved meanwhile");
  w.plan("claude", 100, START + 90 * HOUR);
  await w.reserve.resume("t1");
  assert.match(w.t3.sent.get(continueId("r1"))!.text, /Never repeat them/u);
});

test("plan and reserve both out: kept once, sent once when one is back; cancelled, never", async (t) => {
  const w = await world(t);
  w.plan("claude", 100);
  w.plan("codex", 100, START + 3 * HOUR);
  assert.deepEqual(await w.ask(), OPUS, "no third model");
  await w.stops();
  await w.tick();
  assert.equal(w.t3.sent.size, 0);
  assert.equal((await w.reserve.view()).threads.t1?.waiting?.until, START + 2 * HOUR);
  await w.restart();
  await w.tick(2 * HOUR);
  await w.tick();
  assert.equal(w.t3.sent.size, 1);
  assert.deepEqual([...w.t3.sent.values()][0]!.model, OPUS);

  const c = await world(t);
  c.plan("claude", 100);
  c.plan("codex", 100);
  await c.stops();
  await c.reserve.cancel("t1");
  await c.tick(5 * HOUR);
  assert.equal(c.t3.sent.size, 0);
  assert.deepEqual(await kinds(c), ["cancelled"], "the card that waited is the one that says so");
});

test("a reserve that runs out never hands on: the plan's rest is used, or the message waits", async (t) => {
  const w = await world(t, {
    plans: { claude: { model: GPT }, codex: { model: API, limit: { amount: 9, currency: "USD" } } },
  });
  w.plan("claude", 92);
  await w.ask();
  await w.stops("r2", START + 3 * HOUR);
  assert.deepEqual(
    [...w.t3.sent.values()].map((sent) => sent.model),
    [OPUS],
  );
  w.plan("claude", 100);
  await w.stops("r3", START + 2 * HOUR);
  assert.equal(w.t3.sent.size, 1);
  assert.ok((await w.reserve.view()).threads.t1?.waiting);
});

test("a bot that never switches waits for its plan, and one with its own model uses it", async (t) => {
  const never = await world(t, { bots: { atlas: { mode: "never" } } });
  never.plan("claude", 95);
  assert.deepEqual(await never.ask(), OPUS);
  await never.stops();
  assert.equal(never.t3.sent.size, 0);
  await never.tick(2 * HOUR + 60_000);
  assert.deepEqual([...never.t3.sent.values()][0]?.model, OPUS);
  const own: ReserveChoice = {
    model: { instanceId: "codex", model: "gpt", options: [{ id: "effort", value: "low" }] },
  };
  const w = await world(t, { bots: { atlas: { mode: "own", choice: own } } });
  w.plan("claude", 95);
  assert.deepEqual(await w.ask(), own.model);
});

test("paid by use: only with an accepted limit, never past it, never with an unknown cost, and an answer stops at it", async (t) => {
  const none = await world(t, { plans: { claude: { model: API } } });
  none.plan("claude", 95);
  assert.deepEqual(await none.ask(), OPUS);
  const w = await world(t, { plans: { claude: { model: API, limit: { amount: 10, currency: "USD" } } } });
  w.plan("claude", 95);
  w.t3.paid = { usd: 0, unpriced: true };
  assert.deepEqual(await w.ask(), OPUS);
  w.t3.paid = { usd: 9, unpriced: false };
  assert.deepEqual(await w.ask(), API);
  await w.change({ status: "running", activeRunId: "r1", latestRunId: "r1" });
  w.t3.paid = { usd: 10, unpriced: false };
  await w.reserve.watch();
  assert.ok(w.t3.commands.some((command) => command.type === "thread.stop"));
  await w.change({ status: "interrupted", activeRunId: null });
  await w.reserve.watch();
  await w.settle();
  assert.deepEqual(
    [...w.t3.sent.values()].map((sent) => sent.model),
    [OPUS],
  );
  assert.deepEqual(await w.ask(), OPUS);
});

test("isolated bots stay on Claude", async (t) => {
  const w = await world(t, {}, { isolated: true });
  w.plan("claude", 100);
  assert.deepEqual(await w.ask(), OPUS);
  await w.ask();
  assert.deepEqual(await kinds(w), ["failed"], "said, and once");
});

test("T3 refuses the move: the conversation keeps its model and the record goes", async (t) => {
  const w = await world(t);
  w.plan("claude", 95);
  w.t3.refuse = "thread.model-selection.set";
  assert.deepEqual(await w.ask(), OPUS);
  assert.deepEqual((await w.store.state()).moves, {});
  assert.deepEqual(await kinds(w), ["failed"]);
});

test("a restart in the middle of a move finishes with what T3 holds, and the way back is the exact model", async (t) => {
  for (const [step, held] of [
    ["going", OPUS],
    ["going", GPT],
    ["returning", GPT],
    ["returning", OPUS],
  ] as const) {
    const w = await world(t);
    w.plan("claude", 92);
    await w.ask();
    await w.store.change((state) => void (state.moves.t1!.step = step));
    w.t3.threads.get("t1")!.modelSelection = held;
    await w.restart();
    w.pass(3 * HOUR);
    assert.deepEqual(await w.ask(), OPUS, `${step} with ${held.model}`);
    assert.deepEqual((await w.store.state()).moves, {});
  }
});

test("a stop that T3 didn't take is sent again under the same id", async (t) => {
  const w = await world(t, { at: 100 });
  w.t3.refuse = "message.dispatch";
  await w.stops();
  assert.equal(w.t3.sent.size, 0);
  w.t3.refuse = null;
  await w.restart();
  await w.tick();
  assert.deepEqual([...w.t3.sent.keys()], [continueId("r1")]);
});

test("a conversation that stopped before this was turned on doesn't wake up", async (t) => {
  const w = await world(t);
  const old = {
    status: "failed",
    lastErrorClass: "usage_limit",
    latestRunId: "old",
    latestRunCompletedAt: iso(START - HOUR),
  };
  await w.add("t2", old);
  await w.restart();
  await w.tick();
  assert.equal(w.t3.sent.size, 0);
});

test("a room's member and a helper are left to who waits for them; the room records the message before it goes", async (t) => {
  const w = await world(t, { at: 100 }, { inRoom: true });
  await w.stops();
  assert.equal(w.t3.sent.size, 0);
  const order: string[] = [];
  const outcome = await w.reserve.goOn("t1", "r1", {
    mayKeep: false,
    record: async (id) => void order.push(`${id} before ${w.t3.sent.size}`),
  });
  assert.equal(outcome, "go");
  assert.deepEqual(order, [`${continueId("r1")} before 0`]);
  assert.equal(w.t3.sent.size, 1);
  const helper = await world(t, { at: 100 });
  await helper.add("h1", { lineage: { parentThreadId: "t1", relationshipToParent: "subagent" } });
  await helper.stops("rh", null, "h1");
  assert.equal(helper.t3.sent.size, 0);
});

test("a routine of a person stops as before: nothing goes on in its name", async (t) => {
  const w = await world(t, { at: 100 });
  w.t3.messages = [{ id: "m1", scheduledTaskId: "persons" }];
  w.t3.runs = [{ id: "r1", userMessageId: "m1" }];
  await w.stops();
  assert.equal(w.t3.sent.size, 0);
});

test("a person's turn in a room is never kept for later", async (t) => {
  const w = await world(t, {}, { inRoom: true });
  w.plan("claude", 100);
  w.plan("codex", 100);
  await w.stops();
  const outcome = await w.reserve.goOn("t1", "r1", {
    mayKeep: false,
    record: async () => assert.fail("nothing to record"),
  });
  assert.equal(outcome, "none");
  await w.tick(5 * HOUR);
  assert.equal(w.t3.sent.size, 0);
});

test("a routine moves shortly before its time and its pin survives: held for the move, adopted again after", async (t) => {
  const w = await world(t);
  await w.pins.adopt("r-new", OPUS);
  await w.pins.adopt("r-own", OPUS);
  await w.add("kinbot-routine:1");
  w.plan("claude", 93);
  const task = (id: string, threadId: string | null, inMs: number): ReserveTask => ({
    id,
    projectId: "p",
    threadId,
    enabled: true,
    modelSelection: OPUS,
    nextRunAt: iso(w.now() + inMs),
  });
  w.reserve.noticeTasks([task("r-new", null, HOUR), task("r-own", "kinbot-routine:1", HOUR)]);
  await w.tick();
  assert.equal(w.taskModels.size, 0, "an hour before is too early");
  w.reserve.noticeTasks([task("r-new", null, 90_000), task("r-own", "kinbot-routine:1", 90_000)]);
  await w.tick();
  assert.deepEqual(w.taskModels.get("r-new"), GPT);
  assert.deepEqual(w.t3.threads.get("kinbot-routine:1")!.modelSelection, GPT);
  const during = await w.pins.get();
  assert.deepEqual(
    [during["r-new"]?.by, during["r-own"]?.by],
    ["app", "app"],
    "an older Kinbot puts them back by itself",
  );
  assert.ok(sameModel(during["r-new"]!.modelSelection, OPUS));
  await w.restart();
  w.pass(2 * HOUR);
  w.reserve.noticeTasks([task("r-new", null, 60_000), task("r-own", "kinbot-routine:1", 60_000)]);
  await w.tick();
  assert.deepEqual(w.taskModels.get("r-new"), OPUS);
  assert.deepEqual(w.t3.threads.get("kinbot-routine:1")!.modelSelection, OPUS);
  const after = await w.pins.get();
  assert.deepEqual([after["r-new"]?.by, after["r-own"]?.by], ["adopted", "adopted"]);
});

test("turned off, a conversation on the reserve goes back at its next answer", async (t) => {
  const w = await world(t);
  w.plan("claude", 95);
  await w.ask();
  await w.reserve.setSettings({ ...(await w.store.settings()), on: false });
  assert.deepEqual(await w.ask(), OPUS);
});

test("a private chat uses the reserve, and the owner is neither shown it nor can act on it", async (t) => {
  const w = await world(t);
  await w.add("private");
  w.plan("claude", 95);
  assert.deepEqual(await w.ask("private"), GPT);
  assert.deepEqual(Object.keys((await w.reserve.view()).threads), []);
  await assert.rejects(w.reserve.goBack("private"), { status: 404 });
});
