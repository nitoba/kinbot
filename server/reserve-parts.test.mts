// The reserve model's pure parts (#423): what a plan's windows say, what an account paid by use cost, what a stopped answer had
// done, and that the rest of Kinbot (the model guard, a room, the usage ledger) agrees with it.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  continuedRun,
  continueId,
  originRun,
  runsOn,
  paidByUse,
  readPlan,
  type PlanProvider,
} from "../shared/reserve.mts";
import { reserveWhen } from "../shared/reserve-words.mts";
import { turnsFromProjection } from "./bot-usage.mts";
import { createModelGuard, createPinStore } from "./model-guard.mts";
import { stoppedWork } from "./reserve-continue.mts";
import { paidUseOf } from "./reserve-spend.mts";
import { reserveLeft } from "./rollback-limits.mts";
import { personRoom } from "./room-person-view.mts";
import { liveRunFromProjection } from "./spend-live.mts";
import { createRoutineHistory } from "./routine-history.mts";
import { recordedRoomReply } from "./room-lines.mts";

const NOW = Date.parse("2026-12-24T13:00:00Z");
const at = (hours: number) => new Date(NOW + hours * 3_600_000).toISOString();
const claude = (...windows: object[]): PlanProvider => ({
  instanceId: "c",
  driver: "claudeAgent",
  usageLimits: { windows },
});

test("the fullest window decides, another model's window doesn't, and one past its time is empty", () => {
  const plan = claude(
    { id: "five_hour", usedPercent: 40, resetsAt: at(2) },
    { id: "seven_day", usedPercent: 91, resetsAt: at(50) },
    { id: "seven_day_opus", usedPercent: 100, resetsAt: at(70) },
    { id: "monthly_spend", usedPercent: 100 },
  );
  assert.deepEqual(readPlan(plan, "claude-sonnet-5-6", 90, NOW), {
    percent: 91,
    renewsAt: Date.parse(at(50)),
    out: false,
  });
  assert.deepEqual(readPlan(plan, "claude-opus-5-6", 90, NOW), {
    percent: 100,
    renewsAt: Date.parse(at(70)),
    out: true,
  });
  assert.equal(readPlan(plan, "claude-opus-5-6", 90, NOW + 71 * 3_600_000).percent, 0);
  assert.deepEqual(readPlan(claude(), "x", 90, NOW), { percent: null, renewsAt: null, out: false });
});

test("a stop is believed over a percent that doesn't show it, until its time or for an hour", () => {
  const plan = claude({ id: "five_hour", usedPercent: 60, resetsAt: at(2) });
  assert.equal(readPlan(plan, "opus", 90, NOW, { at: NOW, until: NOW + 1000 }).out, true);
  assert.equal(readPlan(plan, "opus", 90, NOW + 2000, { at: NOW, until: NOW + 1000 }).out, false);
  assert.equal(readPlan(plan, "opus", 90, NOW + 59 * 60_000, { at: NOW, until: null }).out, true);
  assert.equal(readPlan(plan, "opus", 90, NOW + 61 * 60_000, { at: NOW, until: null }).out, false);
});

test("an API key is paid by use; a plan whose read failed is still a plan", () => {
  assert.equal(paidByUse({ instanceId: "a", driver: "claudeAgent" }), false, "T3 didn't read it yet");
  assert.equal(paidByUse({ instanceId: "a", driver: "claudeAgent", auth: { type: "apiKey" } }), true);
  assert.equal(paidByUse({ instanceId: "a", driver: "pi" }), true, "one T3 never reads a plan of");
  assert.equal(paidByUse({ instanceId: "a", auth: { type: "apiKey" }, usageLimits: { windows: [{}] } }), true);
  assert.equal(
    paidByUse({ instanceId: "a", usageLimits: { windows: [], unavailable: { reason: "unsupported" } } }),
    true,
  );
  assert.equal(
    paidByUse({ instanceId: "a", usageLimits: { windows: [], unavailable: { reason: "probeFailed" } } }),
    false,
  );
});

const entry = (key: string, more: object = {}) => ({
  key,
  day: "2026-12-10",
  bot: "a",
  source: "you" as const,
  model: "pro",
  input: 1e6,
  cached: 0,
  cacheWrite: 0,
  output: 0,
  instance: "google",
  ...more,
});

test("the month's cost of an account: its own turns, running ones too, each once, and unknown when one has no price", () => {
  const base = {
    prices: { pro: { input: 2, output: 4 } },
    instanceId: "google",
    model: "pro",
    today: "2026-12-24",
    running: [],
  };
  const entries = [
    entry("1"),
    entry("old", { day: "2026-11-30" }),
    entry("other", { instance: "codex" }),
    entry("before", { instance: undefined }),
  ];
  assert.deepEqual(paidUseOf({ ...base, entries }), { usd: 4, unpriced: false });
  const running = [
    {
      finished: [entry("1"), entry("2")],
      live: [{ key: "3", model: "pro", tokens: { input: 0, cached: 0, cacheWrite: 0, output: 1e6 } }],
    },
  ];
  assert.deepEqual(paidUseOf({ ...base, entries, running }), { usd: 10, unpriced: false, next: 4 });
  assert.equal(paidUseOf({ ...base, entries: [entry("1", { model: "new" })] }).unpriced, true);
});

test("the ledger writes down the account a turn ran on", () => {
  const [billed] = turnsFromProjection(
    {
      thread: { id: "t" },
      runs: [{ id: "r", modelSelection: { model: "gpt", instanceId: "codex" } }],
      attempts: [{ id: "a", runId: "r" }],
      providerTurns: [
        { id: "p", runAttemptId: "a", completedAt: at(0), turnTokenUsage: { inputTokens: 1, outputTokens: 1 } },
      ],
    },
    { bot: "atlas" },
  );
  assert.equal(billed?.instance, "codex");
});

const routineChain = {
  thread: { id: "t" },
  messages: [{ id: "scheduled-task-message:task-1:1:manual", scheduledTaskId: "task-1" }],
  runs: [
    {
      id: "r1",
      threadId: "t",
      status: "failed",
      userMessageId: "scheduled-task-message:task-1:1:manual",
      requestedAt: "2026-12-24T07:00:00Z",
      modelSelection: { model: "opus", instanceId: "claude" },
    },
    {
      id: "r2",
      threadId: "t",
      status: "completed",
      userMessageId: continueId("r1"),
      requestedAt: "2026-12-24T07:01:00Z",
      completedAt: "2026-12-24T07:02:00Z",
      modelSelection: { model: "gpt", instanceId: "codex" },
    },
  ],
  attempts: [{ id: "a2", runId: "r2" }],
};

for (const { when, chain } of [
  { when: "", chain: routineChain },
  {
    when: ", with its message out of T3's window",
    chain: { ...routineChain, messages: [] as typeof routineChain.messages },
  },
])
  test(`a routine that goes on in its reserve is still the routine: its spend, its limit, its history and what is to read${when}`, async (t) => {
    const used = { inputTokens: 10, outputTokens: 1 };
    const [spent] = turnsFromProjection(
      { ...chain, providerTurns: [{ id: "p", runAttemptId: "a2", completedAt: at(0), turnTokenUsage: used }] },
      { bot: "atlas" },
    );
    assert.deepEqual([spent?.source, spent?.task], ["routine", "task-1"]);
    const live = { ...chain, providerTurns: [{ id: "p", runAttemptId: "a2", status: "running", tokenUsage: used }] };
    assert.equal(liveRunFromProjection(live, "r2")?.task, "task-1");
    const dir = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "kinbot-reserve-history-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const read: { text: string }[] = [];
    const history = createRoutineHistory({ file: path.join(dir, "h.json"), onResult: (result) => read.push(result) });
    const turnItems = [{ type: "assistant_message", runId: "r2", text: "Tudo pago." }];
    await history.consumeProjection({ ...chain, turnItems } as never, new Set(["task-1"]));
    assert.deepEqual(
      (await history.get("task-1")).rows.map((row) => [row.runId, row.status]),
      [["r1", "completed"]],
    );
    assert.deepEqual(
      read.map((result) => result.text),
      ["Tudo pago."],
    );
  });

const item = (toolName: string, status: string, output?: unknown) => ({
  type: "dynamic_tool",
  runId: "r",
  toolName,
  status,
  output,
});

test("what a stopped answer did: a call with a result is done, one without is unknown", () => {
  const work = stoppedWork(
    {
      turnItems: [
        item("a", "completed", "ok"),
        item("b", "failed", "refused"),
        item("c", "failed"),
        item("d", "running"),
      ],
    },
    "r",
  );
  assert.deepEqual(
    work.calls.map((call) => [call.tool, call.ok]),
    [
      ["a", true],
      ["b", false],
    ],
  );
  assert.deepEqual(work.unsure, ["c", "d"]);
  assert.equal(stoppedWork({ turnItems: [{ type: "user_message", runId: "r" }] }, "r").begun, false);
});

test("a room reads the answer that went on, through every stop", () => {
  const runs = [
    { id: "r1", status: "failed", userMessageId: "m1" },
    { id: "r2", status: "failed", userMessageId: continueId("r1") },
    { id: "r3", status: "completed", userMessageId: continueId("r2") },
  ];
  assert.equal(continuedRun(runs, "r1"), "r3");
  const items = [{ id: "i", runId: "r3", type: "assistant_message", status: "completed", text: "Dois aceitam." }];
  assert.equal(recordedRoomReply(items, runs, { runId: "r1", status: "timeout" }, "done")?.text, "Dois aceitam.");
});

test("an answer T3 cut when it was started again goes on in the run T3 began for it; one that was whole stays its own", () => {
  const runs = [
    { id: "r1", status: "cancelled", userMessageId: "m1" },
    { id: "r2", status: "failed", userMessageId: "message:restart-continuation:r1", restartContinuationOfRunId: "r1" },
    { id: "r3", status: "completed", userMessageId: continueId("r2") },
    {
      id: "r4",
      status: "completed",
      userMessageId: "message:restart-continuation:r3",
      restartContinuationOfRunId: "r3",
    },
  ];
  assert.deepEqual(runsOn(runs, "r1"), ["r1", "r2", "r3"]);
  assert.equal(originRun(runs, runs[2]!).id, "r1");
  const items = [{ id: "i", runId: "r3", type: "assistant_message", status: "completed", text: "Enviado." }];
  assert.equal(recordedRoomReply(items, runs, { runId: "r1", status: "timeout" }, "done")?.text, "Enviado.");
});

test("the model guard leaves a conversation on its reserve, and still puts back one that only drifted", async (t) => {
  const dir = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "kinbot-reserve-guard-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const pins = createPinStore({ file: path.join(dir, "pins.json") });
  const opus = { instanceId: "claude", model: "opus" };
  const gpt = { instanceId: "codex", model: "gpt" };
  await pins.set("r1", opus);
  await pins.set("r2", opus);
  const sent: unknown[] = [];
  const upserts: any[] = [];
  let away = true;
  const guard = createModelGuard({
    pins,
    ownsProject: async () => ({ slug: "atlas", mainThreadId: "main" }),
    catalog: async () => ({ providers: [], preferences: {} }),
    dispatch: async (command) => sent.push(command),
    upsert: async (task) => upserts.push(task),
    projection: async () => null,
    standIn: async () => (away ? { on: gpt, from: opus } : null),
  });
  const thread = { id: "kinbot-routine:1", projectId: "p", modelSelection: gpt };
  guard.noticeShell({ kind: "thread", thread });
  const tasks = [
    { id: "r1", projectId: "p", threadId: thread.id, modelSelection: opus },
    { id: "r2", projectId: "p", threadId: null, modelSelection: gpt },
  ];
  await guard.noticeTasks(tasks);
  assert.deepEqual([sent.length, upserts.length], [0, 0]);
  away = false;
  await guard.noticeTasks(tasks);
  assert.equal(sent.length, 1);
  assert.deepEqual(upserts[0].modelSelection, opus);
});

test("a reserve the bot may no longer use: the guard puts back the model it left, not the bot's usual one", async (t) => {
  const dir = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "kinbot-reserve-guard-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sonnet = { instanceId: "claude", model: "sonnet" };
  const gpt = { instanceId: "codex", model: "gpt" };
  const sent: any[] = [];
  const guard = createModelGuard({
    pins: createPinStore({ file: path.join(dir, "pins.json") }),
    ownsProject: async () => ({ slug: "atlas", mainThreadId: "main" }),
    catalog: async () => ({
      providers: [
        { instanceId: "claude", enabled: true, models: [{ slug: "sonnet" }, { slug: "opus" }] },
        { instanceId: "codex", enabled: false, models: [{ slug: "gpt" }] },
      ],
      preferences: {},
    }),
    dispatch: async (command) => sent.push(command),
    upsert: async () => {},
    projection: async () => null,
    standIn: async () => ({ on: gpt, from: sonnet }),
  });
  guard.noticeShell({
    kind: "snapshot",
    snapshot: {
      projects: [{ id: "p", defaultModelSelection: { instanceId: "claude", model: "opus" } }],
      threads: [{ id: "main", projectId: "p", modelSelection: gpt }],
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(
    sent.map((command) => command.modelSelection),
    [sonnet],
  );
});

test("when it comes back, as people say it", () => {
  const zone = "America/Sao_Paulo";
  assert.equal(reserveWhen("pt-BR", NOW + 5 * 3_600_000, NOW, zone), "às 15:00");
  assert.equal(reserveWhen("pt-BR", NOW + 24 * 3_600_000, NOW, zone), "amanhã às 10:00");
  assert.equal(reserveWhen("pt-BR", NOW + 72 * 3_600_000, NOW, zone), "domingo");
  assert.equal(reserveWhen("en", NOW + 72 * 3_600_000, NOW, zone), "on Sunday");
});

const use = (userMessageId: string, messages: object[]) =>
  turnsFromProjection(
    {
      thread: { id: "t1" },
      runs: [{ id: "r1", userMessageId, requestedAt: "2026-12-24T12:00:00Z", modelSelection: { model: "gpt" } }],
      attempts: [{ id: "a1", runId: "r1" }],
      messages,
      providerTurns: [
        {
          id: "p1",
          runAttemptId: "a1",
          completedAt: "2026-12-24T12:01:00Z",
          turnTokenUsage: { usageStatus: "complete", inputTokens: 1, outputTokens: 1 },
        },
      ],
    } as Parameters<typeof turnsFromProjection>[0],
    { bot: "atlas", timeZone: "UTC" },
  )[0]!;
test("whose an answer is when T3's window lacks its message, and when a note of Kinbot's came first", () => {
  const routine = use("scheduled-task-message:scheduled-task:7f:1766577600000:schedule", []);
  assert.deepEqual([routine.source, routine.task], ["routine", "scheduled-task:7f"]);
  const note = { id: "kinbot-reserve-note:r0", runId: "r1", createdBy: "agent", creationSource: "server" };
  assert.equal(use(note.id, [note, { id: "m1", runId: "r1", createdBy: "user" }]).source, "you");
  assert.equal(use(note.id, [note]).source, "you");
  assert.equal(use("m2", [{ id: "m2", createdBy: "agent" }]).source, "bot");
});

test("a rollback says which conversations stay on their reserve, and nothing when there are none", (t) => {
  const dir = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "kinbot-reserve-rollback-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const old = path.join(dir, "0.13.0");
  assert.equal(reserveLeft(old, dir), null);
  writeFileSync(path.join(dir, "reserve-state.json"), JSON.stringify({ moves: { t1: {} } }));
  assert.match(reserveLeft(old, dir)!, /^1 conversation is on a reserve model/u);
  writeFileSync(path.join(dir, "reserve-state.json"), JSON.stringify({ moves: {}, kept: { t1: {}, t2: {} } }));
  assert.match(reserveLeft(old, dir)!, /^2 messages are kept .* won't be sent by 0\.13\.0/u);
  mkdirSync(path.join(old, "server"), { recursive: true });
  writeFileSync(path.join(old, "server", "reserve.mts"), "");
  assert.equal(reserveLeft(old, dir), null);
});

const member = (slug: string) => ({ slug, threadId: `t-${slug}`, status: "ready" });

test("a person is told only that a bot is on another model: never which, nor in what conversation", () => {
  const room = {
    id: "r",
    name: "infra",
    settings: {},
    members: [member("atlas"), member("dev")],
    formerMembers: [],
    turns: [],
  };
  const view = personRoom(room as never, new Map([["atlas", { name: "Atlas" }]]), null, { away: new Set(["t-atlas"]) });
  assert.deepEqual(
    view.members.map((one) => one.otherModel),
    [true, undefined],
  );
  assert.doesNotMatch(JSON.stringify(view), /t-atlas|gpt|codex/iu);
});
