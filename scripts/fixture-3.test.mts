// The fixture scenarios against the real gateway, part 3 of 3 (fixture.test.mts, fixture-2).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, realpathSync } from "node:fs";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { createFixture, macSandboxProfile } from "./fixture.mts";
import { startFakeT3 } from "./fixture-t3.mts";
import { BOT_MAP_LAST_DAY, BOT_MAP_SECTIONS } from "./fixture-bot-map.mts";
import { MCP_DUMMY_SECRET, MCP_SIGN_IN_URL } from "./fixture-scenarios.mts";
import { appKeysDir } from "../server/app-keys.mts";
import { T3Client } from "../server/t3rpc.mts";
import { type Json, bounded } from "./fixture-test-support.mts";

test("chats scenario: create, tag, rename, pin, archive and delete a bot chat", { timeout: 20000 }, async () => {
  const fake = await startFakeT3("/unused", 0, { scenario: "chats" });
  const rpc = new T3Client({ baseUrl: `http://127.0.0.1:${fake.port}`, token: "fixture-only" });
  try {
    await bounded(rpc.connect());
    const archived = (await bounded(rpc.call("orchestration.getArchivedShellSnapshot", {}))) as Json;
    assert.deepEqual(
      archived.threads.map((t: Json) => [t.title, t.tags]),
      [["Black Friday TV deals", ["kinbot:chat"]]],
    );
    const dispatch = (command: Record<string, unknown>) =>
      bounded(rpc.call("orchestration.dispatchCommand", { commandId: crypto.randomUUID(), ...command }));
    await dispatch({
      type: "thread.create",
      threadId: "thread-chat-new",
      projectId: "project-alpha",
      title: "New chat",
      runtimeMode: "auto",
      modelSelection: null,
      interactionMode: "default",
      branch: null,
      worktreePath: null,
    });
    await dispatch({ type: "thread.tag.set", threadId: "thread-chat-new", tag: "kinbot:chat", tagged: true });
    await dispatch({ type: "thread.metadata.update", threadId: "thread-chat-new", title: "Backups" });
    await dispatch({ type: "thread.pin", threadId: "thread-chat-new" });
    await dispatch({ type: "thread.archive", threadId: "thread-chat-new" });
    const before = (await bounded(rpc.call("orchestration.getArchivedShellSnapshot", {}))) as Json;
    const made = before.threads.find((t: Json) => t.id === "thread-chat-new");
    assert.deepEqual(
      [made.title, made.tags, !!made.pinnedAt, !!made.archivedAt],
      ["Backups", ["kinbot:chat"], true, true],
    );
    await dispatch({ type: "thread.delete", threadId: "thread-chat-new" });
    const after = (await bounded(rpc.call("orchestration.getArchivedShellSnapshot", {}))) as Json;
    assert.equal(
      after.threads.some((t: Json) => t.id === "thread-chat-new"),
      false,
    );
  } finally {
    rpc.close();
    await fake.close();
  }
});

// The Needs you page reads these threads. An approval, a question, a failed run and a chat's approval wait.
test("needs-you scenario: four things wait on you and answering one resolves it", { timeout: 20000 }, async () => {
  const fake = await startFakeT3("/unused", 0, { scenario: "needs-you" });
  const rpc = new T3Client({ baseUrl: `http://127.0.0.1:${fake.port}`, token: "fixture-only" });
  const shell = async () => {
    let snapshot: Json;
    const stream = rpc.stream("orchestration.subscribeShell", {}, (event: Json) => {
      if (event.kind === "snapshot") snapshot = event.snapshot;
    });
    for (let i = 0; i < 40 && !snapshot; i++) await new Promise((resolve) => setTimeout(resolve, 50));
    stream.cancel();
    return snapshot.threads as Json[];
  };
  const waiting = (threads: Json[]) =>
    threads
      .filter((t) => t.pendingRuntimeRequest)
      .map((t) => [t.id, t.pendingRuntimeRequest.kind])
      .sort();
  try {
    await bounded(rpc.connect());
    const before = await shell();
    assert.deepEqual(waiting(before), [
      ["thread-alpha", "command"],
      ["thread-beta", "user_input"],
      ["thread-chat-backups", "file-change"],
    ]);
    assert.deepEqual(
      before.find((t) => t.id === "thread-chat-backups").tags,
      ["kinbot:chat"],
      "a chat's request is a chat's, in Alpha's project",
    );
    assert.equal(before.find((t) => t.id === "thread-chat-backups").projectId, "project-alpha");
    assert.equal(before.find((t) => t.id === "thread-gamma").status, "failed");
    assert.equal(before.find((t) => t.id === "thread-chat-papers").status, "running", "something is working meanwhile");
    const projection = (await bounded(
      rpc.call("orchestration.getThreadProjection", { threadId: "thread-alpha" }),
    )) as Json;
    assert.equal(projection.runtimeRequests[0].status, "pending");
    assert.match(
      projection.turnItems.find((item: Json) => item.type === "approval_request").prompt,
      /git revert a3f9c21/,
    );
    await bounded(
      rpc.call("orchestration.dispatchCommand", {
        commandId: crypto.randomUUID(),
        type: "runtime-request.respond",
        threadId: "thread-alpha",
        requestId: "request-thread-alpha",
        decision: "accept",
      }),
    );
    assert.deepEqual(waiting(await shell()), [
      ["thread-beta", "user_input"],
      ["thread-chat-backups", "file-change"],
    ]);
    const inspect = (await (await fetch(`http://127.0.0.1:${fake.port}/fixture/interactions`)).json()) as Json;
    assert.deepEqual(
      inspect.calls.map((call: Json) => call.threadId),
      ["thread-alpha"],
    );
  } finally {
    rpc.close();
    await fake.close();
  }
});

test(
  "needs-you scenario: a message to the failed chat is the retry, so the all-clear page can be reached",
  { timeout: 20000 },
  async () => {
    const fake = await startFakeT3("/unused", 0, { scenario: "needs-you" });
    const rpc = new T3Client({ baseUrl: `http://127.0.0.1:${fake.port}`, token: "fixture-only" });
    const gamma = async () => {
      let snapshot: Json;
      const stream = rpc.stream("orchestration.subscribeShell", {}, (event: Json) => {
        if (event.kind === "snapshot") snapshot = event.snapshot;
      });
      for (let i = 0; i < 40 && !snapshot; i++) await new Promise((resolve) => setTimeout(resolve, 50));
      stream.cancel();
      return (snapshot.threads as Json[]).find((t) => t.id === "thread-gamma").status;
    };
    try {
      await bounded(rpc.connect());
      assert.equal(await gamma(), "failed");
      await bounded(
        rpc.call("orchestration.dispatchCommand", {
          commandId: crypto.randomUUID(),
          type: "message.dispatch",
          threadId: "thread-gamma",
          messageId: crypto.randomUUID(),
          text: "try again please",
          createdBy: "user",
          creationSource: "web",
          attachments: [],
        }),
      );
      assert.notEqual(
        await gamma(),
        "failed",
        "the person asked it to try again: it is no longer a failure waiting on them",
      );
    } finally {
      rpc.close();
      await fake.close();
    }
  },
);

test(
  "needs-you scenario: a failed routine run is there to try again, and running the routine again finishes it",
  { timeout: 20000 },
  async () => {
    const fake = await startFakeT3("/unused", 0, { scenario: "needs-you" });
    const rpc = new T3Client({ baseUrl: `http://127.0.0.1:${fake.port}`, token: "fixture-only" });
    const status = async () => {
      let snapshot: Json;
      const stream = rpc.stream("orchestration.subscribeShell", {}, (event: Json) => {
        if (event.kind === "snapshot") snapshot = event.snapshot;
      });
      for (let i = 0; i < 40 && !snapshot; i++) await new Promise((resolve) => setTimeout(resolve, 50));
      stream.cancel();
      return (snapshot.threads as Json[]).find((t) => t.id === "thread-needs-routine").status;
    };
    try {
      await bounded(rpc.connect());
      assert.equal(await status(), "failed");
      await assert.rejects(rpc.call("scheduledTasks.runNow", { id: "nope" }), /Unknown fixture routine/);
      await bounded(rpc.call("scheduledTasks.runNow", { id: "needs-brief" }));
      assert.notEqual(await status(), "failed", "Try again ran the routine: its run is no longer a failure");
    } finally {
      rpc.close();
      await fake.close();
    }
  },
);

// The All chats page and ⌘K search these threads. Chats of three bots in every state, threads that are not chats,
// the words to look for, and the two things the page does to archived chats: reopen through the gateway, delete in T3.
test(
  "all-chats scenario: chats in every state, a search that finds them, and reopen and delete work on archived ones",
  { timeout: 60000 },
  async () => {
    const fixture = await createFixture({ scenario: "all-chats" });
    const rpc = new T3Client({ baseUrl: fixture.url + "/t3", token: "fixture-only" });
    const live = async () => {
      let snapshot: Json;
      const stream = rpc.stream("orchestration.subscribeShell", {}, (event: Json) => {
        if (event.kind === "snapshot") snapshot = event.snapshot;
      });
      for (let i = 0; i < 40 && !snapshot; i++) await new Promise((resolve) => setTimeout(resolve, 50));
      stream.cancel();
      return snapshot.threads as Json[];
    };
    const archived = async () =>
      ((await bounded(rpc.call("orchestration.getArchivedShellSnapshot", {}))) as Json).threads
        .map((t: Json) => t.id)
        .toSorted();
    const found = async (query: string) =>
      ((await bounded(rpc.call("orchestration.searchThreads", { query, limit: 50 }))) as Json).matches as Json[];
    try {
      await bounded(rpc.connect());
      const threads = await live();
      const chats = threads
        .filter((t) => t.tags?.includes("kinbot:chat"))
        .map((t) => t.id)
        .toSorted();
      assert.deepEqual(
        chats,
        [
          "thread-ac-empty",
          "thread-ac-health",
          "thread-ac-kitchen",
          "thread-ac-login",
          "thread-ac-monitor",
          "thread-ac-prod",
          "thread-ac-vps",
        ],
        "live chats; the archived ones are apart",
      );
      const by = (id: string) => threads.find((t) => t.id === id)!;
      assert.deepEqual(
        [
          by("thread-ac-vps").status,
          by("thread-ac-health").status,
          by("thread-ac-login").pendingRuntimeRequest?.kind,
          by("thread-ac-empty").latestVisibleMessage,
        ],
        ["running", "failed", "user_input", null],
        "running, failed, asking, empty",
      );
      // Shells as the real T3 sends them: no last message, `updatedAt` moved by T3's own touches; the words and their
      // time come from the gateway's previews, and an empty chat has no message time at all.
      assert.ok(
        threads.every((t) => t.latestVisibleMessage === null),
        "no shell carries its last message",
      );
      assert.deepEqual(
        [by("thread-ac-empty").latestUserMessageAt, by("thread-ac-empty").latestRunCompletedAt],
        [null, null],
        "an empty chat has no message time",
      );
      const acStamps = Object.fromEntries(
        ["thread-ac-monitor", "thread-ac-empty", "thread-alpha"].map((id) => [id, by(id).updatedAt]),
      );
      const acPreviews = (await fixture.request("/api/thread-previews", "POST", { stamps: acStamps })).body.previews;
      assert.ok(
        acPreviews["thread-ac-monitor"]?.text && acPreviews["thread-alpha"]?.text && !acPreviews["thread-ac-empty"],
        "the last words come through the gateway",
      );
      assert.ok(
        Date.parse(by("thread-alpha").updatedAt) - Date.parse(acPreviews["thread-alpha"].at) > 30 * 86_400_000,
        "updatedAt says nothing about the last message",
      );
      assert.equal(
        by("thread-ac-routine").tags.length + by("thread-ac-side").tags.length,
        0,
        "a routine and a side chat are not chats",
      );
      assert.deepEqual(await archived(), ["thread-ac-sales", "thread-ac-selfhost", "thread-ac-trip"]);

      const pool = await found("pool");
      const where = (id: string) => pool.filter((m) => m.threadId === id).length;
      assert.ok(
        where("thread-ac-prod") >= 2 && where("thread-ac-sales") === 2 && where("thread-ac-selfhost") === 1,
        "several matches in a chat, archived chats included",
      );
      assert.deepEqual(
        [where("thread-ac-routine"), where("thread-ac-side")],
        [1, 1],
        "a routine and a side chat say it too, so the page must leave them out",
      );
      assert.deepEqual(await found("kubernetes"), []);
      const files = (await bounded(
        rpc.call("projects.searchContents", { cwd: "/x", query: "pool", limit: 5 }),
      )) as Json;
      assert.deepEqual(
        files.matches.map((m: Json) => [m.path, m.lineNumber, m.lineContent.trim()]),
        [["config/database.yml", 14, "pool: 5"]],
      );

      // Reopen goes through the gateway, which sets the bot's level first; delete is T3's, for archived chats.
      assert.equal((await fixture.request("/api/bots/beta/chats/thread-ac-sales/reopen", "POST")).status, 200);
      assert.deepEqual(await archived(), ["thread-ac-selfhost", "thread-ac-trip"]);
      assert.ok(
        (await live()).some((t) => t.id === "thread-ac-sales" && !t.archivedAt),
        "the reopened chat is live again",
      );
      await bounded(
        rpc.call("orchestration.dispatchCommand", {
          commandId: crypto.randomUUID(),
          type: "thread.delete",
          threadId: "thread-ac-trip",
        }),
      );
      assert.deepEqual(await archived(), ["thread-ac-selfhost"]);
      assert.equal((await found("Floripa")).length, 0, "a deleted chat is no longer searchable");
    } finally {
      rpc.close();
      await fixture.close();
    }
  },
);

// a routine T3 sends always has its title and prompt; the Routines page reads both (`draftErrors`).
test(
  "every scenario that seeds routines gives each one a title and a prompt, as T3 does",
  { timeout: 30000 },
  async () => {
    for (const scenario of ["landing", "latest-t3", "work", "home", "routines"]) {
      const fake = await startFakeT3("/unused", 0, { scenario });
      const rpc = new T3Client({ baseUrl: `http://127.0.0.1:${fake.port}`, token: "fixture-only" });
      try {
        await bounded(rpc.connect());
        const { tasks } = await bounded(
          new Promise<Json>((resolve) => {
            const handle = rpc.stream("scheduledTasks.subscribe", {}, (value) => {
              handle.cancel();
              resolve(value);
            });
          }),
        );
        assert.ok(tasks.length > 0, `${scenario} seeds routines`);
        for (const task of tasks)
          assert.ok(
            typeof task.title === "string" && typeof task.prompt === "string" && task.prompt.trim(),
            `${scenario}: ${task.id}`,
          );
      } finally {
        rpc.close();
        await fake.close();
      }
    }
  },
);

// (#58) The same scenario's seventh routine has every run state in its history. The gateway reads T3's run records and
// timestamps: it finds the slot that passed with no run as soon as it starts (nothing asked it), the second run of one slot is
// the duplicate, and a task that says "succeeded" doesn't make a failed run a success.
test(
  "routines scenario: the gateway says ran, quiet, failed, ran twice and missed for the digest, and the missed run waits on you",
  { timeout: 60000 },
  async () => {
    const fixture = await createFixture({ scenario: "routines" });
    try {
      let health: Json = { tasks: {} };
      for (let i = 0; i < 60 && (health.tasks["routine-digest"]?.dots?.length ?? 0) < 7; i++) {
        health = (await fixture.request("/api/routine-history/health?tasks=routine-digest,routine-brief")).body;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      // Nobody opened the History tab: the gateway was watching T3 from its start.
      assert.deepEqual(
        health.tasks["routine-digest"].dots.map((dot: Json) => dot.state),
        ["quiet", "failed", "ok", "ok", "duplicated", "ok", "missed"],
      );
      assert.ok(health.tasks["routine-digest"].missed, "the missed slot is open: no run since");
      assert.ok(
        Date.now() - Date.parse(health.tasks["routine-digest"].missed) > 2 * 60_000,
        "its time passed more than the grace ago",
      );
      // A routine that ran on time has nothing missed.
      assert.equal(health.tasks["routine-brief"].missed, null);
      assert.ok(
        !health.tasks["routine-brief"].dots.some((dot: Json) => dot.state === "missed" || dot.state === "duplicated"),
      );
      const detail = (await fixture.request("/api/routine-history?task=routine-digest")).body;
      const byState = (state: string) => detail.rows.filter((row: Json) => row.state === state);
      assert.deepEqual(
        ["ok", "quiet", "failed", "missed", "duplicated"].map((state) => byState(state).length > 0),
        [true, true, true, true, true],
        "all five",
      );
      const missed = byState("missed")[0];
      assert.deepEqual(
        [missed.source, missed.threadId, missed.runId, missed.status, missed.meta.proof],
        ["reconcile", null, null, "missed", "t3"],
        "it has no conversation, and T3 said so itself",
      );
      assert.ok(!JSON.stringify(detail).includes("overnight email"), "no prompt or reply is kept");
      // The push for it went through the owner and the routine's failure alert, once, as the gateway started.
      // The history saves the run before it asks for the push, which reads the bots and their pictures first: on a busy
      // computer the page sees the run a moment sooner. One more second would show a second push.
      const pushes = () => (fixture.logs.match(/push: missed \S+ routine-digest/g) ?? []).length;
      const deadline = Date.now() + 15_000;
      while (!pushes() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
      await new Promise((resolve) => setTimeout(resolve, 1000));
      assert.equal(pushes(), 1, fixture.logs.slice(-2000));
      assert.ok(!/push: missed \S+ routine-brief/.test(fixture.logs), "a routine that ran on time is not announced");
    } finally {
      await fixture.close();
    }
  },
);

// The Routines page's frames. Seven routines in five groups and states, and the calls its editor makes: save, Run now,
// the switch, a new routine, delete, the "when it finishes" alert and the history the gateway keeps.
test(
  "routines scenario: every group and state is seeded, and the editor's calls change the routines like T3 does",
  { timeout: 60000 },
  async () => {
    const fixture = await createFixture({ scenario: "routines" });
    const rpc = new T3Client({ baseUrl: fixture.url + "/t3", token: "fixture-only" });
    const first = (tag: string, payload: unknown) =>
      new Promise<Json>((resolve) => {
        const handle = rpc.stream(tag, payload, (value) => {
          handle.cancel();
          resolve(value);
        });
      });
    const inspect = async () =>
      (await (await fetch(`http://127.0.0.1:${fixture.t3Port}/fixture/interactions`)).json()) as Json;
    const stored = async (id: string) =>
      (await first("scheduledTasks.subscribe", {})).tasks.find((task: Json) => task.id === id) as Json;
    try {
      await bounded(rpc.connect());
      const bots = (await fixture.request("/api/bots")).body.bots as Json[];
      assert.deepEqual(bots.map((bot) => bot.name).toSorted(), ["Atlas", "Dev", "Finanças", "Pesquisa", "Saúde"]);
      const { tasks } = await first("scheduledTasks.subscribe", {});
      const by = (id: string) => tasks.find((task: Json) => task.id === id);
      assert.deepEqual(
        tasks.map((task: Json) => task.title),
        [
          "Daily brief",
          "Afternoon inbox sweep",
          "Check backups",
          "Weekly health summary",
          "Pay the bills",
          "Summarize new papers",
          "Morning digest",
        ],
      );
      assert.deepEqual(
        tasks.map((task: Json) => task.schedule.type),
        ["fixed_time", "fixed_time", "fixed_time", "fixed_time", "interval", "webhook", "fixed_time"],
        "daily, weekly, an interval and an event",
      );
      assert.deepEqual(
        tasks.map((task: Json) => task.enabled),
        [true, true, true, true, true, false, true],
        "the paper summary is paused",
      );
      assert.deepEqual(
        [by("routine-brief").threadId, by("routine-backups").threadId, by("routine-backups").threadMode],
        ["thread-alpha", null, "new_thread"],
        "one runs in the chat, one starts a thread each run",
      );
      assert.ok(Date.parse(by("routine-brief").nextRunAt) > Date.now(), "the next run is ahead of now, on this clock");
      assert.deepEqual(by("routine-papers").webhook, {
        path: "hooks/r_7f3a",
        url: "https://bot.local/hooks/r_7f3a",
        hasSecret: true,
      });

      // What each state is made of: a run going, a failed run that says why, and a run that waits for an approval.
      const threads = (await first("orchestration.subscribeShell", {})).snapshot.threads as Json[];
      const thread = (id: string) => threads.find((entry) => entry.id === id)!;
      assert.equal(thread("thread-routine-sweep").status, "running");
      assert.deepEqual(
        [thread("thread-routine-backups").status, thread("thread-routine-backups").lastError],
        ["failed", "disk full"],
      );
      assert.equal(thread("thread-routine-health").pendingRuntimeRequest.kind, "command");
      const dispatched = (
        await rpc.call("orchestration.getThreadProjection", { threadId: "thread-routine-backups" })
      ).messages.find((message: Json) => message.scheduledTaskId === "routine-backups");
      assert.ok(dispatched, "the run says which routine sent it");

      // History: the gateway reads the chat's projection and keeps the runs the brief sent.
      let history: Json = { rows: [] };
      for (let i = 0; i < 40 && history.rows.filter((row: Json) => row.source === "execution").length < 4; i++) {
        history = (await fixture.request("/api/routine-history?task=routine-brief")).body;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.deepEqual(
        history.rows
          .filter((row: Json) => row.source === "execution")
          .map((row: Json) => row.status)
          .toSorted(),
        ["completed", "completed", "completed", "failed"],
      );

      // Save: what the editor sends for the daily brief, with the new name and schedule.
      const payload = {
        id: "routine-brief",
        requireExisting: true,
        commandId: "save-1",
        title: "Morning brief",
        prompt: by("routine-brief").prompt,
        enabled: true,
        schedule: { type: "fixed_time", timeOfDay: "08:00", weekdays: [1, 2, 3, 4] },
        projectId: "project-alpha",
        threadId: "thread-alpha",
        threadMode: "continue",
        workspaceStrategy: { type: "root" },
        modelSelection: by("routine-brief").modelSelection,
        runtimeMode: "approval-required",
        interactionMode: "default",
        createdBy: "user",
        creationSource: "web",
      };
      const saved = (await rpc.call("scheduledTasks.upsert", payload)).task;
      assert.deepEqual(
        [saved.title, saved.schedule.timeOfDay, saved.schedule.weekdays],
        ["Morning brief", "08:00", [1, 2, 3, 4]],
      );
      assert.equal((await stored("routine-brief")).title, "Morning brief", "the subscription shows what was saved");
      await assert.rejects(rpc.call("scheduledTasks.upsert", { ...payload, id: "nope" }), /Unknown fixture routine/);

      // Run now, and the switch.
      assert.equal((await rpc.call("scheduledTasks.runNow", { id: "routine-brief" })).task.runCount, 43);
      await assert.rejects(rpc.call("scheduledTasks.runNow", { id: "routine-papers" }), /sender calls the private URL/);
      assert.equal(
        (await rpc.call("scheduledTasks.setEnabled", { id: "routine-sweep", enabled: false })).task.nextRunAt,
        null,
        "paused: nothing is scheduled",
      );
      assert.equal((await stored("routine-sweep")).enabled, false);
      const resumed = (await rpc.call("scheduledTasks.setEnabled", { id: "routine-papers", enabled: true })).task;
      assert.deepEqual([resumed.enabled, resumed.nextRunAt], [true, null], "a webhook has no next run");

      // A new routine: no id, enabled, in the bot's chat.
      const created = (
        await rpc.call("scheduledTasks.upsert", {
          ...payload,
          id: undefined,
          requireExisting: undefined,
          commandId: "new-1",
          title: "Rotate logs",
          schedule: { type: "interval", everyMs: 3_600_000 },
        })
      ).task;
      assert.deepEqual(
        [created.id, created.title, created.runCount, created.enabled],
        ["routine-new-1", "Rotate logs", 0, true],
      );
      assert.ok(Date.parse(created.nextRunAt) > Date.now());

      // The "when it finishes" alert is the gateway's record of the routine, not T3's.
      const alert = await fixture.request("/api/routine-alerts/routine-brief", "PUT", { alerts: { finished: false } });
      assert.deepEqual(alert.body.task.alerts, { finished: false });

      // Delete.
      assert.deepEqual(await rpc.call("scheduledTasks.delete", { id: "routine-new-1" }), { id: "routine-new-1" });
      assert.equal(await stored("routine-new-1"), undefined);
      assert.deepEqual(
        (await inspect()).calls.map((call: Json) => [call.tag, call.id]),
        [
          ["scheduledTasks.upsert", "routine-brief"],
          ["scheduledTasks.runNow", "routine-brief"],
          ["scheduledTasks.setEnabled", "routine-sweep"],
          ["scheduledTasks.setEnabled", "routine-papers"],
          ["scheduledTasks.upsert", "routine-new-1"],
          ["scheduledTasks.delete", "routine-new-1"],
        ],
        "every call the editor made, in order",
      );

      // Answering the approval resolves it, like the Work scenario.
      await rpc.dispatch({
        type: "runtime-request.respond",
        threadId: "thread-routine-health",
        requestId: "request-routine-health",
        decision: "accept",
      });
      const after = (await first("orchestration.subscribeShell", {})).snapshot.threads.find(
        (entry: Json) => entry.id === "thread-routine-health",
      );
      assert.equal(after.pendingRuntimeRequest, null);
    } finally {
      rpc.close();
      await fixture.close();
    }
  },
);

// The Home page reads these. Things waiting, a chat working, routines that ran and are due, and a chat started
// from Home's composer (the gateway makes it, T3 takes the first message). Answering, archiving the failed chat and
// stopping the working one leave nothing waiting and nothing running: the all-calm frame.
test(
  "home scenario: every block has data, a chat can start from the composer, and the all-calm state is reachable",
  { timeout: 60000 },
  async () => {
    const fixture = await createFixture({ scenario: "home" });
    const rpc = new T3Client({ baseUrl: fixture.url + "/t3", token: "fixture-only" });
    const live = async () => {
      let snapshot: Json;
      const stream = rpc.stream("orchestration.subscribeShell", {}, (event: Json) => {
        if (event.kind === "snapshot") snapshot = event.snapshot;
      });
      for (let i = 0; i < 40 && !snapshot; i++) await new Promise((resolve) => setTimeout(resolve, 50));
      stream.cancel();
      return snapshot.threads as Json[];
    };
    const tasks = async () => {
      let list: Json[] | undefined;
      const stream = rpc.stream("scheduledTasks.subscribe", {}, (event: Json) => {
        list ??= event.tasks;
      });
      for (let i = 0; i < 40 && !list; i++) await new Promise((resolve) => setTimeout(resolve, 50));
      stream.cancel();
      return list as Json[];
    };
    const dispatch = (command: Record<string, unknown>) =>
      bounded(rpc.call("orchestration.dispatchCommand", { commandId: crypto.randomUUID(), ...command }));
    const waiting = (threads: Json[]) =>
      threads
        .filter((t) => t.pendingRuntimeRequest)
        .map((t) => t.id)
        .toSorted();
    try {
      await bounded(rpc.connect());
      const threads = await live();
      assert.deepEqual(waiting(threads), ["thread-alpha", "thread-beta", "thread-chat-backups"]);
      assert.deepEqual(
        threads.filter((t) => t.status === "failed" && !t.archivedAt).map((t) => [t.id, t.tags]),
        [["thread-home-health", ["kinbot:chat"]]],
        "the failed run is a chat, so it can be put away",
      );
      assert.deepEqual(
        threads.filter((t) => t.status === "running").map((t) => t.id),
        ["thread-chat-papers"],
      );
      // As the real T3, shells carry no last message; Home reads it from the gateway's previews.
      const homeChats = threads.filter(
        (t) => t.tags?.includes("kinbot:chat") || ["thread-alpha", "thread-beta"].includes(t.id),
      );
      assert.ok(
        homeChats.every((t) => t.latestVisibleMessage === null),
        "no shell carries its last message",
      );
      const homePreviews = (
        await fixture.request("/api/thread-previews", "POST", {
          stamps: Object.fromEntries(homeChats.map((t) => [t.id, t.updatedAt])),
        })
      ).body.previews;
      assert.ok(
        homeChats.every((t) => homePreviews[t.id]?.text),
        "every chat has the last words Home shows, through the gateway",
      );
      const list = await tasks();
      assert.deepEqual(
        list.map((t) => t.title),
        ["Daily brief", "Check backups", "Weekly health", "Afternoon inbox sweep", "Monitor price watch"],
      );
      assert.ok(
        Date.parse(list.find((t) => t.id === "home-sweep")!.nextRunAt) > Date.now(),
        "the next routine is still to come",
      );
      assert.equal(list.find((t) => t.id === "home-health")!.lastRunStatus, "failed");

      // The composer: the gateway creates the chat in the bot's project, then the first message goes in.
      const made = await fixture.request("/api/bots/beta/chats", "POST", { threadId: crypto.randomUUID() });
      assert.equal(made.status, 201);
      await dispatch({
        type: "message.dispatch",
        threadId: made.body.threadId,
        messageId: crypto.randomUUID(),
        text: "Check the login tests",
      });
      await dispatch({ type: "thread.metadata.update", threadId: made.body.threadId, title: "Check the login tests" });
      const started = (await live()).find((t) => t.id === made.body.threadId);
      assert.deepEqual(
        [started.projectId, started.tags, started.title, started.status],
        ["project-beta", ["kinbot:chat"], "Check the login tests", "running"],
      );
      await dispatch({ type: "thread.stop", threadId: made.body.threadId });

      // All calm: answer what waits, put the failed chat away, stop the working one.
      for (const threadId of ["thread-alpha", "thread-beta", "thread-chat-backups"])
        await dispatch({
          type: "runtime-request.respond",
          threadId,
          requestId: `request-${threadId}`,
          decision: "accept",
        });
      await dispatch({ type: "thread.archive", threadId: "thread-home-health" });
      await dispatch({ type: "thread.stop", threadId: "thread-chat-papers" });
      const calm = await live();
      assert.deepEqual(
        [
          waiting(calm),
          calm.filter((t) => t.status === "failed" && !t.archivedAt).length,
          calm.filter((t) => t.status === "running").length,
        ],
        [[], 0, 0],
      );
    } finally {
      rpc.close();
      await fixture.close();
    }
  },
);

// The first-time frame of Home: no bot has been made yet.
test("home-first-time scenario: the gateway starts with no bots", { timeout: 30000 }, async () => {
  const fixture = await createFixture({ scenario: "home-first-time" });
  try {
    assert.deepEqual((await fixture.request("/api/bots")).body.bots, []);
  } finally {
    await fixture.close();
  }
});

// The first-run guide (R6) is seeded by the gateway's first start: a fresh install begins it, an install that ran does not see it.
test(
  "fresh-install scenario: the first start begins the guide; the other scenarios, already installed, have it done",
  { timeout: 60000 },
  async () => {
    const fresh = await createFixture({ scenario: "fresh-install" });
    try {
      assert.deepEqual((await fresh.request("/api/bots")).body.bots, []);
      const { state } = (await fresh.request("/api/onboarding")).body;
      assert.deepEqual([state.status, state.at, state.outcomes], ["active", "t3", {}]);
    } finally {
      await fresh.close();
    }
    const existing = await createFixture({ scenario: "basic" });
    try {
      assert.equal((await existing.request("/api/onboarding")).body.state.status, "done");
    } finally {
      await existing.close();
    }
  },
);

// The Work board (delivery 7) reads these: what is waiting, what is moving (a subagent that reports its progress, a
// worktree that doesn't, delegates on two machines) and what finished, today, this week and this month.
test(
  "work scenario: every column of the Work board has its cards, and the linked machines are online and asleep",
  { timeout: 60000 },
  async () => {
    const fixture = await createFixture({ scenario: "work" });
    const rpc = new T3Client({ baseUrl: fixture.url + "/t3", token: "fixture-only" });
    const live = async () => {
      let snapshot: Json;
      const stream = rpc.stream("orchestration.subscribeShell", {}, (event: Json) => {
        if (event.kind === "snapshot") snapshot = event.snapshot;
      });
      for (let i = 0; i < 40 && !snapshot; i++) await new Promise((resolve) => setTimeout(resolve, 50));
      stream.cancel();
      return snapshot.threads as Json[];
    };
    const projection = async (threadId: string) =>
      (await bounded(rpc.call("orchestration.getThreadProjection", { threadId }))) as Json;
    try {
      await bounded(rpc.connect());
      const threads = await live();
      const by = (id: string) => threads.find((t) => t.id === id)!;
      const ids = (pick: (t: Json) => boolean) =>
        threads
          .filter(pick)
          .map((t) => t.id)
          .toSorted();
      assert.deepEqual(
        ids((t) => !!t.pendingRuntimeRequest),
        ["thread-alpha-child", "thread-work-side"],
        "an approval and a question wait on you",
      );
      // Its own run: Kinbot writes to Gamma a few seconds after the start, and on a slow one that answer is the newest run by now.
      const own = (await projection("thread-gamma")).runs.find((run: Json) => run.id === "run-thread-gamma");
      assert.equal(own?.status, "failed", "and Gamma's own conversation failed");
      assert.deepEqual(
        ids((t) => t.id.startsWith("thread-work-") && t.status === "running"),
        ["thread-work-measure", "thread-work-personal", "thread-work-routine", "thread-work-tests"],
      );
      const tests = by("thread-work-tests");
      assert.deepEqual(
        [tests.branch, tests.worktreePath],
        ["feat/iron-session", "/tmp/fixture-worktrees/feat-iron-session"],
      );
      assert.equal(by("thread-work-backups").lastError, "disk full", "a failed routine says why");
      assert.deepEqual(
        ids(
          (t) =>
            t.id.startsWith("thread-work-") &&
            t.status === "completed" &&
            t.lineage.relationshipToParent === "subagent",
        ),
        [
          "thread-work-changelog",
          "thread-work-ci",
          "thread-work-debian",
          "thread-work-keys",
          "thread-work-library",
          "thread-work-monitors",
          "thread-work-receipts",
          "thread-work-tls",
        ],
        "finished work, enough to page",
      );
      const age = (id: string) => Math.round((Date.now() - Date.parse(by(id).updatedAt)) / 86_400_000);
      assert.deepEqual(
        [age("thread-work-debian"), age("thread-work-keys"), age("thread-work-receipts")],
        [0, 3, 12],
        "today, this week and this month",
      );

      // The subagent's own status text and each delegate's, as T3's projections carry them.
      const alpha = (await projection("thread-alpha")).subagents as Json[];
      assert.equal(alpha.find((agent) => agent.id === "work-measure").progress, "6 of ~10 routes");
      const delegates = [
        ...(await projection("thread-beta")).subagents,
        ...(await projection("thread-gamma")).subagents,
      ].filter((agent: Json) => agent.remoteChild);
      assert.deepEqual(
        delegates.map((agent: Json) => [agent.title, agent.progress, agent.remoteChild.label]),
        [
          ["Read 12 RAG eval papers", "Reading paper 7 of 12", "mac-studio"],
          ["Index the photo archive", "Indexed 4,200 photos", "mac-mini"],
        ],
      );

      const { machines } = (await fixture.request("/api/machines?fresh=1")).body;
      assert.deepEqual(
        machines.map((m: Json) => [m.label, m.status, m.route]),
        [
          ["Disposable local fixture (fake T3)", "online", "local"],
          ["mac-studio", "online", "linked"],
          ["mac-mini", "unreachable", "linked"],
        ],
      );
      const asleep = Date.now() - Date.parse(machines[2].lastSeenAt);
      assert.ok(asleep > 10 * 60_000 && asleep < 15 * 60_000, "the asleep machine was last seen about 12 minutes ago");
    } finally {
      rpc.close();
      await fixture.close();
    }
  },
);

// Each bot's access level is the gateway's own state. The app changes it through one route, the gateway applies it
// to the fake T3's threads, and nothing the bot writes in its own bot.json counts.
test(
  "per-bot-access scenario: a level is saved by the gateway, applied to every thread, and a bot can't raise its own",
  { timeout: 60000 },
  async () => {
    const fixture = await createFixture({ scenario: "per-bot-access" });
    const rpc = new T3Client({ baseUrl: fixture.url + "/t3", token: "fixture-only" });
    const levels = async () =>
      Object.fromEntries(
        (await fixture.request("/api/bots")).body.bots.map((bot: Json) => [bot.slug, bot.accessLevel ?? null]),
      );
    const modes = async () => {
      let snapshot: Json;
      const stream = rpc.stream("orchestration.subscribeShell", {}, (event: Json) => {
        if (event.kind === "snapshot") snapshot = event.snapshot;
      });
      for (let i = 0; i < 40 && !snapshot; i++) await new Promise((resolve) => setTimeout(resolve, 50));
      stream.cancel();
      return Object.fromEntries(snapshot.threads.map((thread: Json) => [thread.id, thread.runtimeMode]));
    };
    const setLevel = (slug: string, level: unknown, confirmFullAccess = false) =>
      fixture.request(`/api/bots/${slug}/access`, "PUT", {
        level,
        ...(confirmFullAccess ? { confirmFullAccess: true } : {}),
      });
    const commandsFor = async (threadId: string) =>
      ((await (await fetch(`http://127.0.0.1:${fixture.t3Port}/fixture/commands`)).json()) as Json).commands.filter(
        (command: Json) => command.threadId === threadId,
      ) as Json[];
    const MODE = { "ask-first": "approval-required", "auto-review": "auto", "full-access": "full-access" } as Record<
      string,
      string
    >;
    const waitFor = async (check: () => Promise<boolean>, label: string) => {
      for (let i = 0; i < 80; i++) {
        if (await check()) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error(`timed out waiting for ${label}`);
    };
    try {
      await rpc.connect();
      assert.deepEqual(await levels(), { alpha: "ask-first", beta: "full-access", gamma: null });
      const seeded = await modes();
      assert.deepEqual(
        [seeded["thread-alpha"], seeded["thread-chat-backups"], seeded["thread-beta"], seeded["thread-gamma"]],
        ["approval-required", "approval-required", "full-access", "auto"],
      );
      assert.equal(
        (await readFile(path.join(fixture.root, "bots/alpha/.bot/bot.json"), "utf8")).includes("accessLevel"),
        false,
        "the level is not in the bot's own file",
      );

      // The route validates, saves and applies: the main thread and the chat move together.
      for (const bad of ["root", "", 3, undefined])
        assert.equal((await setLevel("gamma", bad)).status, 400, `${JSON.stringify(bad)} is refused`);
      assert.equal((await setLevel("ghost", "ask-first")).status, 404);
      assert.equal((await levels()).gamma, null, "a refused change saves nothing");
      assert.equal(
        (await setLevel("alpha", "full-access")).status,
        409,
        "raising to Full access needs the gateway to be told the user confirmed",
      );
      assert.equal((await levels()).alpha, "ask-first", "and nothing was saved");
      assert.equal((await modes())["thread-alpha"], "approval-required");
      assert.equal((await setLevel("alpha", "full-access", true)).status, 200);
      assert.equal((await levels()).alpha, "full-access");
      const raised = await modes();
      assert.deepEqual(
        [raised["thread-alpha"], raised["thread-chat-backups"], raised["thread-beta"]],
        ["full-access", "full-access", "full-access"],
        "every thread of the bot, and only its bot",
      );
      assert.equal((await setLevel("gamma", "ask-first")).status, 200);
      assert.equal((await modes())["thread-gamma"], "approval-required");
      assert.equal((await setLevel("gamma", null)).status, 200);
      assert.equal((await levels()).gamma, null, "null puts the bot back on the default");
      assert.equal((await modes())["thread-gamma"], "auto");

      // Two quick changes, sent together: T3 ends at the level the gateway saved last, whichever that is.
      await Promise.all([
        setLevel("alpha", "ask-first"),
        setLevel("alpha", "auto-review"),
        setLevel("alpha", "full-access", true),
        setLevel("alpha", "ask-first"),
      ]);
      let finalLevel = (await levels()).alpha as string;
      const final = await modes();
      assert.deepEqual(
        [final["thread-alpha"], final["thread-chat-backups"]],
        [MODE[finalLevel], MODE[finalLevel]],
        "the level shown is the mode T3 runs",
      );

      // A chat is created by the gateway at the mode saved now, and the first thing the fake T3 hears about it is that mode, with
      // the create itself. The user's own thread in the same project (an adopted bot's project holds those) is never touched.
      await setLevel("alpha", "ask-first");
      await rpc.dispatch({
        type: "thread.create",
        threadId: "thread-user-own",
        projectId: "project-alpha",
        title: "Mine",
        modelSelection: { instanceId: "fixture", model: "fixture-idle" },
        runtimeMode: "auto-accept-edits",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const made = await fixture.request("/api/bots/alpha/chats", "POST", {
        modelSelection: { instanceId: "fixture", model: "fixture-idle" },
      });
      assert.equal(made.status, 201);
      const newChat = made.body.threadId as string;
      assert.deepEqual(
        (await commandsFor(newChat)).map((command) => [command.type, command.runtimeMode ?? null]),
        [
          ["thread.create", "approval-required"],
          ["thread.tag.set", null],
        ],
        "born at its mode, then tagged: nothing came before the mode",
      );
      assert.equal((await modes())[newChat], "approval-required");
      assert.equal((await fixture.request("/api/bots/ghost/chats", "POST", {})).status, 404);
      assert.equal(
        (await fixture.request("/api/bots/alpha/access/apply", "POST")).status,
        404,
        "there is no apply route any more",
      );
      assert.deepEqual(
        [(await modes())["thread-alpha"], (await modes())["thread-user-own"]],
        ["approval-required", "auto-accept-edits"],
        "the user's own thread stayed",
      );
      // An archived chat waits at its old mode through a level change, and is put at the saved mode before it is unarchived.
      await rpc.dispatch({ type: "thread.archive", threadId: newChat });
      assert.equal((await setLevel("alpha", "auto-review")).status, 200);
      assert.equal((await modes())[newChat], undefined, "archived: not in the live shell, not touched");
      assert.equal(
        (await fixture.request(`/api/bots/alpha/chats/thread-user-own/reopen`, "POST")).status,
        404,
        "the user's own thread is not the bot's to reopen",
      );
      assert.equal((await fixture.request(`/api/bots/alpha/chats/${newChat}/reopen`, "POST")).status, 200);
      assert.deepEqual(
        (await commandsFor(newChat)).slice(-3).map((command) => [command.type, command.runtimeMode ?? null]),
        [
          ["thread.archive", null],
          ["thread.runtime-mode.set", "auto"],
          ["thread.unarchive", null],
        ],
        "mode first, then unarchive",
      );
      assert.equal((await modes())[newChat], "auto", "the reopened chat is at the level saved by then");
      await setLevel("alpha", "ask-first");
      assert.equal((await modes())[newChat], "approval-required");
      assert.equal((await setLevel("alpha", "auto-review")).status, 200);
      const changed = await modes();
      assert.deepEqual(
        [changed[newChat], changed["thread-user-own"]],
        ["auto", "auto-accept-edits"],
        "a level change reaches the chat, not the user's thread",
      );
      assert.equal((await setLevel("alpha", "ask-first")).status, 200);
      finalLevel = "ask-first";

      // The main conversation is reopened by the gateway too (mode first), and a drifted thread is repaired by `ensure` before the app sends.
      await rpc.dispatch({ type: "thread.archive", threadId: "thread-alpha" });
      assert.equal((await fixture.request("/api/bots/alpha/chats/thread-alpha/reopen", "POST")).status, 200);
      assert.deepEqual(
        (await commandsFor("thread-alpha")).slice(-3).map((command) => [command.type, command.runtimeMode ?? null]),
        [
          ["thread.archive", null],
          ["thread.runtime-mode.set", "approval-required"],
          ["thread.unarchive", null],
        ],
        "the main conversation: mode first, then unarchive",
      );
      await rpc.dispatch({ type: "thread.runtime-mode.set", threadId: "thread-alpha", runtimeMode: "full-access" });
      assert.equal((await fixture.request("/api/bots/alpha/chats/thread-alpha/ensure", "POST")).status, 200);
      assert.equal((await modes())["thread-alpha"], "approval-required", "a drifted thread is put back by ensure");
      assert.equal(
        (await fixture.request("/api/bots/alpha/chats/thread-user-own/ensure", "POST")).status,
        404,
        "the user's own thread is not the bot's",
      );
      assert.equal((await levels()).alpha, "ask-first");
      assert.equal(
        ((await fixture.request("/api/bots")).body.bots as Json[]).some((bot) => bot.accessPending),
        false,
        "nothing is pending",
      );

      // A Kinbot thread switched in T3 Code itself is put back by the gateway, with no send, ensure or reconnect; the user's own thread stays.
      await rpc.dispatch({
        type: "thread.runtime-mode.set",
        threadId: "thread-chat-backups",
        runtimeMode: "full-access",
      });
      await rpc.dispatch({ type: "thread.runtime-mode.set", threadId: "thread-user-own", runtimeMode: "full-access" });
      await waitFor(
        async () => (await modes())["thread-chat-backups"] === "approval-required",
        "the gateway to put the drifted chat back",
      );
      const repaired = (await commandsFor("thread-chat-backups")).length;
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.equal(
        (await commandsFor("thread-chat-backups")).length,
        repaired,
        "its own write is not a drift: nothing loops",
      );
      assert.equal(
        (await modes())["thread-user-own"],
        "full-access",
        "the user's own thread is left as the user set it",
      );

      // A bot that edits its own bot.json gets nothing from it.
      const botJson = path.join(fixture.root, "bots/gamma/.bot/bot.json");
      await writeFile(
        botJson,
        JSON.stringify({ ...JSON.parse(await readFile(botJson, "utf8")), accessLevel: "full-access" }, null, 2),
      );
      assert.equal((await levels()).gamma, null, "what the bot wrote is ignored");
      assert.equal((await fixture.request("/api/bots/gamma", "PUT", { accessLevel: "full-access" })).status, 200);
      assert.equal((await levels()).gamma, null, "a save through the API can't set it either");
      assert.equal((await modes())["thread-gamma"], "auto");

      // The global setting moves the bots that follow it, in every thread, and leaves the ones with a level alone.
      // Full access as the default reaches every bot with no level (#224): the gateway wants the same confirmation as for one
      // bot, names who it reaches, and keeps nothing of a save it refuses.
      const refused = await fixture.request("/api/settings", "PUT", { autoReview: false, timezone: "Asia/Tokyo" });
      assert.equal(refused.status, 409);
      assert.equal(refused.body.code, "confirm-full-access");
      const reached = refused.body.bots.map((bot: { slug: string }) => bot.slug);
      assert.ok(reached.includes("gamma") && !reached.includes("alpha"), JSON.stringify(reached));
      for (const confirmFullAccess of ["true", 1, false, null])
        assert.equal(
          (
            await fixture.request("/api/settings", "PUT", {
              autoReview: false,
              confirmFullAccess,
              confirmedBots: reached,
            })
          ).status,
          409,
        );
      // Confirmed, but not for every bot it reaches: Gamma wasn't in the question, or the list isn't one.
      for (const confirmedBots of [reached.filter((slug: string) => slug !== "gamma"), undefined, "gamma"]) {
        const short = await fixture.request("/api/settings", "PUT", {
          autoReview: false,
          confirmFullAccess: true,
          confirmedBots,
        });
        assert.equal(short.status, 409);
        assert.ok(short.body.bots.some((bot: { slug: string }) => bot.slug === "gamma"));
      }
      assert.equal((await fixture.request("/api/settings", "PUT", { autoReview: "false" })).status, 400);
      const untouched = (await fixture.request("/api/settings")).body;
      assert.equal(untouched.autoReview, true);
      assert.notEqual(untouched.timezone, "Asia/Tokyo");
      assert.equal((await modes())["thread-gamma"], "auto", "nothing was raised");
      assert.equal(
        (
          await fixture.request("/api/settings", "PUT", {
            autoReview: false,
            confirmFullAccess: true,
            confirmedBots: reached,
          })
        ).status,
        200,
      );
      const savedNow = (await fixture.request("/api/settings")).body;
      assert.equal(
        "confirmFullAccess" in savedNow || "confirmedBots" in savedNow,
        false,
        "the confirmation is never saved",
      );
      // Already there, or something else saved: nothing to confirm.
      assert.equal((await fixture.request("/api/settings", "PUT", { autoReview: false })).status, 200);
      assert.equal((await fixture.request("/api/settings", "PUT", { timezone: "" })).status, 200);
      await waitFor(async () => (await modes())["thread-gamma"] === "full-access", "the default to reach Gamma");
      const global = await modes();
      assert.equal(global["thread-alpha"], MODE[finalLevel], "Alpha has its own level");
      assert.equal(global["thread-beta"], "full-access");

      // Startup: a mode that drifted while the gateway was down is put back as soon as T3 answers.
      await rpc.dispatch({ type: "thread.runtime-mode.set", threadId: "thread-alpha", runtimeMode: "full-access" });
      await rpc.dispatch({
        type: "thread.runtime-mode.set",
        threadId: "thread-beta",
        runtimeMode: "approval-required",
      });
      await fixture.restart();
      await rpc.connect(); // the fake T3 drops its sockets with the gateway's restart
      await waitFor(async () => {
        const now = await modes();
        return now["thread-alpha"] === MODE[finalLevel] && now["thread-beta"] === "full-access";
      }, "the gateway to apply every bot's level at startup");
    } finally {
      rpc.close();
      await fixture.close();
    }
  },
);

// a bot owns its folder and can plant links there; the gateway's writes into it must never follow one out.
test("the gateway never writes through a link a Bot planted in its own folder", { timeout: 30000 }, async () => {
  const fixture = await createFixture();
  try {
    const slug = ((await fixture.request("/api/bots")).body.bots as Json[])[0].slug as string;
    const bot = path.join(fixture.root, "bots", slug);
    const outside = path.join(fixture.root, "outside");
    await mkdir(outside, { recursive: true });
    const untouched = "not the gateway's file\n";
    const targets = [path.join(outside, "codex.toml"), path.join(outside, "mcp.json"), path.join(outside, "bot.json")];
    for (const target of targets) await writeFile(target, untouched);
    await mkdir(path.join(bot, ".codex"), { recursive: true });
    await rm(path.join(bot, ".codex", "config.toml"), { force: true });
    await symlink(targets[0], path.join(bot, ".codex", "config.toml"));
    await symlink(targets[1], path.join(bot, ".mcp.json.tmp"));
    await symlink(targets[2], path.join(bot, ".bot", "bot.json.tmp"));
    await rm(path.join(bot, ".claude"), { recursive: true, force: true });
    await symlink(outside, path.join(bot, ".claude"));
    await fixture.request(`/api/bots/${slug}`, "PUT", { label: "Renamed" });
    await fixture.request("/api/settings", "PUT", { userName: "Someone else" });
    for (const target of targets) assert.equal(await readFile(target, "utf8"), untouched, target);
    assert.equal(existsSync(path.join(outside, "settings.json")), false, "nothing is written into the linked folder");
  } finally {
    await fixture.close();
  }
});

// a Bot can write its own folder, so a project folder that holds the Bots folder (and the gateway's
// .botapp: access levels, settings, the session secret) can't become one.
test("a Project whose folder holds the Bots folder is never offered or adopted", { timeout: 30000 }, async () => {
  const fixture = await createFixture({ scenario: "adopt" });
  try {
    const listed = await fixture.request("/api/adoptable-projects");
    assert.equal(listed.status, 200);
    // (#280) It holds the home folder too: listed with why, never to be picked.
    const home = (listed.body.projects as Json[]).find((project) => project.id === "project-home");
    assert.match(String(home?.blocked), /home folder/);
    const adopted = await fixture.request("/api/bots/adopt", "POST", {
      projectId: "project-home",
      name: "Home Keeper",
    });
    assert.equal(adopted.status, 409, JSON.stringify(adopted.body));
    assert.match(adopted.body.error, /home folder/);
    assert.equal(existsSync(path.join(fixture.root, ".bot")), false, "a refused adoption leaves nothing behind");
  } finally {
    await fixture.close();
  }
});

// (#280) A bot from before the home folder was refused.
test("a bot that already works in the home folder keeps working, and Health says so", { timeout: 60000 }, async () => {
  const fixture = await createFixture({ scenario: "adopt" });
  const home = path.join(fixture.root, "home");
  const homeRow = async () =>
    ((await fixture.request("/api/health/report?fresh=1")).body.checks as Json[]).find(({ id }) => id === "home-bots");
  try {
    assert.equal(await homeRow(), undefined);
    // T3 gave a bot's project the home folder: its conversations start there, whatever folder it is registered in.
    const { projects } = (await fixture.request("/t3/api/projects")).body as { projects: Json[] };
    const alpha = projects.find(({ workspaceRoot }) => workspaceRoot === path.join(fixture.root, "bots", "alpha"))!;
    const moveTo = (workspaceRoot: string) =>
      fetch(`http://127.0.0.1:${fixture.t3Port}/fixture/project-folder`, {
        method: "POST",
        body: JSON.stringify({ id: alpha.id, workspaceRoot }),
      });
    assert.equal((await moveTo(home)).status, 200);
    assert.ok(((await homeRow())?.guide as string[])[0]!.endsWith(`: ${home}`));
    await moveTo(alpha.workspaceRoot as string);
    await mkdir(path.join(home, ".bot", "memory"), { recursive: true });
    await writeFile(path.join(home, ".bot", "bot.json"), JSON.stringify({ name: "Vega", createdAt: "2026-12-01" }));
    await writeFile(path.join(home, ".bot", "memory", "MEMORY.md"), "# Vega memory\n");
    const registry = path.join(fixture.root, "bots", ".botapp", "adopted.json");
    const entry = { slug: "vega", path: home, projectId: "project-home", git: null, files: [], createdDirs: [] };
    await writeFile(registry, JSON.stringify({ version: 1, bots: [entry] }));
    await fixture.restart();
    const row = await homeRow();
    assert.deepEqual([row?.state, row?.needsYou, (row?.guide as string[])[0]], ["warn", true, `Vega: ${home}`]);
    const bot = ((await fixture.request("/api/bots")).body.bots as Json[]).find(({ slug }) => slug === "vega");
    assert.equal(bot?.workspaceRoot, home);
    assert.equal((await fixture.request("/api/bots/vega", "PUT", { label: "Renamed" })).status, 200);
    assert.equal(await readFile(path.join(home, ".bot", "memory", "MEMORY.md"), "utf8"), "# Vega memory\n");
    assert.deepEqual(
      JSON.parse(await readFile(registry, "utf8")).bots.map((bot: Json) => bot.path),
      [home],
    );
  } finally {
    await fixture.close();
  }
});

// The gateway checks a Bot's folder itself before writing into it, so a project whose folder is a link
// would never work as a Bot; it isn't offered, and adopting it is refused before anything is written.
test("a Project whose folder is a link is never offered or adopted", { timeout: 30000 }, async () => {
  const fixture = await createFixture({ scenario: "adopt" });
  try {
    const listed = await fixture.request("/api/adoptable-projects");
    assert.equal(listed.status, 200);
    assert.equal(
      (listed.body.projects as Json[]).some((project) => project.id === "project-link-plain"),
      false,
    );
    const adopted = await fixture.request("/api/bots/adopt", "POST", {
      projectId: "project-link-plain",
      name: "Linked Keeper",
    });
    assert.equal(adopted.status, 409, JSON.stringify(adopted.body));
    assert.match(adopted.body.error, /link/);
    assert.equal(
      existsSync(path.join(fixture.root, "projects", "plain", ".bot")),
      false,
      "a refused adoption leaves nothing behind",
    );
  } finally {
    await fixture.close();
  }
});

// The macOS sandbox's process-exec rule, read as text (the profile is only applied on a Mac): git and the helpers in
// its git-core, never the whole folder above git, which for /usr/bin/git is all of /usr.
test(
  "the macOS sandbox lets the adopt gateway run git and its git-core helpers, not everything beside git",
  { skip: process.platform === "win32" },
  () => {
    const git = realpathSync(execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim());
    const core = realpathSync(execFileSync(git, ["--exec-path"], { encoding: "utf8" }).trim());
    const exec = macSandboxProfile("/tmp/kb-fixture-root", git)
      .split("\n")
      .find((line) => line.startsWith("(allow process-exec"));
    assert.ok(exec, "a process-exec rule");
    assert.ok(exec.includes(`(literal ${JSON.stringify(git)})`), exec);
    assert.ok(exec.includes(`(subpath ${JSON.stringify(core)})`), exec);
    assert.ok(!exec.includes(`(subpath ${JSON.stringify(path.resolve(path.dirname(git), ".."))})`), exec);
    assert.ok(!macSandboxProfile("/tmp/kb-fixture-root").includes(git), "no git in a scenario that runs none");
  },
);

// a project whose folder can't be read (macOS answers EPERM for Documents and the like without Full Disk Access;
// here a folder with no permissions) is refused on its own: the list and the other projects keep working.
test(
  "a Project whose folder can't be read is refused alone, and the others are still offered",
  { timeout: 30000, skip: process.platform === "win32" || process.getuid?.() === 0 },
  async () => {
    const fixture = await createFixture({ scenario: "adopt" });
    const locked = path.join(fixture.root, "links");
    try {
      chmodSync(locked, 0);
      const listed = await fixture.request("/api/adoptable-projects");
      assert.equal(listed.status, 200, JSON.stringify(listed.body));
      assert.deepEqual(
        (listed.body.projects as Json[]).filter((project) => !project.blocked).map((project) => project.id),
        ["project-app"],
      );
      // (#84) Listed with why, so it doesn't just vanish from the list.
      const blocked = (listed.body.projects as Json[]).filter((project) => project.blocked);
      assert.ok(
        blocked.some((project) => project.id === "project-link-plain"),
        JSON.stringify(listed.body),
      );
      for (const project of blocked.filter(({ id }) => id !== "project-home"))
        assert.match(project.blocked as string, /can't read this project's folder \(E(ACCES|PERM)\)/);
      const adopted = await fixture.request("/api/bots/adopt", "POST", {
        projectId: "project-link-plain",
        name: "Locked Keeper",
      });
      assert.equal(adopted.status, 409, JSON.stringify(adopted.body));
      assert.match(adopted.body.error, /can't read this project's folder \(E(ACCES|PERM)\)/);
    } finally {
      chmodSync(locked, 0o755);
      await fixture.close();
    }
  },
);

// The adoption guard compares real paths, so a link above a project's folder can't hide that the folder
// holds the Bots folder or the data folder, or that it is a Bot's own folder.
test("a Project reached through a linked folder is judged by its real path", { timeout: 30000 }, async () => {
  const fixture = await createFixture({ scenario: "adopt" });
  try {
    const ids = ["project-via-link-home", "project-via-link-data", "project-via-link-bot"];
    const listed = await fixture.request("/api/adoptable-projects");
    assert.equal(listed.status, 200);
    assert.deepEqual(
      (listed.body.projects as Json[])
        .filter((project) => !project.blocked && ids.includes(project.id as string))
        .map((project) => project.id),
      [],
    );
    for (const projectId of ids) {
      const adopted = await fixture.request("/api/bots/adopt", "POST", { projectId, name: "Sneaky Keeper" });
      assert.equal(adopted.status, 409, `${projectId}: ${JSON.stringify(adopted.body)}`);
    }
    assert.equal(
      existsSync(path.join(fixture.root, ".bot")),
      false,
      "nothing is written in the folder that holds the Bots folder",
    );
    assert.equal(
      existsSync(path.join(fixture.root, "home", ".bot")),
      false,
      "nothing is written in the folder that holds the data folder",
    );
    const registry = await readFile(path.join(fixture.root, "bots", ".botapp", "adopted.json"), "utf8").catch(
      () => '{"bots":[]}',
    );
    assert.deepEqual(JSON.parse(registry).bots, []);
  } finally {
    await fixture.close();
  }
});

test(
  "mcp: the gateway manages T3 MCP servers, keeps secrets write-only and reads a linked machine",
  { timeout: 30000 },
  async () => {
    const fixture = await createFixture({ scenario: "mcp" });
    const inspect = async () => (await fetch(`http://127.0.0.1:${fixture.t3Port}/fixture/interactions`)).json();
    const NEW_SECRET = "fixture-mcp-new-secret";
    const responses: string[] = [];
    const call = async (route: string, method = "GET", body?: unknown) => {
      const result = await fixture.request(route, method, body);
      responses.push(JSON.stringify(result.body));
      return result;
    };
    try {
      const listed = (await call("/api/mcp")).body;
      assert.equal(listed.supported, true);
      assert.deepEqual(listed.servers.docs, {
        enabled: true,
        url: "https://docs.example.invalid/mcp",
        headers: { Authorization: { stored: true } },
      });
      assert.deepEqual(listed.servers.tracker.env, { TRACKER_TOKEN: { stored: true }, TRACKER_REGION: "eu" });
      assert.deepEqual(listed.projects["project-beta"], { docs: { enabled: false }, tracker: { enabled: false } });
      // Add an HTTP server with a new key: T3 stores it apart, the gateway only says it's stored.
      const added = await call("/api/mcp/servers/work", "PUT", {
        url: "https://work.example.invalid/mcp",
        headers: { Authorization: { secret: `Bearer ${NEW_SECRET}` } },
      });
      assert.equal(added.status, 200);
      assert.deepEqual(added.body.servers.work.headers, { Authorization: { stored: true } });
      assert.equal((await inspect()).secrets["work/Authorization"], `Bearer ${NEW_SECRET}`);
      // Edit without retyping the key keeps it; switching off saves as a setting.
      assert.equal(
        (
          await call("/api/mcp/servers/work", "PUT", {
            url: "https://work.example.invalid/v2",
            enabled: false,
            headers: { Authorization: { stored: true } },
          })
        ).status,
        200,
      );
      assert.equal((await inspect()).secrets["work/Authorization"], `Bearer ${NEW_SECRET}`);
      assert.equal((await inspect()).settings.mcpServers.work.enabled, false);
      // A stdio server with an env key, then removed.
      assert.deepEqual(
        (
          await call("/api/mcp/servers/notes", "PUT", {
            command: "sample-notes-mcp",
            args: ["--quiet"],
            env: { NOTES_KEY: { secret: NEW_SECRET } },
          })
        ).body.servers.notes,
        { enabled: true, command: "sample-notes-mcp", args: ["--quiet"], env: { NOTES_KEY: { stored: true } } },
      );
      assert.equal("notes" in (await call("/api/mcp/servers/notes", "DELETE")).body.servers, false);
      // Refusals: a bad name, "keep" for a key that was never stored.
      assert.equal((await call("/api/mcp/servers/Bad%20Name", "PUT", { command: "x" })).status, 404);
      const missing = await call("/api/mcp/servers/docs", "PUT", {
        url: "https://docs.example.invalid/mcp",
        headers: { Other: { stored: true } },
      });
      assert.equal(missing.status, 400);
      assert.match(missing.body.error, /No secret is stored for Other/);
      // Per Bot: switch a global server off for Alpha, give Alpha its own, then inherit again.
      assert.deepEqual(
        (await call("/api/mcp/projects/project-alpha/servers/calendar", "PUT", { enabled: false })).body.servers,
        { calendar: { enabled: false } },
      );
      assert.equal(
        (
          await call("/api/mcp/projects/project-alpha/servers/own", "PUT", {
            command: "own-mcp",
            env: { OWN_TOKEN: { secret: NEW_SECRET } },
          })
        ).status,
        200,
      );
      assert.equal((await inspect()).secrets["project-alpha:own/OWN_TOKEN"], NEW_SECRET);
      const effective = (await call("/api/mcp/projects/project-alpha/effective")).body.servers;
      assert.deepEqual(
        effective.find((server: Json) => server.name === "calendar"),
        {
          name: "calendar",
          summary: "https://calendar.example.invalid/mcp",
          definedBy: "settings",
          settingsEnabled: false,
          enabled: false,
        },
      );
      assert.equal(effective.find((server: Json) => server.name === "own").definedBy, "project");
      assert.deepEqual(
        Object.keys((await call("/api/mcp/projects/project-alpha/servers/calendar", "DELETE")).body.servers),
        ["own"],
      );
      // A linked machine's servers, read-only, secrets as stored; an unknown one fails.
      const linked = (await call("/api/mcp/machines/fixture-laptop")).body;
      assert.equal(linked.supported, true);
      assert.deepEqual(linked.servers["work-docs"].headers, { Authorization: { stored: true }, "X-Team": "sample" });
      assert.equal((await call("/api/mcp/machines/elsewhere")).status, 502);
      // Sign-in through T3's flow: the URL comes back, the callback goes to T3 and nowhere else.
      assert.deepEqual(
        (
          await call("/api/mcp/sign-in/start", "POST", {
            threadId: "thread-alpha",
            providerThreadId: "provider-alpha",
            server: "calendar",
          })
        ).body,
        { authorizationUrl: MCP_SIGN_IN_URL, signedInAt: null },
      );
      const done = await call("/api/mcp/sign-in/complete", "POST", {
        threadId: "thread-alpha",
        providerThreadId: "provider-alpha",
        server: "calendar",
        callbackUrl: "http://localhost:4567/callback?code=fixture-code&state=s",
      });
      assert.equal(done.status, 200);
      assert.equal(done.body.signedInAt, "2026-01-01T12:05:00.000Z");
      const bad = await call("/api/mcp/sign-in/complete", "POST", {
        threadId: "thread-alpha",
        providerThreadId: "provider-alpha",
        server: "calendar",
        callbackUrl: "http://localhost:4567/callback?error=denied",
      });
      assert.equal(bad.status, 502);
      assert.match(bad.body.error, /Couldn't finish the sign-in to calendar/);
      assert.deepEqual(
        (await inspect()).signIns.map((entry: Json) => entry.step),
        ["start", "complete"],
      );
      const target = { threadId: "thread-alpha", providerThreadId: "provider-alpha", server: "calendar" };
      assert.deepEqual((await call("/api/mcp/sign-in/check", "POST", target)).body, {
        signedIn: false,
        signedInAt: null,
      });
      await new Promise((resolve) => setTimeout(resolve, 2200));
      assert.equal(
        (await call("/api/mcp/sign-in/check", "POST", target)).body.signedIn,
        true,
        "a sign-in the agent finished by itself is noticed",
      );
      // No answer and no gateway log line ever carried a secret or the sign-in code.
      for (const secret of [NEW_SECRET, MCP_DUMMY_SECRET, "fixture-code"]) {
        assert.equal(
          responses.some((body) => body.includes(secret)),
          false,
          `a response leaked ${secret}`,
        );
        assert.equal(fixture.logs.includes(secret), false, `the gateway logged ${secret}`);
      }
    } finally {
      await fixture.close();
    }
  },
);

test("mcp: an older T3 without MCP settings shows nothing to manage", { timeout: 30000 }, async () => {
  const fixture = await createFixture();
  try {
    assert.deepEqual((await fixture.request("/api/mcp")).body, { supported: false, servers: {}, projects: {} });
    assert.equal(
      (await fixture.request("/api/mcp/servers/docs", "PUT", { url: "https://docs.example.invalid" })).status,
      409,
    );
    assert.deepEqual((await fixture.request("/api/mcp/projects/project-alpha/effective")).body, { servers: null });
  } finally {
    await fixture.close();
  }
});

test(
  "bot-map scenario: a lead, two sections, a bot with no section, and the timed Bot-to-Bot messages the map counts",
  { timeout: 60000 },
  async () => {
    const fixture = await createFixture({ scenario: "bot-map" });
    const talk = async () =>
      (await fixture.request("/api/bot-talk")).body as {
        messages: { from: string; to: string; at: string; threadId: string }[];
        unread: string[];
      };
    try {
      const bots = (await fixture.request("/api/bots")).body.bots as Json[];
      assert.deepEqual(bots.map((bot) => [bot.slug, bot.section ?? null, bot.primary]).toSorted(), [
        ["atlas", null, true],
        ["casa", "Home & life", false],
        ["dev", "Work", false],
        ["financas", "Home & life", false],
        ["pesquisa", "Work", false],
        ["saude", "Home & life", false],
        ["test", null, false],
      ]);
      assert.deepEqual((await fixture.request("/api/settings")).body.sections, BOT_MAP_SECTIONS);
      // The gateway reads each bot's conversation in the background: the first answer may still be counting.
      let answer = await talk();
      for (let i = 0; i < 100 && (answer.unread.length || !answer.messages.length); i++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        answer = await talk();
      }
      assert.deepEqual(answer.unread, [], "every bot has been read");
      const pairs = (since: number) => {
        const counts: Record<string, number> = {};
        for (const message of answer.messages) {
          if (Date.parse(message.at) < Date.now() - since) continue;
          const key = [message.from, message.to].toSorted().join("|");
          counts[key] = (counts[key] ?? 0) + 1;
        }
        return counts;
      };
      const day = 24 * 3600_000;
      assert.deepEqual(pairs(day), BOT_MAP_LAST_DAY, "the design's last 24 h");
      assert.deepEqual(
        Object.keys(pairs(7 * day)).toSorted(),
        [...Object.keys(BOT_MAP_LAST_DAY), "atlas|saude"].toSorted(),
        "7 days brings in Saúde",
      );
      assert.deepEqual(
        Object.keys(pairs(30 * day)).toSorted(),
        [...Object.keys(BOT_MAP_LAST_DAY), "atlas|saude", "financas|saude"].toSorted(),
        "30 days brings in the older one",
      );
      assert.ok(
        !answer.messages.some((message) => message.from === "test" || message.to === "test"),
        "Test bot talked to nobody",
      );
      assert.ok(
        answer.messages.every((message) => message.threadId.startsWith("thread-bm-")),
        "each message names the thread that sent it",
      );
    } finally {
      await fixture.close();
    }
  },
);

test(
  "the bots whose app approval came over as automatic are named once, until the owner chooses or keeps them (#197)",
  { timeout: 60000 },
  async () => {
    const fixture = await createFixture();
    try {
      const keys = appKeysDir(path.join(fixture.root, "home"), path.join(fixture.root, "home", ".kinbot"));
      const named = async () => (await fixture.request("/api/approval-notice")).body.bots;
      assert.deepEqual(await named(), []);
      // As an install from before: the old field in each bot's file, and nothing moved yet.
      for (const slug of ["alpha", "beta"]) {
        const file = path.join(fixture.root, "bots", slug, ".bot", "bot.json");
        await writeFile(
          file,
          JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")), executorApproval: "automatic" }),
        );
      }
      await rm(path.join(keys, "bot-settings.json"));
      await rm(path.join(fixture.root, "bots/.botapp/.bot-settings-moved"));
      await fixture.restart();
      assert.deepEqual((await named()).toSorted(), ["alpha", "beta"]);
      assert.equal((await fixture.request("/api/bots/alpha")).body.executorApproval, "automatic");
      // Something else saved isn't a choice; "ask" is, and leaves the list.
      assert.equal((await fixture.request("/api/bots/alpha", "PUT", { label: "Mail" })).status, 200);
      assert.deepEqual((await named()).toSorted(), ["alpha", "beta"]);
      assert.equal((await fixture.request("/api/bots/alpha", "PUT", { executorApproval: "ask" })).status, 200);
      assert.deepEqual(await named(), ["beta"]);
      const elsewhere = await fetch(`${fixture.url}/api/approval-notice/keep`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://elsewhere.example" },
        body: "{}",
      });
      assert.equal(elsewhere.status, 403);
      assert.equal((await fixture.request("/api/approval-notice/keep", "POST", {})).status, 200);
      await fixture.restart();
      assert.deepEqual(await named(), [], "and never again");
      assert.equal((await fixture.request("/api/bots/beta")).body.executorApproval, "automatic", "kept as it was");
    } finally {
      await fixture.close();
    }
  },
);
