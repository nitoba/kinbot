// (#296, #299) A routine's check before its run, the run it holds, why a run was missed, and keeping the computer awake.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createAwakeJournal, spanAt, usualSleepHour, type AwakeSpan } from "./awake-journal.mts";
import { createKeepAwake, holdCommand, nextWake } from "./keep-awake.mts";
import { readCheckOutput, runCheck } from "./routine-check-run.mts";
import { createRoutineGate, slotBefore, type RoutineGate } from "./routine-gate.mts";
import { createRoutineCheckTools } from "./routine-gate-mcp.mts";
import { createRoutineHistory, type RoutineTask } from "./routine-history.mts";
import { findBwrap } from "./isolation.mts";
import { healthDots } from "../shared/routine-run-state.mts";

const scratch = () => mkdtempSync(path.join(tmpdir(), "kinbot-gate-"));

test("a check's answer is its last line of JSON; anything else is a failed check", () => {
  assert.deepEqual(readCheckOutput('log line\n{"new": false}\n', 0), { outcome: "nothing-new" });
  assert.deepEqual(readCheckOutput('{"new": true, "summary": "3  new\\nemails"}', 0), {
    outcome: "new",
    summary: "3 new emails",
  });
  assert.equal(readCheckOutput('{"new": false}', 1).outcome, "failed", "a non-zero exit is never 'nothing new'");
  assert.equal(readCheckOutput("nothing new", 0).outcome, "failed");
  assert.equal(readCheckOutput('{"new": "no"}', 0).outcome, "failed");
  assert.equal(readCheckOutput("", 0).outcome, "failed");
  assert.equal(readCheckOutput(`{"new": true, "summary": "${"x".repeat(500)}"}`, 0).summary?.length, 120);
});

test("a check runs in the bot's folder and nowhere else", async (t) => {
  const bwrap = findBwrap();
  if (process.platform !== "linux" || !bwrap) return t.skip("needs bubblewrap");
  const root = scratch();
  const bot = path.join(root, "bot");
  mkdirSync(bot);
  // Something of the owner's beside the bot: the sandbox must not see it.
  const secret = path.join(root, "secret.txt");
  writeFileSync(secret, "owner's");
  try {
    const sandbox = { isolated: () => true, sandbox: () => bwrap };
    const wrote = await runCheck({
      botDir: bot,
      sandbox,
      env: { KINBOT_SINCE: "2026-12-12T10:30:00.000Z" },
      script: `echo "$KINBOT_SINCE" > seen.txt; test -e ${JSON.stringify(secret)} && echo '{"new": true}' || echo '{"new": false}'`,
    });
    assert.equal(wrote.outcome, "nothing-new", "the owner's file is not there");
    assert.equal(readFileSync(path.join(bot, "seen.txt"), "utf8").trim(), "2026-12-12T10:30:00.000Z");
    const home = await runCheck({
      botDir: bot,
      sandbox,
      script: `test -e ${JSON.stringify(path.join(homedir(), ".bashrc"))} && echo '{"new": true}' || echo '{"new": false}'`,
    });
    assert.equal(home.outcome, "nothing-new", "nor the owner's home");
    // The network is the bot's: a feed on this computer answers.
    const { createServer } = await import("node:http");
    const server = createServer((_req, res) => res.end("fresh")).listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const port = (server.address() as { port: number }).port;
    if (
      ["/usr/bin/curl", "/bin/curl"].some((file) => {
        try {
          readFileSync(file);
          return true;
        } catch {
          return false;
        }
      })
    ) {
      const net = await runCheck({
        botDir: bot,
        sandbox,
        script: `test "$(curl -s http://127.0.0.1:${port}/)" = fresh && echo '{"new": true}' || echo '{"new": false}'`,
      });
      assert.equal(net.outcome, "new");
    }
    server.close();
    const slow = await runCheck({ botDir: bot, sandbox, timeoutMs: 300, script: "sleep 5; echo '{\"new\": false}'" });
    assert.deepEqual(slow, { outcome: "failed", error: "too slow" });
    assert.equal((await runCheck({ botDir: bot, sandbox, script: "exit 3" })).outcome, "failed");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("isolated bots with no sandbox run no check: the routine runs as before", async () => {
  const root = scratch();
  try {
    const result = await runCheck({
      botDir: root,
      sandbox: { isolated: () => true, sandbox: () => null },
      script: "echo '{\"new\": false}'",
    });
    assert.deepEqual(result, { outcome: "failed", error: "no sandbox" });
    if (process.platform === "win32") return; // a check is a /bin/sh script: there it fails, and the routine runs as before
    // Not isolated, a bot already runs as the owner: the script runs as a plain child in its folder.
    const plain = await runCheck({
      botDir: root,
      sandbox: { isolated: () => false, sandbox: () => null },
      script: 'echo \'{"new": true, "summary": "one"}\'',
    });
    assert.deepEqual(plain, { outcome: "new", summary: "one" });
    const linked = path.join(root, "link");
    const { symlinkSync } = await import("node:fs");
    symlinkSync(root, linked);
    assert.deepEqual(
      await runCheck({ botDir: linked, sandbox: { isolated: () => false, sandbox: () => null }, script: "true" }),
      { outcome: "failed", error: "no folder" },
      "a bot folder that is a link runs nothing",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/** Waits for what has to be true, however slow the disk is. */
async function until(done: () => boolean) {
  for (const last = Date.now() + 20_000; !done(); await new Promise((resolve) => setTimeout(resolve, 5)))
    if (Date.now() > last) throw new Error("it never happened");
}
/** A gate over a fake T3 and a fake check, on a clock the test moves. */
function rig({ outcome = "nothing-new" as "new" | "nothing-new" | "failed", owner = "atlas" } = {}) {
  const dir = scratch();
  let clock = Date.parse("2026-12-14T10:28:00.000Z");
  const slot = "2026-12-14T10:30:00.000Z";
  const calls: Array<{ id: string; enabled: boolean }> = [];
  const runs: Array<Record<string, string>> = [];
  const task: RoutineTask = {
    id: "task-brief",
    enabled: true,
    title: "Daily brief",
    schedule: { type: "fixed_time", timeOfDay: "07:30" },
    nextRunAt: slot,
    lastRunAt: "2026-12-13T10:30:00.000Z",
  };
  const journal = createAwakeJournal({ file: path.join(dir, "journal.json"), now: () => clock });
  const keepAwake = createKeepAwake({ file: path.join(dir, "awake.json"), now: () => clock, found: () => false });
  let changes = 0;
  const make = () =>
    createRoutineGate({
      file: path.join(dir, "checks.json"),
      rpc: async () => ({
        call: async (_tag: string, payload: Record<string, unknown>) => {
          calls.push({ id: String(payload.id), enabled: payload.enabled as boolean });
          return {};
        },
      }),
      owner: async () => ({ slug: owner, dir }),
      run: async (input) => {
        runs.push(input.env);
        return outcome === "new" ? { outcome, summary: "2 new emails" } : { outcome };
      },
      journal,
      keepAwake,
      now: () => clock,
      onChange: () => void changes++,
    });
  return {
    dir,
    task,
    slot,
    calls,
    runs,
    make,
    at: (iso: string) => (clock = Date.parse(iso)),
    /** A check starts with the tick itself and is over once what it found is saved; with none due, there is nothing to wait for. */
    settle: (gate: RoutineGate) => until(() => gate.checking().length === 0),
    /** Turning a routine on again says it changed once that is saved. */
    released: () => {
      const before = changes;
      return until(() => changes > before);
    },
    done: () => rmSync(dir, { recursive: true, force: true }),
  };
}

test("with nothing new, the run is held: T3 turns it off for that time, and on again after it", async () => {
  const r = rig();
  try {
    const gate = r.make();
    await gate.setCheck(r.task.id, "atlas", "Is there new email?", "echo '{\"new\": false}'");
    // Two minutes before: too early.
    gate.noticeTasks([r.task], "America/Sao_Paulo");
    await r.settle(gate);
    assert.equal(r.runs.length, 0);
    r.at("2026-12-14T10:28:45.000Z");
    gate.tick();
    await r.settle(gate);
    assert.equal(r.runs.length, 1, "a minute and a half before, the check runs");
    assert.equal(r.runs[0].KINBOT_SINCE, r.task.lastRunAt);
    assert.deepEqual(r.calls, [{ id: r.task.id, enabled: false }]);
    assert.deepEqual(gate.held(), { [r.task.id]: r.slot });
    const [row] = gate.rows(r.task.id);
    assert.equal(row.status, "nothing_new");
    assert.equal(row.at, r.slot);
    assert.deepEqual(
      healthDots([row]).map((dot) => dot.state),
      ["quiet"],
      "a held run is a quiet dot: nothing to say, nothing spent",
    );
    // The same time is never checked twice.
    gate.tick();
    await r.settle(gate);
    assert.equal(r.runs.length, 1);
    // After its time, it is turned on again (T3 then counts from the next time).
    gate.noticeTasks([{ ...r.task, enabled: false, nextRunAt: null }]);
    r.at("2026-12-14T10:30:31.000Z");
    gate.tick();
    await r.released();
    assert.deepEqual(r.calls.at(-1), { id: r.task.id, enabled: true });
    assert.deepEqual(gate.held(), {});
  } finally {
    r.done();
  }
});

test("a gateway that stopped while a run was held turns the routine on again when it starts", async () => {
  const r = rig();
  try {
    const gate = r.make();
    await gate.setCheck(r.task.id, "atlas", "New email?", "true");
    r.at("2026-12-14T10:28:45.000Z");
    gate.noticeTasks([r.task]);
    await r.settle(gate);
    assert.deepEqual(gate.held(), { [r.task.id]: r.slot });
    // A new gateway reads the hold from disk.
    r.at("2026-12-14T11:00:00.000Z");
    const again = r.make();
    assert.deepEqual(again.held(), { [r.task.id]: r.slot });
    again.tick();
    await r.released();
    assert.deepEqual(r.calls.at(-1), { id: r.task.id, enabled: true });
    assert.deepEqual(again.held(), {});
  } finally {
    r.done();
  }
});

test("something new, or a check that fails, lets the run go; the history says which", async () => {
  for (const outcome of ["new", "failed"] as const) {
    const r = rig({ outcome });
    try {
      const gate = r.make();
      await gate.setCheck(r.task.id, "atlas", "New email?", "true");
      r.at("2026-12-14T10:28:45.000Z");
      gate.noticeTasks([r.task], "UTC");
      await r.settle(gate);
      assert.deepEqual(r.calls, [], `${outcome}: nothing held`);
      assert.deepEqual(gate.rows(r.task.id), []);
      const row = gate.annotate(
        {
          id: "execution:t:r",
          taskId: r.task.id,
          at: "2026-12-14T10:30:02.000Z",
          status: "completed",
          trigger: "scheduled",
          threadId: "t",
          runId: "r",
          source: "execution",
          meta: { dispatchedAt: "2026-12-14T10:30:00.500Z" },
        },
        r.task,
      );
      assert.equal(row.meta?.check?.outcome, outcome);
      if (outcome === "new") assert.equal(row.meta?.check?.summary, "2 new emails");
    } finally {
      r.done();
    }
  }
});

test("a check turned off, a paused routine, a once routine or another bot's script hold nothing", async () => {
  const r = rig({ owner: "dev" });
  try {
    const gate = r.make();
    await gate.setCheck(r.task.id, "atlas", "New email?", "true");
    r.at("2026-12-14T10:28:45.000Z");
    gate.noticeTasks([r.task]);
    await r.settle(gate);
    assert.deepEqual(r.runs, [], "a routine now Dev's doesn't run Atlas's script");
    assert.deepEqual(r.calls, []);
    await gate.setOn(r.task.id, false);
    const other = rig();
    const second = other.make();
    await second.setCheck(other.task.id, "atlas", "New?", "true");
    await second.setOn(other.task.id, false);
    other.at("2026-12-14T10:28:45.000Z");
    second.noticeTasks([other.task, { ...other.task, id: "paused", enabled: false }]);
    second.noticeTasks([{ ...other.task, id: "once", schedule: { type: "once" } }]);
    await other.settle(second);
    assert.deepEqual(other.runs, []);
    other.done();
  } finally {
    r.done();
  }
});

test("the bot's tools: only a routine's own bot writes its check, and only for a timed routine", async () => {
  const r = rig();
  try {
    const gate = r.make();
    const tasks = [r.task, { ...r.task, id: "hook", schedule: { type: "webhook" } }];
    const call = createRoutineCheckTools({ gate, tasks: () => tasks, ownerOf: async () => "atlas" });
    const as = (slug: string) => ({ botFor: async () => ({ slug, workspaceRoot: r.dir }) });
    const set = { routineId: r.task.id, threadId: "t", says: "Is there new email?", script: "true" };
    assert.equal((await call("routine_check_set", set, as("dev"))).isError, true, "Dev can't write Atlas's");
    assert.equal((await call("routine_check_set", { ...set, routineId: "hook" }, as("atlas"))).isError, true);
    assert.equal((await call("routine_check_set", { ...set, routineId: "nope" }, as("atlas"))).isError, true);
    assert.equal((await call("routine_check_set", { ...set, script: "" }, as("atlas"))).isError, true);
    const saved = await call("routine_check_set", set, as("atlas"));
    assert.equal(saved.isError, undefined);
    assert.deepEqual(JSON.parse(saved.content[0].text), { says: "Is there new email?", on: true });
    // The person turned it off; the bot changing the script keeps that choice.
    await gate.setOn(r.task.id, false);
    await call("routine_check_set", { ...set, script: "false" }, as("atlas"));
    assert.equal(gate.check(r.task.id)?.on, false);
    assert.equal(gate.check(r.task.id)?.script, "false");
    await call("routine_check_clear", set, as("atlas"));
    assert.equal(gate.check(r.task.id), null);
  } finally {
    r.done();
  }
});

test("the history shows a held run beside T3's, as a quiet dot", async () => {
  const dir = scratch();
  try {
    const history = createRoutineHistory({
      file: path.join(dir, "history.json"),
      extraRows: (taskId) => [
        {
          id: `check:${taskId}:2026-12-14T10:30:00.000Z`,
          taskId,
          at: "2026-12-14T10:30:00.000Z",
          status: "nothing_new",
          trigger: "scheduled",
          threadId: null,
          runId: null,
          source: "check",
        },
      ],
    });
    const got = await history.get("task-brief");
    assert.deepEqual(
      got.rows.map((row) => row.status),
      ["nothing_new"],
    );
    const health = await history.health(["task-brief"], 7, () => 300_000);
    assert.deepEqual(
      health["task-brief"].dots.map((dot) => dot.state),
      ["quiet"],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the journal tells off from asleep, and Kinbot stopped from the computer off", () => {
  const dir = scratch();
  try {
    const file = path.join(dir, "journal.json");
    let wall = Date.parse("2026-12-14T05:00:00.000Z");
    let mono = 1000;
    writeFileSync(file, JSON.stringify({ version: 1, beat: "2026-12-14T02:00:00.000Z", spans: [] }));
    // Booted at 4:50: it was off from the last beat.
    const off = createAwakeJournal({
      file,
      now: () => wall,
      mono: () => mono,
      bootedAt: () => Date.parse("2026-12-14T04:50:00.000Z"),
      online: () => true,
    });
    off.start();
    off.close();
    assert.deepEqual(
      off.spans().map((span) => [span.kind, span.from, span.to]),
      [["off", "2026-12-14T02:00:00.000Z", "2026-12-14T05:00:00.000Z"]],
    );
    // Asleep: the wall clock jumped an hour while the monotonic one moved a minute.
    wall += 60 * 60_000;
    mono += 60_000;
    void off.tick();
    const asleep = off.spans().at(-1)!;
    assert.equal(asleep.kind, "asleep");
    assert.equal(Date.parse(asleep.to) - Date.parse(asleep.from), 59 * 60_000);
    // Kinbot stopped, the computer stayed on.
    writeFileSync(file, JSON.stringify({ version: 1, beat: "2026-12-14T08:00:00.000Z", spans: [] }));
    const stopped = createAwakeJournal({
      file,
      now: () => Date.parse("2026-12-14T09:00:00.000Z"),
      bootedAt: () => Date.parse("2026-12-01T00:00:00.000Z"),
      online: () => true,
    });
    stopped.start();
    stopped.close();
    assert.equal(stopped.spans()[0].kind, "stopped");
    // No network for a while, then back.
    let online = false;
    let now = Date.parse("2026-12-14T10:00:00.000Z");
    const net = createAwakeJournal({ file: path.join(dir, "net.json"), now: () => now, online: () => online });
    void net.tick();
    now += 10 * 60_000;
    online = true;
    void net.tick();
    assert.equal(net.spans().at(-1)?.kind, "offline");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the reason for a moment is the deepest span around it; the usual sleep hour needs three nights", () => {
  const spans: AwakeSpan[] = [
    { kind: "offline", from: "2026-12-14T04:00:00.000Z", to: "2026-12-14T11:00:00.000Z" },
    { kind: "asleep", from: "2026-12-14T05:00:00.000Z", to: "2026-12-14T10:40:00.000Z" },
  ];
  assert.equal(spanAt(spans, Date.parse("2026-12-14T10:30:00.000Z"))?.kind, "asleep");
  assert.equal(spanAt(spans, Date.parse("2026-12-14T10:50:00.000Z"))?.kind, "offline");
  assert.equal(spanAt(spans, Date.parse("2026-12-14T12:00:00.000Z")), null);
  const nights = [10, 11, 12].map((day) => ({
    kind: "asleep" as const,
    from: `2026-12-${day}T05:05:00.000Z`,
    to: `2026-12-${day}T10:00:00.000Z`,
  }));
  const now = Date.parse("2026-12-14T12:00:00.000Z");
  assert.equal(usualSleepHour(nights, now, "America/Sao_Paulo"), 2);
  assert.equal(usualSleepHour(nights.slice(0, 2), now, "America/Sao_Paulo"), null);
});

test("a missed run says why, and a late run says why it waited", async () => {
  const r = rig();
  try {
    const journalFile = path.join(r.dir, "journal.json");
    writeFileSync(
      journalFile,
      JSON.stringify({
        version: 1,
        beat: null,
        spans: [{ kind: "off", from: "2026-12-14T05:00:00.000Z", to: "2026-12-14T10:10:00.000Z" }],
      }),
    );
    const gate = r.make();
    const missed = gate.annotate(
      {
        id: "missed:x",
        taskId: r.task.id,
        at: "2026-12-14T09:30:00.000Z",
        status: "missed",
        trigger: "scheduled",
        threadId: null,
        runId: null,
        source: "reconcile",
      },
      r.task,
    );
    // The journal was read when the rig made it: a fresh one sees the file.
    const fresh = createRoutineGate({
      file: path.join(r.dir, "checks.json"),
      rpc: async () => ({ call: async () => ({}) }),
      owner: async () => null,
      run: async () => ({ outcome: "new" }),
      journal: createAwakeJournal({ file: journalFile }),
      keepAwake: createKeepAwake({ file: path.join(r.dir, "awake.json"), found: () => false }),
    });
    fresh.noticeTasks([r.task], "America/Sao_Paulo");
    const why = fresh.annotate({ ...missed, meta: null }, r.task);
    assert.deepEqual(why.meta?.why, {
      kind: "off",
      from: "2026-12-14T05:00:00.000Z",
      to: "2026-12-14T10:10:00.000Z",
    });
    // 7:30 in São Paulo is 10:30 UTC; a run dispatched at 10:42 with the computer off until 10:40 ran late.
    const late = fresh.annotate(
      {
        id: "execution:t:r",
        taskId: r.task.id,
        at: "2026-12-14T10:42:00.000Z",
        status: "completed",
        trigger: "scheduled",
        threadId: "t",
        runId: "r",
        source: "execution",
      },
      r.task,
    );
    assert.equal(late.meta?.late, undefined, "the computer was on again at 10:10: no reason, no 'late'");
    writeFileSync(
      journalFile,
      JSON.stringify({
        version: 1,
        beat: null,
        spans: [{ kind: "asleep", from: "2026-12-14T05:00:00.000Z", to: "2026-12-14T10:40:00.000Z" }],
      }),
    );
    const slept = createRoutineGate({
      file: path.join(r.dir, "checks.json"),
      rpc: async () => ({ call: async () => ({}) }),
      owner: async () => null,
      run: async () => ({ outcome: "new" }),
      journal: createAwakeJournal({ file: journalFile }),
      keepAwake: createKeepAwake({ file: path.join(r.dir, "awake.json"), found: () => false }),
    });
    slept.noticeTasks([r.task], "America/Sao_Paulo");
    const woke = slept.annotate({ ...late, meta: null }, r.task);
    assert.equal(woke.meta?.late?.slot, "2026-12-14T10:30:00.000Z");
    assert.equal(woke.meta?.late?.why.kind, "asleep");
    assert.equal(
      slotBefore("07:30", "America/Sao_Paulo", Date.parse("2026-12-14T10:42:00.000Z")),
      Date.parse("2026-12-14T10:30:00.000Z"),
    );
    assert.equal(
      slotBefore("07:30", "America/Sao_Paulo", Date.parse("2026-12-14T10:20:00.000Z")),
      Date.parse("2026-12-13T10:30:00.000Z"),
    );
  } finally {
    r.done();
  }
});

/** A child process the test controls. */
function fakeChild() {
  const child = Object.assign(new EventEmitter(), {
    stderr: Object.assign(new EventEmitter(), { setEncoding: () => child.stderr }),
    killed: false,
    kill() {
      child.killed = true;
      return true;
    },
  });
  return child;
}

test("keep awake holds sleep off only in the 10 minutes before a run, and says when the system refuses", async () => {
  const dir = scratch();
  try {
    let clock = Date.parse("2026-12-14T10:00:00.000Z");
    const spawned: Array<{ command: string; args: string[]; child: ReturnType<typeof fakeChild> }> = [];
    const awake = createKeepAwake({
      file: path.join(dir, "awake.json"),
      platform: "linux",
      now: () => clock,
      found: (file) => file === "/usr/bin/systemd-inhibit" || file === "/usr/bin/sleep",
      spawn: (command, args) => {
        const child = fakeChild();
        spawned.push({ command, args, child });
        return child as never;
      },
    });
    const task = {
      enabled: true,
      schedule: { type: "fixed_time" },
      nextRunAt: "2026-12-14T10:30:00.000Z",
    };
    awake.noticeTasks([task]);
    assert.equal(spawned.length, 0, "off: nothing held");
    await awake.set(true);
    assert.equal(spawned.length, 0, "30 minutes before: not yet");
    clock = Date.parse("2026-12-14T10:21:00.000Z");
    awake.tick();
    assert.equal(spawned.length, 1);
    assert.equal(spawned[0].command, "/usr/bin/systemd-inhibit");
    assert.ok(spawned[0].args.includes("--what=sleep"));
    assert.equal(spawned[0].args.at(-1), String(12 * 60), "until 3 minutes after the run");
    assert.equal(awake.status().until, "2026-12-14T10:33:00.000Z");
    awake.tick();
    assert.equal(spawned.length, 1, "held once per run");
    assert.equal(JSON.parse(readFileSync(path.join(dir, "awake.json"), "utf8")).on, true);
    await awake.set(false);
    assert.equal(spawned[0].child.killed, true, "turned off, the hold goes");
    // Refused: polkit says no. The status says why and it isn't asked again for the same run.
    await awake.set(true);
    const refused = spawned.at(-1)!;
    refused.child.stderr.emit("data", "Failed to inhibit: Access denied");
    refused.child.emit("exit", 1);
    assert.equal(awake.status().error, "Failed to inhibit: Access denied");
    awake.tick();
    assert.equal(spawned.length, 2);
    awake.close();
    assert.equal(holdCommand("win32", 60, "x"), null);
    assert.equal(holdCommand("darwin", 60, "x")?.command, "/usr/bin/caffeinate");
    assert.equal(
      nextWake([{ enabled: true, schedule: { type: "webhook" }, nextRunAt: "2026-12-14T10:30:00.000Z" }], clock),
      null,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Health says when the computer usually sleeps at routine time, and nothing otherwise", async () => {
  const r = rig();
  try {
    const nights = [11, 12, 13].map((day) => ({
      kind: "asleep",
      from: `2026-12-${day}T05:05:00.000Z`,
      to: `2026-12-${day}T10:40:00.000Z`,
    }));
    writeFileSync(path.join(r.dir, "journal.json"), JSON.stringify({ version: 1, beat: null, spans: nights }));
    const awakeFile = path.join(r.dir, "awake.json");
    const make = (found: (file: string) => boolean) =>
      createRoutineGate({
        file: path.join(r.dir, "checks.json"),
        rpc: async () => ({ call: async () => ({}) }),
        owner: async () => null,
        run: async () => ({ outcome: "new" }),
        journal: createAwakeJournal({
          file: path.join(r.dir, "journal.json"),
          now: () => Date.parse("2026-12-14T12:00:00.000Z"),
        }),
        keepAwake: createKeepAwake({ file: awakeFile, platform: "linux", found }),
        now: () => Date.parse("2026-12-14T12:00:00.000Z"),
      });
    const missed = [12, 13].map((day) => ({
      id: `missed:${day}`,
      taskId: `task-${day}`,
      at: `2026-12-${day}T10:30:00.000Z`,
      status: "missed",
      trigger: "scheduled" as const,
      threadId: null,
      runId: null,
      source: "reconcile" as const,
    }));
    const gate = make(() => true);
    const [row] = gate.sleepChecks(missed, "America/Sao_Paulo");
    assert.equal(row.id, "routine-sleep");
    assert.equal(row.state, "warn");
    assert.equal(row.action?.id, "open-keep-awake");
    assert.match(row.title, /2/);
    assert.deepEqual(gate.sleepChecks(missed.slice(0, 1), "America/Sao_Paulo"), [], "one miss is no pattern");
    assert.deepEqual(
      make(() => false).sleepChecks(missed, "America/Sao_Paulo"),
      [],
      "a computer that can't be kept awake",
    );
    writeFileSync(awakeFile, JSON.stringify({ on: true }));
    assert.deepEqual(make(() => true).sleepChecks(missed, "America/Sao_Paulo"), [], "already on");
  } finally {
    r.done();
  }
});
