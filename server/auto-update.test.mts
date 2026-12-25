import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  MAX_WAIT_MS,
  PENDING_MS,
  botThreads,
  busyBotThreads,
  createAutoUpdateStore,
  createAutoUpdater,
} from "./auto-update.mts";

const file = () => path.join(mkdtempSync(path.join(tmpdir(), "tb-auto-")), "auto-update.json");
const bots = [{ slug: "alpha", projectId: "project-alpha", mainThreadId: "thread-alpha" }];
const thread = (extra = {}) => ({
  id: "thread-alpha",
  projectId: "project-alpha",
  status: "idle",
  activityRunStatus: null,
  pendingRuntimeRequest: null,
  archivedAt: null,
  lineage: { rootThreadId: "thread-alpha" },
  ...extra,
});
let n = 0;
const found = (version = "0.2.0") => ({
  updateAvailable: true,
  error: null,
  checkedAt: new Date(++n * 1000).toISOString(),
  latest: { version, url: `https://example.test/v${version}` },
});

test("the automatic update is off until it's switched on, and the setting is saved on the server", async () => {
  const f = file();
  const installs: string[] = [];
  const updater = createAutoUpdater({
    store: createAutoUpdateStore(f),
    version: "0.1.0",
    isBusy: async () => [],
    install: async (v) => {
      installs.push(v);
    },
  });
  assert.equal((await updater.status()).auto, false);
  await updater.consider(found());
  assert.deepEqual<string[]>(installs, [], "off by default: a newer release isn't installed");
  await updater.setAuto(true);
  assert.equal(JSON.parse(readFileSync(f, "utf8")).auto, true);
  const reopened = createAutoUpdater({
    store: createAutoUpdateStore(f),
    version: "0.1.0",
    isBusy: async () => [],
    install: async (v) => {
      installs.push(v);
    },
  });
  assert.equal((await reopened.status()).auto, true, "the saved setting outlives the process");
  await reopened.consider(found());
  assert.deepEqual(installs, ["0.2.0"]);
});

test("a new install updates itself; one that already chose, or already ran, keeps what it has", async () => {
  const installs: string[] = [];
  const updaterFor = (f: string) =>
    createAutoUpdater({
      store: createAutoUpdateStore(f),
      version: "0.1.0",
      isBusy: async () => [],
      install: async (v) => {
        installs.push(v);
      },
    });
  const fresh = file();
  await createAutoUpdateStore(fresh).seedNewInstall();
  assert.equal(JSON.parse(readFileSync(fresh, "utf8")).auto, true, "the default is saved, so a restart keeps it");
  const first = updaterFor(fresh);
  assert.equal((await first.status()).auto, true);
  await first.consider(found());
  assert.deepEqual(installs, ["0.2.0"], "a new install takes the next release");
  await first.setAuto(false);
  await createAutoUpdateStore(fresh).seedNewInstall();
  assert.equal((await updaterFor(fresh).status()).auto, false, "seeding again never undoes a choice");
  const chosen = file();
  await createAutoUpdateStore(chosen).update(() => ({ auto: false }));
  await createAutoUpdateStore(chosen).seedNewInstall();
  assert.equal((await updaterFor(chosen).status()).auto, false, "an install that turned it off stays off");
  // An install from before has no file and its data folder exists: the gateway only seeds on its first start ever,
  // so the setting stays off (the file is never written here).
  const old = file();
  assert.equal((await updaterFor(old).status()).auto, false);
});

test("an automatic update still waits while a Bot is busy, on a new install too", async () => {
  const f = file();
  const installs: string[] = [];
  let busy: unknown[] = [{ id: "thread-alpha" }];
  const updater = createAutoUpdater({
    store: createAutoUpdateStore(f),
    version: "0.1.0",
    isBusy: async () => busy,
    install: async (v) => {
      installs.push(v);
    },
  });
  await createAutoUpdateStore(f).seedNewInstall();
  await updater.consider(found());
  assert.deepEqual(installs, [], "a Bot is working: nothing is installed");
  assert.equal((await updater.status()).waiting?.version, "0.2.0");
  busy = [];
  await updater.consider(found());
  assert.deepEqual(installs, ["0.2.0"], "once everything is quiet, it installs");
});

test("a Bot thread that is running or waiting on a request counts as busy; other projects' threads don't", () => {
  assert.equal(busyBotThreads([thread()], bots).length, 0);
  assert.equal(busyBotThreads([thread({ status: "running" })], bots).length, 1);
  assert.equal(busyBotThreads([thread({ activityRunStatus: "starting" })], bots).length, 1);
  assert.equal(
    busyBotThreads([thread({ pendingRuntimeRequest: { id: "r", kind: "approval", blocking: true } })], bots).length,
    1,
  );
  assert.equal(
    busyBotThreads(
      [
        thread({
          id: "side",
          projectId: "elsewhere",
          status: "running",
          lineage: { rootThreadId: "thread-alpha", parentThreadId: "thread-alpha" },
        }),
      ],
      bots,
    ).length,
    1,
    "a Bot's side chat in another project",
  );
  assert.equal(
    busyBotThreads(
      [thread({ id: "other", projectId: "project-other", status: "running", lineage: { rootThreadId: "other" } })],
      bots,
    ).length,
    0,
  );
  assert.equal(busyBotThreads([thread({ status: "running", archivedAt: "2026-01-01T00:00:00Z" })], bots).length, 0);
});

test("usage follows adopted Bot threads and explicitly owned routine threads inside shared projects", () => {
  const bots = [
    { slug: "repo-bot", projectId: "user-repo", mainThreadId: "main", adopted: true, ownedThreadIds: ["routine"] },
  ];
  const threads = [
    { id: "personal", projectId: "user-repo", status: "running" },
    { id: "main", projectId: "user-repo", status: "idle" },
    { id: "child", projectId: "user-repo", status: "idle", lineage: { rootThreadId: "main" } },
    { id: "routine", projectId: "user-repo", status: "running" },
    { id: "routine-child", projectId: "user-repo", status: "idle", lineage: { parentThreadId: "routine" } },
  ];
  assert.deepEqual(
    botThreads(threads, bots).map((item) => item.id),
    ["main", "child", "routine", "routine-child"],
  );
  assert.deepEqual(
    busyBotThreads(threads, bots).map((item) => item.id),
    ["personal", "routine"],
  );
});

test("while a Bot is busy the update waits for the next check, and stops waiting after the cap", async () => {
  let t = 0,
    busy = [thread({ status: "running" })];
  const installs: string[] = [];
  const updater = createAutoUpdater({
    store: createAutoUpdateStore(file()),
    version: "0.1.0",
    now: () => t,
    isBusy: async () => busy,
    install: async (v) => {
      installs.push(v);
    },
  });
  await updater.setAuto(true);
  const first = found();
  await updater.consider(first);
  assert.deepEqual(installs, [], "never restarts mid-turn");
  assert.deepEqual((await updater.status()).waiting, { version: "0.2.0", since: 0 });
  busy = [];
  await updater.consider(first);
  assert.deepEqual(installs, [], "the same answer isn't looked at twice: it waits for the next check");
  busy = [thread({ pendingRuntimeRequest: { id: "q", kind: "user_input", blocking: true } })];
  t = MAX_WAIT_MS - 1;
  await updater.consider(found());
  assert.deepEqual(installs, []);
  t = MAX_WAIT_MS;
  await updater.consider(found());
  const status = await updater.status();
  assert.deepEqual([status.waiting, status.notice?.kind, status.notice?.version], [null, "waited", "0.2.0"]);
  busy = [];
  await updater.consider(found());
  assert.deepEqual(installs, [], "it doesn't come back to a release it gave up on");
  await updater.setAuto(true);
  await updater.consider(found("0.2.0"));
  assert.deepEqual(installs, ["0.2.0"], "switching it on again gives that release another chance");
});

test("T3 not answering counts as busy, never as idle", async () => {
  const installs: string[] = [];
  const updater = createAutoUpdater({
    store: createAutoUpdateStore(file()),
    version: "0.1.0",
    isBusy: async () => {
      throw new Error("T3 timed out");
    },
    install: async (v) => {
      installs.push(v);
    },
  });
  await updater.setAuto(true);
  await updater.consider(found());
  assert.deepEqual(installs, []);
});

test("after the restart the new version says it updated once; a rollback says so and isn't retried", async () => {
  const f = file();
  const store = createAutoUpdateStore(f);
  const before = createAutoUpdater({ store, version: "0.1.0", isBusy: async () => [], install: async () => {} });
  await before.setAuto(true);
  await before.consider(found("0.2.0"));
  const after = createAutoUpdater({
    store: createAutoUpdateStore(f),
    version: "0.2.0",
    isBusy: async () => [],
    install: async () => {},
  });
  await after.settle();
  const { notice } = await after.status();
  assert.deepEqual(
    [notice!.kind, notice!.version, notice!.from, notice!.url],
    ["updated", "0.2.0", "0.1.0", "https://example.test/v0.2.0"],
  );
  await after.dismiss(notice!.at);
  assert.equal((await after.status()).notice, null, "shown once");

  const installs: string[] = [];
  const old = createAutoUpdater({
    store: createAutoUpdateStore(f),
    version: "0.2.0",
    isBusy: async () => [],
    install: async (v) => {
      installs.push(v);
    },
  });
  await old.consider(found("0.3.0"));
  const back = createAutoUpdater({
    store: createAutoUpdateStore(f),
    version: "0.2.0",
    installed: (v) => v === "0.3.0",
    isBusy: async () => [],
    install: async (v) => {
      installs.push(v);
    },
  });
  await back.settle();
  assert.deepEqual([(await back.status()).notice!.kind, (await back.status()).notice!.from], ["rolledBack", "0.2.0"]);
  await back.consider(found("0.3.0"));
  assert.deepEqual(installs, ["0.3.0"], "a release that rolled back isn't installed again automatically");
});

test("an updater that fails before switching is reported and not retried", async () => {
  const installs: string[] = [];
  const updater = createAutoUpdater({
    store: createAutoUpdateStore(file()),
    version: "0.1.0",
    isBusy: async () => [],
    install: async (v) => {
      installs.push(v);
    },
  });
  await updater.setAuto(true);
  await updater.consider(found());
  await updater.failed("0.2.0", new Error("Checksum mismatch"));
  assert.equal((await updater.status()).notice!.kind, "failed");
  await updater.consider(found());
  assert.deepEqual(installs, ["0.2.0"]);
});

test("an update that never restarts the gateway (Linux can't see the updater exit) is given up after a while", async () => {
  let t = 0;
  const installs: string[] = [];
  const updater = createAutoUpdater({
    store: createAutoUpdateStore(file()),
    version: "0.1.0",
    now: () => t,
    isBusy: async () => [],
    install: async (v) => {
      installs.push(v);
    },
  });
  await updater.setAuto(true);
  await updater.consider(found("0.2.0"));
  t = PENDING_MS - 1;
  await updater.consider(found("0.2.1"));
  assert.deepEqual(installs, ["0.2.0"], "no second update while one is running");
  t = PENDING_MS;
  await updater.consider(found("0.2.1"));
  const { notice } = await updater.status();
  assert.deepEqual([notice!.kind, notice!.version], ["failed", "0.2.0"]);
  assert.deepEqual(installs, ["0.2.0", "0.2.1"], "the stuck one is skipped and the newer release goes ahead");
});

// The guarded updater's verdict (update-run.json) says why an update didn't stay, and a release held back for T3 Code waits for T3 Code.
const at = new Date(0).toISOString();
const run = (extra: Record<string, unknown>) =>
  ({ from: "0.1.0", to: "0.2.0", startedAt: at, at, pid: 1, ...extra }) as never;

test("a rollback carries the reason the guarded updater gave, and the release isn't retried", async () => {
  let verdict: unknown = null;
  const installs: string[] = [];
  const updater = createAutoUpdater({
    store: createAutoUpdateStore(file()),
    version: "0.1.0",
    isBusy: async () => [],
    install: async (v) => {
      installs.push(v);
    },
    outcome: () => verdict as never,
  });
  await updater.setAuto(true);
  await updater.consider(found());
  verdict = run({
    phase: "rolledBack",
    reason: "v0.2.0 didn't answer within 90 seconds",
    restored: true,
    answering: true,
  });
  await updater.settle();
  const { notice } = await updater.status();
  assert.deepEqual(
    { kind: notice?.kind, reason: notice?.reason, from: notice?.from },
    { kind: "rolledBack", reason: "v0.2.0 didn't answer within 90 seconds", from: "0.1.0" },
  );
  await updater.consider(found());
  assert.deepEqual(installs, ["0.2.0"]);
});

test("an update that is still running isn't settled early", async () => {
  const updater = createAutoUpdater({
    store: createAutoUpdateStore(file()),
    version: "0.1.0",
    isBusy: async () => [],
    install: async () => {},
    outcome: () => run({ phase: "verifying", backup: null, previousDir: null, deadline: at }),
  });
  await updater.setAuto(true);
  await updater.consider(found());
  await updater.settle();
  assert.equal((await updater.status()).notice, null);
});

test("an update held back for Kinbot's engine says so once, and waits until T3 Code changes", async () => {
  const f = file();
  const installs: string[] = [];
  let t3 = "0.1.14";
  const verdict = run({
    phase: "deferred",
    code: "t3-incompatible",
    reason: "v0.2.0 needs T3 Code 0.2.0 or newer, and this is 0.1.14. Update T3 Code first.",
    t3: "0.1.14",
  });
  const make = () =>
    createAutoUpdater({
      store: createAutoUpdateStore(f),
      version: "0.1.0",
      isBusy: async () => [],
      install: async (v) => {
        installs.push(v);
      },
      outcome: () => verdict,
      t3Version: async () => t3,
    });
  const updater = make();
  await updater.setAuto(true);
  await updater.consider(found());
  await updater.settle();
  const first = (await updater.status()).notice;
  assert.ok(first?.kind === "deferred" && /Update T3 Code first/.test(first.reason ?? ""));
  assert.deepEqual(JSON.parse(readFileSync(f, "utf8")).skip ?? [], [], "held back, not given up on");
  await updater.consider(found());
  assert.deepEqual(installs, ["0.2.0"], "not asked again while T3 Code is the same");
  t3 = "0.2.1";
  await updater.consider(found());
  assert.deepEqual(installs, ["0.2.0", "0.2.0"], "asked again once T3 Code changed");
});

test("T3 Code being down holds an update back and tries again next check, without repeating the notice", async () => {
  const f = file();
  const verdict = run({
    phase: "deferred",
    code: "t3-down",
    reason: "Kinbot's engine isn't answering, so 0.2.0 waits until it does.",
    t3: null,
  });
  const updater = createAutoUpdater({
    store: createAutoUpdateStore(f),
    version: "0.1.0",
    isBusy: async () => [],
    install: async () => {},
    outcome: () => verdict,
  });
  await updater.setAuto(true);
  await updater.consider(found());
  await updater.settle();
  const notice = (await updater.status()).notice;
  assert.equal(notice?.kind, "deferred");
  await updater.dismiss(notice?.at);
  await updater.consider(found());
  await updater.settle();
  assert.equal((await updater.status()).notice, null, "the same reason isn't announced again");
});

test("a release that failed before the switch is reported with its reason and not retried", async () => {
  const f = file();
  const installs: string[] = [];
  const verdict = run({
    phase: "deferred",
    code: "backup-failed",
    reason: "the database couldn't be backed up (disk full)",
    t3: null,
  });
  const updater = createAutoUpdater({
    store: createAutoUpdateStore(f),
    version: "0.1.0",
    isBusy: async () => [],
    install: async (v) => {
      installs.push(v);
    },
    outcome: () => verdict,
  });
  await updater.setAuto(true);
  await updater.consider(found());
  await updater.settle();
  const { notice } = await updater.status();
  assert.ok(notice?.kind === "failed" && /disk full/.test(notice.reason ?? ""));
  await updater.consider(found());
  assert.deepEqual(installs, ["0.2.0"]);
});

// An update that the guard rolled back must never be installed again by itself, whatever the gateways that lived through it recorded.
const verifying = { phase: "verifying", backup: null, previousDir: null, t3: null, deadline: at };
const rolledBack = (extra: Record<string, unknown> = {}) => ({
  phase: "rolledBack",
  t3: null,
  reason: "v0.2.0 started, but it can't reach T3 Code (timed out)",
  restored: true,
  answering: true,
  ...extra,
});

/** The gateway process of a version, as it is started again after each switch: the same files, a fresh process. */
const gateway = (f: string, version: string, state: { verdict: unknown; installs: string[]; t3?: string | null }) =>
  createAutoUpdater({
    store: createAutoUpdateStore(f),
    version,
    isBusy: async () => [],
    install: async (v) => {
      state.installs.push(v);
    },
    outcome: () => state.verdict as never,
    t3Version: async () => state.t3 ?? null,
  });

test("a release that was rolled back is not installed again, even when the new version's gateway settled while it was verifying", async () => {
  // The reviewer's reproduction: 0.1.0 starts the update; 0.2.0 boots during `verifying` and settles; the guard rolls back; 0.1.0 starts again.
  const f = file();
  const state = { verdict: null as unknown, installs: [] as string[] };
  const old1 = gateway(f, "0.1.0", state);
  await old1.setAuto(true);
  await old1.consider(found());
  state.verdict = run(verifying);
  await gateway(f, "0.2.0", state).settle();
  assert.equal((await old1.status()).notice, null, 'no "Updated to 0.2.0" while the guard is still checking it');
  state.verdict = run(rolledBack());
  const old2 = gateway(f, "0.1.0", state);
  await old2.settle();
  assert.equal((await old2.status()).notice?.kind, "rolledBack");
  await old2.consider(found());
  assert.deepEqual(state.installs, ["0.2.0"], "the rolled-back release isn't started again");
});

test("the new version says it updated only when the guard says so", async () => {
  const f = file();
  const state = { verdict: run(verifying) as unknown, installs: [] as string[] };
  const first = gateway(f, "0.1.0", state);
  await first.setAuto(true);
  await first.consider(found());
  const neu = gateway(f, "0.2.0", state);
  await neu.settle();
  assert.equal((await neu.status()).notice, null, "still verifying");
  state.verdict = run(rolledBack());
  await neu.settle();
  assert.equal(
    (await neu.status()).notice,
    null,
    "rolled back: the gateway that is about to be replaced doesn't announce it",
  );
  state.verdict = run({ phase: "done" });
  await neu.settle();
  assert.deepEqual([(await neu.status()).notice?.kind, (await neu.status()).notice?.version], ["updated", "0.2.0"]);
});

test("a release that rolled back is skipped on the run's word alone, with nothing else saved about it", async () => {
  const state = { verdict: run(rolledBack()) as unknown, installs: [] as string[] };
  const updater = gateway(file(), "0.1.0", state); // no pending, no skip: the gateway never settled
  await updater.setAuto(true);
  await updater.consider(found());
  assert.deepEqual(state.installs, []);
  await updater.consider(found("0.3.0"));
  assert.deepEqual(state.installs, ["0.3.0"], "a newer release is another matter");
});

test("a rolled-back release is tried again once T3 Code has changed, and not before", async () => {
  const f = file();
  const state = { verdict: null as unknown, installs: [] as string[], t3: "0.1.14" as string | null };
  const updater = gateway(f, "0.1.0", state);
  await updater.setAuto(true);
  await updater.consider(found());
  state.verdict = run(rolledBack({ t3: "0.1.14" }));
  await updater.settle();
  await updater.consider(found());
  assert.deepEqual(state.installs, ["0.2.0"], "same T3 Code: it would fail the same way");
  state.t3 = "0.2.0";
  await updater.consider(found());
  assert.deepEqual(state.installs, ["0.2.0", "0.2.0"], "a different T3 Code is a different chance");
});

test("a deferral is not turned into a permanent skip when the updater's exit is reported first", async () => {
  // macOS and Windows: the gateway hears the updater exit (non-zero) before it settles.
  const f = file();
  const state = { verdict: null as unknown, installs: [] as string[], t3: "0.1.14" as string | null };
  const updater = gateway(f, "0.1.0", state);
  await updater.setAuto(true);
  await updater.consider(found());
  state.verdict = run({
    phase: "deferred",
    code: "t3-incompatible",
    reason: "v0.2.0 needs T3 Code 0.2.0 or newer.",
    t3: "0.1.14",
  });
  await updater.failed("0.2.0", new Error("the updater exited (1) without switching"));
  assert.deepEqual(JSON.parse(readFileSync(f, "utf8")).skip ?? [], [], "held back, not given up on");
  assert.equal((await updater.status()).notice?.kind, "deferred");
  state.t3 = "0.2.1";
  await updater.consider(found());
  assert.deepEqual(state.installs, ["0.2.0", "0.2.0"], "asked again when T3 Code changed");
});

test("an updater that exits while its run is still going is not called failed", async () => {
  const f = file();
  const state = { verdict: null as unknown, installs: [] as string[] };
  const updater = gateway(f, "0.1.0", state);
  await updater.setAuto(true);
  await updater.consider(found());
  state.verdict = run(verifying);
  await updater.failed("0.2.0", new Error("the updater exited (0) without switching"));
  const saved = JSON.parse(readFileSync(f, "utf8"));
  assert.deepEqual([saved.skip ?? [], saved.notice ?? null], [[], null]);
  assert.equal(saved.pending?.to, "0.2.0", "still pending: the run will say how it ended");
});

test("an updater that gave no verdict of its own is still failed, as before", async () => {
  const state = { verdict: null as unknown, installs: [] as string[] };
  const updater = gateway(file(), "0.1.0", state);
  await updater.setAuto(true);
  await updater.consider(found());
  await updater.failed("0.2.0", new Error("Checksum mismatch"));
  assert.equal((await updater.status()).notice?.kind, "failed");
});

test("a release isn't skipped for good because another update's run was going when the updater exited", async () => {
  const f = file();
  const state = { verdict: null as unknown, installs: [] as string[] };
  const updater = gateway(f, "0.1.0", state);
  await updater.setAuto(true);
  await updater.consider(found());
  state.verdict = run({ ...verifying, to: "0.3.0" }); // another update's run: the updater refused ("another update is running")
  await updater.failed("0.2.0", new Error("the updater exited (1) without switching"));
  assert.deepEqual(JSON.parse(readFileSync(f, "utf8")).skip ?? [], []);
  assert.equal(JSON.parse(readFileSync(f, "utf8")).pending ?? null, null);
  state.verdict = null;
  await updater.consider(found());
  assert.deepEqual(state.installs, ["0.2.0", "0.2.0"], "tried again at the next check");
});

// a release whose updater was refused, or hasn't written a run yet, is not a release that failed.
const later = () => new Date(Date.now() + 60_000).toISOString();

test("the minute's settle doesn't call a release failed because its updater hasn't written a run yet", async () => {
  const f = file();
  const state = { verdict: null as unknown, installs: [] as string[] };
  const updater = gateway(f, "0.1.0", state);
  await updater.setAuto(true);
  await updater.settle(); // the gateway starts: nothing is pending
  await updater.consider(found());
  await updater.settle(); // a minute later: the updater is still looking for the release, or was turned away
  const saved = JSON.parse(readFileSync(f, "utf8"));
  assert.deepEqual([saved.pending?.to, saved.skip ?? [], saved.notice ?? null], ["0.2.0", [], null]);
});

test("a gateway that starts with a release pending and no run for it still says what happened to it", async () => {
  const f = file();
  const state = { verdict: null as unknown, installs: [] as string[] };
  const first = gateway(f, "0.1.0", state);
  await first.setAuto(true);
  await first.consider(found());
  const restarted = gateway(f, "0.1.0", state); // a new process: whatever updater it knew is gone
  await restarted.settle();
  assert.equal((await restarted.status()).notice?.kind, "failed");
});

test("a release whose updater was turned away by another update's run is not skipped, and waits its turn", async () => {
  const f = file();
  const state = { verdict: null as unknown, installs: [] as string[] };
  const first = gateway(f, "0.1.0", state);
  await first.setAuto(true);
  await first.consider(found("0.2.0"));
  // Another release's update is going (its updater is the one that has the lock): this gateway restarts and looks.
  state.verdict = run({ ...verifying, to: "0.3.0" });
  const second = gateway(f, "0.1.0", state);
  await second.settle();
  assert.equal(JSON.parse(readFileSync(f, "utf8")).pending?.to, "0.2.0", "still waiting while that one runs");
  // It finished (undone) after this release was started: this release was turned away, not tried.
  state.verdict = run({ ...rolledBack(), to: "0.3.0", at: later() });
  const third = gateway(f, "0.1.0", state);
  await third.settle();
  const saved = JSON.parse(readFileSync(f, "utf8"));
  assert.deepEqual([saved.pending ?? null, saved.skip ?? [], saved.notice ?? null], [null, [], null]);
  await third.consider(found("0.2.0"));
  assert.deepEqual(state.installs, ["0.2.0", "0.2.0"], "tried again at the next check");
});

test("an updater that exits after another update's run finished isn't blamed for that release", async () => {
  const f = file();
  const state = { verdict: null as unknown, installs: [] as string[] };
  const updater = gateway(f, "0.1.0", state);
  await updater.setAuto(true);
  await updater.consider(found());
  state.verdict = run({ phase: "done", to: "0.3.0", at: later() });
  await updater.failed("0.2.0", new Error("the updater exited (1) without switching"));
  assert.deepEqual(JSON.parse(readFileSync(f, "utf8")).skip ?? [], []);
});

test("a rollback that didn't know T3 Code's version holds the release until a newer one, whatever T3 Code shows later", async () => {
  const state = {
    verdict: run(rolledBack({ t3: null })) as unknown,
    installs: [] as string[],
    t3: "0.2.0" as string | null,
  };
  const updater = gateway(file(), "0.1.0", state);
  await updater.setAuto(true);
  await updater.consider(found());
  assert.deepEqual(state.installs, [], "a T3 Code that was unknown then and is known now is no evidence it would work");
  await updater.consider(found("0.3.0"));
  assert.deepEqual(state.installs, ["0.3.0"]);
});

// (#85, #84) What the reviews of #80 and #83 left open.
test("a release with no way back is held, not failed: it says to update by hand, and isn't downloaded again until a newer one", async () => {
  const f = file();
  const installs: string[] = [];
  let verdict: unknown = null;
  const updater = createAutoUpdater({
    store: createAutoUpdateStore(f),
    version: "0.1.0",
    isBusy: async () => [],
    install: async (v) => {
      installs.push(v);
    },
    outcome: () => verdict as never,
    t3Version: async () => "0.1.14",
  });
  await updater.setAuto(true);
  await updater.consider(found());
  verdict = run({
    phase: "deferred",
    code: "no-way-back",
    reason:
      "there is no way back from 0.2.0: v0.1.0 isn't kept in /x/runtime/versions, so an update that failed couldn't be undone",
    t3: "0.1.14",
  });
  await updater.settle();
  const { notice } = await updater.status();
  assert.ok(
    notice?.kind === "deferred" && /no way back/.test(notice.reason ?? "") && /installer/.test(notice.reason ?? ""),
    JSON.stringify(notice),
  );
  assert.deepEqual(JSON.parse(readFileSync(f, "utf8")).skip ?? [], [], "held back, not skipped as failed");
  await updater.consider(found());
  assert.deepEqual(installs, ["0.2.0"], "not downloaded again at every check");
  await updater.consider(found("0.3.0"));
  assert.deepEqual(installs, ["0.2.0", "0.3.0"], "a newer release is still looked at");
});

test("the store reads the file every time: a skip another process wrote isn't undone by this gateway's next change", async () => {
  const f = file();
  const gatewayStore = createAutoUpdateStore(f);
  await gatewayStore.update(() => ({ auto: true, pending: { from: "0.1.0", to: "0.2.0", url: "u", at } }));
  await gatewayStore.read(); // the gateway has looked at it
  await createAutoUpdateStore(f).skip("0.2.0"); // `kinbot rollback`, from its own process
  await gatewayStore.update(() => ({ waiting: null }));
  const saved = JSON.parse(readFileSync(f, "utf8"));
  assert.deepEqual([saved.skip, saved.pending], [["0.2.0"], null]);
});

test("an updater the lock turned away (a `kinbot rollback` held it) lets go of the pending release, which is looked at again, never skipped", async () => {
  const f = file();
  const state = { verdict: null as unknown, installs: [] as string[] };
  const updater = gateway(f, "0.1.0", state);
  await updater.setAuto(true);
  await updater.consider(found("0.3.0"));
  // The rollback writes no run, so nothing tells the gateway why the updater stopped: the updater says so itself.
  await createAutoUpdateStore(f).turnedAway("0.3.0", null);
  await updater.failed("0.3.0", new Error("the updater exited (1) without switching")); // macOS hears the exit
  const restarted = gateway(f, "0.1.0", state); // Linux: the rollback restarted the service
  await restarted.settle();
  const saved = JSON.parse(readFileSync(f, "utf8"));
  assert.deepEqual([saved.pending ?? null, saved.skip ?? [], saved.notice ?? null], [null, [], null]);
  await restarted.consider(found("0.3.0"));
  assert.deepEqual(state.installs, ["0.3.0", "0.3.0"], "tried again at the next check");
});

test("a turned-away updater leaves the pending release alone while an updater for that same release is going", async () => {
  const f = file();
  const store = createAutoUpdateStore(f);
  await store.update(() => ({ pending: { from: "0.1.0", to: "0.2.0", url: "u", at } }));
  await store.turnedAway("0.2.0", run({ ...verifying }));
  assert.equal(JSON.parse(readFileSync(f, "utf8")).pending?.to, "0.2.0");
  await store.turnedAway("0.3.0", null);
  assert.equal(
    JSON.parse(readFileSync(f, "utf8")).pending?.to,
    "0.2.0",
    "another release's updater has nothing to let go of",
  );
});

// (#85) The gateway and `kinbot rollback` (another process) change auto-update.json at the same time. Two stores on one file,
// each with its own queue, stand in for the two processes: no change is lost to the other's write.
test("changes from two processes to auto-update.json are made one at a time, and none is lost", async () => {
  const f = path.join(mkdtempSync(path.join(tmpdir(), "tb-auto-")), "auto-update.json");
  const gateway = createAutoUpdateStore(f),
    cli = createAutoUpdateStore(f);
  const versions = (who: string) => Array.from({ length: 15 }, (_, i) => `${who}.${i}`);
  await Promise.all([...versions("1"), ...versions("2")].map((v) => (v.startsWith("1") ? gateway : cli).skip(v)));
  assert.equal((await gateway.read()).skip?.length, 30);
  assert.equal(existsSync(`${f}.lock`), false, "the lock is let go");
});

test("a lock on auto-update.json left by a process that died is taken over", async () => {
  const f = path.join(mkdtempSync(path.join(tmpdir(), "tb-auto-")), "auto-update.json");
  writeFileSync(`${f}.lock`, "");
  const old = new Date(Date.now() - 60_000);
  utimesSync(`${f}.lock`, old, old);
  await createAutoUpdateStore(f).skip("0.2.0");
  assert.deepEqual((await createAutoUpdateStore(f).read()).skip, ["0.2.0"]);
  assert.equal(existsSync(`${f}.lock`), false);
});

// (#85) Processes that all find one stale lock each took it over: a later one removed the lock an earlier one had just made, and
// two wrote auto-update.json at once, a change lost (16 rounds in 20 under Bun). Twelve stores on one file stand in for the processes.
test("a stale lock on auto-update.json is taken over by one process at a time, and no change is lost", async () => {
  for (let round = 0; round < 20; round++) {
    const f = file();
    writeFileSync(`${f}.lock`, "");
    const old = new Date(Date.now() - 15_000);
    utimesSync(`${f}.lock`, old, old);
    await Promise.all(Array.from({ length: 12 }, (_, i) => createAutoUpdateStore(f).skip(`0.${i}.0`)));
    assert.equal((await createAutoUpdateStore(f).read()).skip?.length, 12, `round ${round}`);
    assert.equal(existsSync(`${f}.lock`), false);
  }
});

// (#85) auto-update.json is in .botapp, which a bot can write: a folder at the lock's name made every write throw EISDIR.
test("a folder at the lock's name never stops a write: an empty one is removed, a full one is written past", async () => {
  const f = file();
  mkdirSync(`${f}.lock`);
  await createAutoUpdateStore(f).skip("0.2.0");
  assert.deepEqual((await createAutoUpdateStore(f).read()).skip, ["0.2.0"]);
  assert.equal(existsSync(`${f}.lock`), false, "the empty folder is gone");
  mkdirSync(`${f}.lock`);
  writeFileSync(path.join(`${f}.lock`, "x"), "");
  const warn = console.warn;
  const warned: unknown[] = [];
  console.warn = (...args: unknown[]) => void warned.push(args.join(" "));
  try {
    await createAutoUpdateStore(f).skip("0.3.0");
  } finally {
    console.warn = warn;
  }
  assert.deepEqual((await createAutoUpdateStore(f).read()).skip, ["0.2.0", "0.3.0"]);
  assert.match(String(warned[0]), /folder with files in it/);
  assert.ok(existsSync(path.join(`${f}.lock`, "x")), "what is in it is left alone");
});
