import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { guardDeps } from "./update-deps.mts";
import { UpdateBusy } from "./update-lock.mts";
import { backupsDir, lockFile, runFile } from "./update-paths.mts";
import { resumeUpdate, updateTo, type GuardDeps, type Probe } from "./update-guard.mts";
import { abandoned, advance, canMove, readRun, writeRun, type UpdateRun } from "./update-run.mts";
import { activate, installRelease, readLink, runtimePaths, type FetchBytes } from "./release.mts";

type T3Range = { min: string; before: string };

function fakeArchive(version: string, range?: T3Range) {
  const dir = mkdtempSync(path.join(tmpdir(), "tb-pack-"));
  const root = path.join(dir, `kinbot-${version}`);
  mkdirSync(path.join(root, "server"), { recursive: true });
  writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ name: "kinbot", version, ...(range ? { kinbot: { t3: range } } : {}) }),
  );
  writeFileSync(path.join(root, "server", "package.json"), JSON.stringify({ name: "bot-gateway", version }));
  const file = path.join(dir, "a.tar.gz");
  assert.equal(
    spawnSync("tar", ["-czf", file, "-C", dir, `kinbot-${version}`], {
      env: { ...process.env, COPYFILE_DISABLE: "1" },
    }).status,
    0,
  );
  return readFileSync(file);
}

// installRelease runs `bun install`, which a release with no dependencies doesn't need.
const windows = process.platform === "win32";
const noopBun = path.join(tmpdir(), `noop-bun-guard-${process.pid}${windows ? ".cmd" : ""}`);
writeFileSync(noopBun, windows ? "@exit /b 0\r\n" : "#!/bin/sh\nexit 0\n");
chmodSync(noopBun, 0o755);

type Mode = "dead" | "no-t3";
/** A KINBOT_HOME with 1.0.0 running, a database with data, and releases to update to; the service and the gateway are stubs. */
async function world({
  releases = {} as Record<string, T3Range | undefined>,
  broken = {} as Record<string, Mode>,
  t3 = "0.1.14",
  t3Connected = true,
} = {}) {
  const home = mkdtempSync(path.join(tmpdir(), "tb-guard-"));
  const logs: string[] = [];
  const files: Record<string, Buffer> = {};
  const make = (version: string, range?: T3Range) => {
    const archive = fakeArchive(version, range);
    files[`https://dl.test/${version}.tgz`] = archive;
    files[`https://dl.test/${version}.sums`] = Buffer.from(
      `${createHash("sha256").update(archive).digest("hex")}  kinbot-${version}.tar.gz\n`,
    );
    return { version, archive: `https://dl.test/${version}.tgz`, sums: `https://dl.test/${version}.sums` };
  };
  const fetchImpl: FetchBytes = async (url) =>
    files[url]
      ? { ok: true, status: 200, arrayBuffer: async () => files[url] as unknown as ArrayBuffer }
      : { ok: false, status: 404 };
  const first = make("1.0.0");
  await activate(await installRelease(first, { home, fetchImpl, bun: noopBun }), home);
  const offered = Object.fromEntries(
    Object.entries(releases).map(([version, range]) => [version, make(version, range)]),
  );

  const dbFile = path.join(home, "bots", ".botapp", "kinbot.db");
  mkdirSync(path.dirname(dbFile), { recursive: true });
  const seed = new DatabaseSync(dbFile);
  seed.exec(
    "PRAGMA journal_mode = WAL; CREATE TABLE notes (text TEXT); INSERT INTO notes VALUES ('before the update');",
  );
  seed.close();
  const notes = () => {
    const db = new DatabaseSync(dbFile);
    try {
      return (db.prepare("SELECT text FROM notes ORDER BY rowid").all() as { text: string }[]).map((row) => row.text);
    } finally {
      db.close();
    }
  };

  const paths = runtimePaths(home);
  const service = { running: true, calls: [] as string[] };
  const seen: string[] = [];
  const phase = () => readRun(home)?.phase ?? "none";
  const note = (name: string) => {
    service.calls.push(name);
    const p = phase();
    if (seen.at(-1) !== p) seen.push(p);
  };
  const running = async () => path.basename((await readLink(paths.current)) ?? "");
  const probe = async (): Promise<Probe | null> => {
    note("probe");
    if (!service.running) return null;
    const version = await running();
    if (broken[version] === "dead") return null;
    if (broken[version] === "no-t3")
      return {
        version,
        ready: false,
        problems: ["it can't reach T3 Code (timed out)"],
        t3: { connected: false, version: null },
      };
    return { version, ready: true, problems: [], t3: { connected: true, version: t3 } };
  };
  const outside: GuardDeps = guardDeps({
    home,
    from: "1.0.0",
    dbFile,
    fetchImpl,
    bun: noopBun,
    log: (line) => logs.push(line),
    outside: {
      managed: true,
      pollMs: 2,
      verifyMs: 80,
      backMs: 80,
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      baseline: async () => ({
        version: "1.0.0",
        ready: t3Connected,
        problems: [],
        t3: { connected: t3Connected, version: t3 },
      }),
      probe,
      stop: async () => {
        note("stop");
        service.running = false;
      },
      start: async () => {
        note("start");
        service.running = true;
        await migrateIfBroken();
      },
      restart: async () => {
        note("restart");
        service.running = true;
        await migrateIfBroken();
      },
    },
  });
  // A broken version that starts writes to the database before it dies, the way a bad migration would.
  async function migrateIfBroken() {
    if (!broken[await running()]) return;
    const db = new DatabaseSync(dbFile);
    db.exec("INSERT INTO notes VALUES ('written by the broken version')");
    db.close();
  }
  return { home, dbFile, notes, offered, deps: outside, service, seen, logs, paths, running, phase, fetchImpl };
}

test("a good update backs up the database before it switches, then verifies and finishes", async () => {
  const w = await world({ releases: { "1.1.0": { min: "0.1.6", before: "0.2.0" } } });
  const done = await updateTo(w.deps, w.offered["1.1.0"]);
  assert.equal(done.phase, "done");
  assert.equal(await w.running(), "1.1.0");
  assert.deepEqual(w.seen, ["switching", "verifying"], "the service restarts in switching and is checked in verifying");
  const backups = readdirSync(backupsDir(w.home));
  assert.equal(backups.length, 1);
  assert.match(backups[0], /^kinbot-1\.0\.0-/);
  assert.deepEqual(
    w.service.calls.filter((c) => c !== "probe"),
    ["restart"],
  );
  assert.equal(readRun(w.home)!.phase, "done");
});

test("a broken release goes back by itself: the old version returns and the database is restored", async () => {
  const w = await world({ releases: { "1.1.0": undefined }, broken: { "1.1.0": "dead" } });
  const run = await updateTo(w.deps, w.offered["1.1.0"]);
  assert.equal(run.phase, "rolledBack");
  assert.ok(
    run.phase === "rolledBack" && /^v1\.1\.0 didn't answer within \d+ seconds$/.test(run.reason),
    run.phase === "rolledBack" ? run.reason : "",
  );
  assert.ok(run.phase === "rolledBack" && run.restored && run.answering);
  assert.equal(await w.running(), "1.0.0", "current is back on the version that worked");
  assert.equal(await readLink(w.paths.previous), null, "previous no longer leads to the broken version");
  assert.deepEqual(w.notes(), ["before the update"], "what the broken version wrote is gone from the database");
  const aside = readdirSync(path.dirname(w.dbFile)).filter((name) => name.includes("rolled-back"));
  assert.equal(aside.length, 1, "and is kept aside, not deleted");
  // The database is only replaced with the service stopped.
  const calls = w.service.calls.filter((c) => c !== "probe");
  assert.deepEqual(calls, ["restart", "stop", "start"]);
  assert.ok(w.service.running);
});

test("a release that starts but can't reach T3 goes back and says so", async () => {
  const w = await world({ releases: { "1.1.0": undefined }, broken: { "1.1.0": "no-t3" } });
  const run = await updateTo(w.deps, w.offered["1.1.0"]);
  assert.ok(
    run.phase === "rolledBack" && run.reason.startsWith("v1.1.0 started, but it can't reach T3 Code"),
    JSON.stringify(run),
  );
  assert.equal(await w.running(), "1.0.0");
});

test("the backup is already on disk when the service is restarted onto the new version", async () => {
  const w = await world({ releases: { "1.1.0": undefined } });
  let existedAtSwitch = false;
  const restart = w.deps.restart;
  w.deps.restart = async () => {
    const run = readRun(w.home)!;
    existedAtSwitch = run.phase === "switching" && run.backup !== null && existsSync(run.backup);
    return restart();
  };
  await updateTo(w.deps, w.offered["1.1.0"]);
  assert.ok(existedAtSwitch);
});

test("an update that needs another T3 Code is deferred, with nothing switched or restarted", async () => {
  const w = await world({
    releases: { "1.1.0": { min: "0.2.0", before: "0.3.0" } },
    t3: "0.1.14-nightly.20261203.5651",
  });
  const run = await updateTo(w.deps, w.offered["1.1.0"]);
  assert.ok(
    run.phase === "deferred" && run.code === "t3-incompatible" && /T3 Code 0\.2\.0 or newer/.test(run.reason),
    JSON.stringify(run),
  );
  assert.equal(await w.running(), "1.0.0");
  assert.deepEqual(
    w.service.calls.filter((c) => c !== "probe"),
    [],
  );
  assert.equal(existsSync(backupsDir(w.home)), false, "no backup for an update that never starts");
});

test("a T3 Code newer than the release was built for also defers it", async () => {
  const w = await world({ releases: { "1.1.0": { min: "0.1.6", before: "0.2.0" } }, t3: "0.2.0-nightly.20270101.1" });
  const run = await updateTo(w.deps, w.offered["1.1.0"]);
  assert.ok(run.phase === "deferred" && run.code === "t3-incompatible" && /before 0\.2\.0/.test(run.reason));
});

test("an update doesn't start from a gateway that can't reach T3 Code", async () => {
  const w = await world({ releases: { "1.1.0": undefined }, t3Connected: false });
  const run = await updateTo(w.deps, w.offered["1.1.0"]);
  assert.ok(run.phase === "deferred" && run.code === "t3-down");
  assert.equal(existsSync(path.join(w.home, "runtime", "versions", "1.1.0")), false, "not even downloaded");
});

test("a download that fails ends deferred and changes nothing", async () => {
  const w = await world();
  const run = await updateTo(w.deps, {
    version: "9.9.9",
    archive: "https://dl.test/none.tgz",
    sums: "https://dl.test/none.sums",
  });
  assert.ok(run.phase === "deferred" && run.code === "download-failed" && /HTTP 404/.test(run.reason));
  assert.equal(await w.running(), "1.0.0");
});

/**
 * An updater that dies the way a killed process does: `step` never returns and nothing after it runs (no `finally`, no
 * cleanup). Resolves once the run has reached `phase`; the updater is left hanging for good.
 */
async function killedAt(
  w: Awaited<ReturnType<typeof world>>,
  release: Parameters<typeof updateTo>[1],
  step: "restart" | "returnTo",
  phase: string,
) {
  const reached = new Promise<void>((resolve) => {
    w.deps[step] = () => {
      resolve();
      return new Promise<never>(() => {});
    };
  });
  void updateTo(w.deps, release);
  await reached;
  assert.equal(w.phase(), phase);
}
const answers = () => true;
const later = { now: () => Date.now() + 10 * 60_000, alive: () => false };

test("a crash between the switch and the check is finished on the next start: a good release is verified", async () => {
  const w = await world({ releases: { "1.1.0": undefined } });
  const restart = w.deps.restart;
  await killedAt(w, w.offered["1.1.0"], "restart", "switching");
  assert.equal(await w.running(), "1.1.0", "the link had already switched");
  // Nothing resumes a run whose updater is still writing.
  assert.equal(await resumeUpdate(w.deps, { alive: () => true }), null);
  w.deps.restart = restart;
  const resumed = await resumeUpdate(w.deps, later);
  assert.equal(resumed?.phase, "done");
  assert.equal(existsSync(lockFile(w.home)), false, "and the lock of the dead updater is gone");
});

test("a crash between the switch and the check is finished on the next start: a broken release rolls back", async () => {
  const w = await world({ releases: { "1.1.0": undefined }, broken: { "1.1.0": "dead" } });
  const restart = w.deps.restart;
  await killedAt(w, w.offered["1.1.0"], "restart", "switching");
  w.deps.restart = restart;
  const resumed = await resumeUpdate(w.deps, later);
  assert.ok(resumed?.phase === "rolledBack" && resumed.restored);
  assert.equal(await w.running(), "1.0.0");
  assert.deepEqual(w.notes(), ["before the update"]);
});

test("a crash in the middle of the rollback finishes the rollback, restoring the database once", async () => {
  const w = await world({ releases: { "1.1.0": undefined }, broken: { "1.1.0": "dead" } });
  const returnTo = w.deps.returnTo;
  await killedAt(w, w.offered["1.1.0"], "returnTo", "rollingBack");
  w.deps.returnTo = returnTo;
  const resumed = await resumeUpdate(w.deps, later);
  assert.ok(resumed?.phase === "rolledBack" && resumed.restored && resumed.answering);
  assert.equal(await w.running(), "1.0.0");
  assert.deepEqual(w.notes(), ["before the update"]);
});

test("a restart that throws is judged by whether the new version answers, not left as a stuck run", async () => {
  for (const [broken, phase] of [
    [false, "done"],
    [true, "rolledBack"],
  ] as const) {
    const w = await world({ releases: { "1.1.0": undefined }, broken: broken ? { "1.1.0": "dead" } : {} });
    const restart = w.deps.restart;
    let thrown = false;
    w.deps.restart = async () => {
      if (thrown) return restart();
      thrown = true;
      await restart(); // systemctl restarted the service and still said it failed (or the call died after)
      throw new Error("systemctl: Connection timed out");
    };
    const run = await updateTo(w.deps, w.offered["1.1.0"]);
    assert.equal(run.phase, phase);
    if (run.phase === "rolledBack") assert.match(run.reason, /^v1\.1\.0 .*Connection timed out/);
    assert.equal(existsSync(lockFile(w.home)), false);
  }
});

test("a step that throws after the switch lets go of the run: it is resumable at once, not after two minutes", async () => {
  const w = await world({ releases: { "1.1.0": undefined }, broken: { "1.1.0": "dead" } });
  const returnTo = w.deps.returnTo;
  w.deps.returnTo = async () => {
    throw new Error("EACCES: can't swap the link");
  };
  await assert.rejects(updateTo(w.deps, w.offered["1.1.0"]), /EACCES/);
  const stuck = readRun(w.home);
  assert.equal(stuck?.phase, "rollingBack");
  assert.ok(abandoned(stuck), "nobody holds it, so whoever looks next finishes it");
  assert.equal(existsSync(lockFile(w.home)), false);
  w.deps.returnTo = returnTo;
  const resumed = await resumeUpdate(w.deps); // no clock tricks: the run said it was let go
  assert.ok(resumed?.phase === "rolledBack" && resumed.restored);
  assert.equal(await w.running(), "1.0.0");
});

test("after a reboot a run is abandoned even when its pid is alive: another process has it now", async () => {
  const w = await world({ releases: { "1.1.0": undefined } });
  const restart = w.deps.restart;
  await killedAt(w, w.offered["1.1.0"], "restart", "switching");
  w.deps.restart = restart;
  const alive = answers; // the pid was handed to another process by the reboot
  assert.equal(
    await resumeUpdate({ ...w.deps, boot: readRun(w.home)!.boot }, { alive }),
    null,
    "same boot, pid answers, fresh: still its own",
  );
  const resumed = await resumeUpdate({ ...w.deps, boot: "the-boot-after" }, { alive });
  assert.equal(resumed?.phase, "done", "a different boot is enough, with no waiting for the run to go stale");
});

test("two updaters at once: the second is turned away, and the first finishes undisturbed", async () => {
  const w = await world({ releases: { "1.1.0": undefined } });
  const restart = w.deps.restart;
  let open!: () => void;
  const gate = new Promise<void>((resolve) => (open = resolve));
  w.deps.restart = async () => {
    await gate;
    return restart();
  };
  const first = updateTo(w.deps, w.offered["1.1.0"]);
  for (let n = 0; n < 500 && w.phase() !== "switching"; n++) await new Promise((r) => setTimeout(r, 2));
  await assert.rejects(
    updateTo(w.deps, w.offered["1.1.0"]),
    (error) => error instanceof UpdateBusy && /Another update is running/.test(error.message),
  );
  assert.equal(w.phase(), "switching", "the second left the first one's run alone");
  open();
  assert.equal((await first).phase, "done");
  assert.equal(existsSync(lockFile(w.home)), false);
});

test("an update doesn't start over a run that is still going or was left unfinished", async () => {
  const w = await world({ releases: { "1.1.0": undefined } });
  const at = new Date().toISOString();
  writeRun(w.home, {
    phase: "verifying",
    from: "1.0.0",
    to: "1.1.0",
    startedAt: at,
    at,
    pid: process.pid,
    boot: "b",
    backup: null,
    previousDir: null,
    t3: null,
    deadline: at,
  });
  await assert.rejects(updateTo({ ...w.deps, boot: "b" }, w.offered["1.1.0"]), /already running/);
  // Its updater died: the unfinished update is finished first (`update --resume`, which the gateway runs by itself).
  writeRun(w.home, {
    phase: "verifying",
    from: "1.0.0",
    to: "1.1.0",
    startedAt: at,
    at,
    pid: 0,
    boot: "b",
    backup: null,
    previousDir: null,
    t3: null,
    deadline: at,
  });
  await assert.rejects(updateTo({ ...w.deps, boot: "b" }, w.offered["1.1.0"]), /finishes it by itself within a minute/);
  assert.equal(await w.running(), "1.0.0");
});

test("the way back is the version the updater came from, not wherever `current` points when it gets there", async () => {
  const w = await world({ releases: { "1.1.0": undefined, "1.0.5": undefined }, broken: { "1.1.0": "dead" } });
  // Another updater already moved `current` to 1.0.5 while this one (the 1.0.0 CLI) was working: that is the broken version in the real race.
  await activate(
    await installRelease(w.offered["1.0.5"], { home: w.home, fetchImpl: w.fetchImpl, bun: noopBun }),
    w.home,
  );
  assert.equal(await w.running(), "1.0.5");
  const run = await updateTo(w.deps, w.offered["1.1.0"]);
  assert.equal(run.phase, "rolledBack");
  assert.equal(await w.running(), "1.0.0", "back where this updater started, not on the other updater's version");
});

test("an update to the version it is already on is refused before anything is written", async () => {
  const w = await world({ releases: { "1.0.0": undefined } });
  await assert.rejects(updateTo(w.deps, w.offered["1.0.0"]), /already on 1\.0\.0/);
  assert.equal(readRun(w.home), null);
  assert.equal(existsSync(lockFile(w.home)), false);
});

test("a crash before the switch ends as deferred: nothing changed", async () => {
  const w = await world({ releases: { "1.1.0": undefined } });
  w.deps.readRange = () => {
    throw new Error("killed while reading");
  };
  await assert.rejects(updateTo(w.deps, w.offered["1.1.0"]), /killed while reading/);
  assert.equal(readRun(w.home)!.phase, "downloading");
  const resumed = await resumeUpdate(w.deps, { now: () => Date.now() + 10 * 60_000, alive: () => false });
  assert.ok(resumed?.phase === "deferred" && resumed.code === "interrupted");
  assert.equal(await w.running(), "1.0.0");
  assert.equal(
    await resumeUpdate(w.deps, { now: () => Date.now() + 20 * 60_000, alive: () => false }),
    null,
    "a finished run is left alone",
  );
});

test("the machine has only the moves it lists", () => {
  const at = new Date().toISOString();
  const base = { from: "1.0.0", to: "1.1.0", startedAt: at, at, pid: 1, boot: "b" };
  const done: UpdateRun = { ...base, phase: "done" };
  assert.throws(() => advance(done, { ...base, phase: "downloading" }), /can't go from done to downloading/);
  assert.ok(canMove("verifying", "rollingBack"));
  assert.ok(!canMove("switching", "rollingBack"), "a switch that hasn't been checked has nothing to roll back from");
  assert.ok(!canMove("rolledBack", "checking"));
  const dir = mkdtempSync(path.join(tmpdir(), "tb-run-"));
  assert.equal(readRun(dir), null);
  writeRun(dir, done);
  assert.deepEqual(readRun(dir), done);
});

test("a run file a bot forged is never acted on: no restart, no restore, `current` stays where it was", async () => {
  const w = await world();
  const evil = path.join(w.home, "bots", "evil");
  mkdirSync(evil, { recursive: true });
  writeFileSync(path.join(evil, "kinbot.db"), "a bot's database");
  const old = "2026-01-01T00:00:00.000Z";
  const forged = {
    phase: "rollingBack",
    from: "../../bots/evil/x",
    to: "1.1.0",
    startedAt: old,
    at: old,
    pid: 1,
    boot: "b",
    backup: path.join(evil, "kinbot.db"),
    previousDir: evil,
    t3: null,
    reason: "forged",
    restored: false,
  };
  const before = await w.running();
  for (const variant of [forged, { ...forged, from: "1.0.0" }, { ...forged, from: "1.0.0", previousDir: null }]) {
    writeFileSync(runFile(w.home), JSON.stringify(variant));
    assert.equal(await resumeUpdate(w.deps, { now: () => Date.now() + 10 * 60_000, alive: () => false }), null);
  }
  assert.deepEqual(w.service.calls, [], "nothing was stopped, started, restarted or probed");
  assert.equal(await w.running(), before);
  assert.deepEqual(w.notes(), ["before the update"], "the database is the one the update found");
});

test("a database a bot swapped for a link is not backed up, and the update ends before it switches", async () => {
  const w = await world({ releases: { "1.1.0": undefined } });
  const victim = path.join(w.home, "hidden-owner.sqlite");
  const db = new DatabaseSync(victim);
  db.exec("CREATE TABLE t (n); INSERT INTO t VALUES (4242)");
  db.close();
  rmSync(w.dbFile, { force: true });
  symlinkSync(victim, w.dbFile);
  const run = await updateTo(w.deps, w.offered["1.1.0"]);
  assert.ok(
    run.phase === "deferred" && run.code === "backup-failed" && /is a link/.test(run.reason),
    JSON.stringify(run),
  );
  assert.equal(await w.running(), "1.0.0");
  assert.equal(
    existsSync(backupsDir(w.home)) ? readdirSync(backupsDir(w.home)).length : 0,
    0,
    "the victim was not copied anywhere",
  );
});

test("with no earlier version to go back to, a managed update ends before the switch, with no backup taken", async () => {
  const w = await world({ releases: { "1.1.0": undefined } });
  rmSync(path.join(w.paths.versions, "1.0.0"), { recursive: true }); // the version the updater came from isn't kept
  const run = await updateTo(w.deps, w.offered["1.1.0"]);
  assert.ok(
    run.phase === "deferred" && run.code === "no-way-back" && /no way back/.test(run.reason),
    JSON.stringify(run),
  );
  assert.deepEqual(
    readRun(w.home),
    run,
    "the gateway reads that verdict back (#85: it was refused as invalid, so the release was called failed)",
  );
  assert.equal(await w.running(), "1.0.0", "nothing was switched");
  assert.deepEqual(
    w.service.calls.filter((c) => c !== "probe"),
    [],
  );
  assert.equal(existsSync(backupsDir(w.home)), false);
});

test("a copy with no service has nothing to roll back, so it installs without a way back", async () => {
  const w = await world({ releases: { "1.1.0": undefined } });
  rmSync(path.join(w.paths.versions, "1.0.0"), { recursive: true });
  const run = await updateTo({ ...w.deps, managed: false }, w.offered["1.1.0"]);
  assert.equal(run.phase, "done");
});

test("after a reboot the new version gets minutes, not seconds, for T3 Code to come up before it is rolled back", async () => {
  const at = new Date().toISOString();
  for (const [boot, phase] of [
    ["boot-before-the-reboot", "done"],
    ["this-boot", "rolledBack"],
  ] as const) {
    const w = await world({ releases: { "1.1.0": undefined } });
    await activate(
      await installRelease(w.offered["1.1.0"], { home: w.home, fetchImpl: w.fetchImpl, bun: noopBun }),
      w.home,
    );
    const previousDir = path.join(w.paths.versions, "1.0.0");
    writeRun(w.home, {
      phase: "verifying",
      from: "1.0.0",
      to: "1.1.0",
      startedAt: at,
      at,
      pid: 0,
      boot,
      backup: null,
      previousDir,
      t3: "0.1.14",
      deadline: at,
    });
    w.service.running = false; // the machine is up, and T3 Code and the gateway are still coming up
    // A clock of its own: the gateway comes up 150 ms after the start, whatever the load on the machine running the test.
    let clock = Date.parse(at);
    const now = () => new Date(clock);
    const sleep = async (ms: number) => {
      clock += ms;
      if (clock - Date.parse(at) >= 150) w.service.running = true;
    };
    const grace = { boot: "this-boot", graceMs: 60, rebootGraceMs: 600, backMs: 300, now, sleep };
    const resumed = await resumeUpdate({ ...w.deps, ...grace });
    assert.equal(resumed?.phase, phase, `${boot}: ${JSON.stringify(resumed)}`);
  }
});
