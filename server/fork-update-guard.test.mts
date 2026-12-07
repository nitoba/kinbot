import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { guardDeps } from "./fork-update-deps.mts";
import { backupsDir, runFile } from "./fork-update-paths.mts";
import { resumeUpdate, updateTo, type GuardDeps, type Probe } from "./fork-update-guard.mts";
import { advance, canMove, readRun, writeRun, type UpdateRun } from "./fork-update-run.mts";
import { activate, installRelease, readLink, runtimePaths, type FetchBytes } from "./release.mts";

type T3Range = { min: string; before: string };
const killed = async () => {
  throw new Error("the updater was killed");
};

function fakeArchive(version: string, range?: T3Range) {
  const dir = mkdtempSync(path.join(tmpdir(), "tb-pack-"));
  const root = path.join(dir, `threebot-${version}`);
  mkdirSync(path.join(root, "server"), { recursive: true });
  writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ name: "threebot", version, ...(range ? { kinbot: { t3: range } } : {}) }),
  );
  writeFileSync(path.join(root, "server", "package.json"), JSON.stringify({ name: "bot-gateway", version }));
  const file = path.join(dir, "a.tar.gz");
  assert.equal(
    spawnSync("tar", ["-czf", file, "-C", dir, `threebot-${version}`], {
      env: { ...process.env, COPYFILE_DISABLE: "1" },
    }).status,
    0,
  );
  return readFileSync(file);
}

// installRelease runs `bun install`, which a release with no dependencies doesn't need.
const noopBun = path.join(tmpdir(), `noop-bun-guard-${process.pid}`);
writeFileSync(noopBun, "#!/bin/sh\nexit 0\n");
chmodSync(noopBun, 0o755);

type Mode = "dead" | "no-t3";
/** A THREEBOT_HOME with 1.0.0 running, a database with data, and releases to update to; the service and the gateway are stubs. */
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
      `${createHash("sha256").update(archive).digest("hex")}  threebot-${version}.tar.gz\n`,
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

  const dbFile = path.join(home, "bots", ".botapp", "threebot.db");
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
  return { home, dbFile, notes, offered, deps: outside, service, seen, logs, paths, running, phase };
}

test("a good update backs up the database before it switches, then verifies and finishes", async () => {
  const w = await world({ releases: { "1.1.0": { min: "0.1.6", before: "0.2.0" } } });
  const done = await updateTo(w.deps, w.offered["1.1.0"]);
  assert.equal(done.phase, "done");
  assert.equal(await w.running(), "1.1.0");
  assert.deepEqual(w.seen, ["switching", "verifying"], "the service restarts in switching and is checked in verifying");
  const backups = readdirSync(backupsDir(w.home));
  assert.equal(backups.length, 1);
  assert.match(backups[0], /^threebot-1\.0\.0-/);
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

test("a crash between the switch and the check is finished on the next start: a good release is verified", async () => {
  const w = await world({ releases: { "1.1.0": undefined } });
  w.deps.restart = async () => {
    throw new Error("the updater was killed");
  };
  await assert.rejects(updateTo(w.deps, w.offered["1.1.0"]), /killed/);
  assert.equal(readRun(w.home)!.phase, "switching");
  assert.equal(await w.running(), "1.1.0", "the link had already switched");
  // Nothing resumes a run whose updater is still writing.
  assert.equal(await resumeUpdate(w.deps, { alive: () => true }), null);
  w.deps.restart = async () => {
    w.service.running = true;
  };
  const resumed = await resumeUpdate(w.deps, { now: () => Date.now() + 10 * 60_000, alive: () => false });
  assert.equal(resumed?.phase, "done");
});

test("a crash between the switch and the check is finished on the next start: a broken release rolls back", async () => {
  const w = await world({ releases: { "1.1.0": undefined }, broken: { "1.1.0": "dead" } });
  const restart = w.deps.restart;
  w.deps.restart = killed;
  await assert.rejects(updateTo(w.deps, w.offered["1.1.0"]), /killed/);
  w.deps.restart = restart;
  const resumed = await resumeUpdate(w.deps, { now: () => Date.now() + 10 * 60_000, alive: () => false });
  assert.ok(resumed?.phase === "rolledBack" && resumed.restored);
  assert.equal(await w.running(), "1.0.0");
  assert.deepEqual(w.notes(), ["before the update"]);
});

test("a crash in the middle of the rollback finishes the rollback, restoring the database once", async () => {
  const w = await world({ releases: { "1.1.0": undefined }, broken: { "1.1.0": "dead" } });
  const returnTo = w.deps.returnTo;
  w.deps.returnTo = async () => {
    throw new Error("killed while going back");
  };
  await assert.rejects(updateTo(w.deps, w.offered["1.1.0"]), /killed while going back/);
  assert.equal(readRun(w.home)!.phase, "rollingBack");
  w.deps.returnTo = returnTo;
  const resumed = await resumeUpdate(w.deps, { now: () => Date.now() + 10 * 60_000, alive: () => false });
  assert.ok(resumed?.phase === "rolledBack" && resumed.restored && resumed.answering);
  assert.equal(await w.running(), "1.0.0");
  assert.deepEqual(w.notes(), ["before the update"]);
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
  writeFileSync(path.join(evil, "threebot.db"), "a bot's database");
  const old = "2026-01-01T00:00:00.000Z";
  const forged = {
    phase: "rollingBack",
    from: "../../bots/evil/x",
    to: "1.1.0",
    startedAt: old,
    at: old,
    pid: 1,
    boot: "b",
    backup: path.join(evil, "threebot.db"),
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
