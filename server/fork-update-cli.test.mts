// The guarded update through the real CLI: `kinbot update --yes` run as the gateway's updater runs it, in a temp KINBOT_HOME
// and HOME, with a systemctl that only writes down what it was asked and a gateway that answers from this test. Never the
// real ~/.kinbot or kinbot.service.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { currentRuntime, runtimeArgs } from "./fork-runtime.mts";
import { startUpdater, updateLogFile } from "./release.mts";
import { bootId, readRun } from "./fork-update-run.mts";
import { latestBackup } from "./fork-update-backup.mts";
import { backupsDir, lockFile } from "./fork-update-paths.mts";
import { appKeysDir } from "./fork-app-keys.mts";

const here = path.dirname(fileURLToPath(import.meta.url));

function archive(version: string, t3?: { min: string; before: string }) {
  const dir = mkdtempSync(path.join(tmpdir(), "tb-cli-pack-"));
  const root = path.join(dir, `kinbot-${version}`);
  mkdirSync(path.join(root, "server"), { recursive: true });
  writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ name: "kinbot", version, ...(t3 ? { kinbot: { t3 } } : {}) }),
  );
  writeFileSync(path.join(root, "server", "package.json"), JSON.stringify({ name: "bot-gateway", version }));
  const file = path.join(dir, "a.tar.gz");
  assert.equal(
    spawnSync("tar", ["-czf", file, "-C", dir, `kinbot-${version}`], {
      env: { ...process.env, COPYFILE_DISABLE: "1" },
    }).status,
    0,
  );
  const bytes = readFileSync(file);
  rmSync(dir, { recursive: true, force: true }); // the bytes are all that is kept: a run must not leave a folder per archive
  return bytes;
}

/** An install of 0.1.0 with a database, a service unit and a systemctl that records its calls; and the gateway on a port. */
async function install(
  t: { after: (fn: () => void) => void },
  releases: Record<string, { t3?: { min: string; before: string }; broken?: boolean }>,
  t3Version = "0.1.14",
) {
  const home = mkdtempSync(path.join(tmpdir(), "tb-cli-home-"));
  // About 2,500 files (a copy of server/node_modules) per install: gone when the test ends, or a run leaves tens of thousands.
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const versions = path.join(home, "runtime", "versions");
  const installed = path.join(versions, "0.3.0");
  mkdirSync(path.join(installed, "server"), { recursive: true });
  for (const name of readdirSync(here))
    if (/\.mjs$|\.mts$/.test(name) && !name.endsWith(".test.mts"))
      cpSync(path.join(here, name), path.join(installed, "server", name));
  cpSync(path.join(here, "node_modules"), path.join(installed, "server", "node_modules"), { recursive: true });
  cpSync(path.join(here, "..", "shared"), path.join(installed, "shared"), { recursive: true });
  writeFileSync(path.join(installed, "package.json"), JSON.stringify({ name: "kinbot", version: "0.3.0" }));
  writeFileSync(path.join(installed, ".install-complete"), "x\n");
  symlinkSync(installed, path.join(home, "runtime", "current"));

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
      return (db.prepare("SELECT text FROM notes ORDER BY rowid").all() as { text: string }[]).map((r) => r.text);
    } finally {
      db.close();
    }
  };

  const bin = path.join(home, "fakebin");
  const calls = path.join(home, "systemctl.calls");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "systemctl"), `#!/bin/sh\necho "$@" >> '${calls}'\nexit 0\n`);
  chmodSync(path.join(bin, "systemctl"), 0o755);
  const unit = path.join(home, "config", "systemd", "user", "kinbot.service");
  mkdirSync(path.dirname(unit), { recursive: true });
  writeFileSync(unit, "[Service]\n");

  // The gateway: whichever version `current` points at answers, unless that version is broken (it never does).
  const gateway = createServer((req, res) => {
    const version = JSON.parse(readFileSync(path.join(home, "runtime", "current", "package.json"), "utf8"))
      .version as string;
    if (releases[version]?.broken) {
      const db = new DatabaseSync(dbFile);
      db.exec(
        "INSERT INTO notes SELECT 'written by the broken version' WHERE NOT EXISTS (SELECT 1 FROM notes WHERE text = 'written by the broken version')",
      );
      db.close();
      res.statusCode = 503;
      return void res.end();
    }
    const body =
      req.url === "/api/health/ready"
        ? {
            ok: true,
            version,
            t3: { connected: true, version: t3Version },
            bots: { total: 0, checked: null, listed: null },
            problems: [],
          }
        : req.url === "/api/health"
          ? { ok: true, version }
          : null;
    if (!body) {
      res.statusCode = 404;
      return void res.end();
    }
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  t.after(() => gateway.close());
  const gatewayPort = (gateway.address() as { port: number }).port;

  // The release host: the list, and each release's archive and sums.
  const files: Record<string, Buffer> = {};
  for (const [version, spec] of Object.entries(releases)) {
    const a = archive(version, spec.t3);
    files[`/dl/v${version}/kinbot-${version}.tar.gz`] = a;
    files[`/dl/v${version}/SHA256SUMS`] = Buffer.from(
      `${createHash("sha256").update(a).digest("hex")}  kinbot-${version}.tar.gz\n`,
    );
  }
  const host = createServer((req, res) => {
    if (req.url === "/releases")
      return void res.end(
        JSON.stringify(
          Object.keys(releases).map((v) => ({ tag_name: `v${v}`, draft: false, prerelease: false, assets: [] })),
        ),
      );
    const body = files[req.url ?? ""];
    if (!body) {
      res.statusCode = 404;
      return void res.end();
    }
    res.end(body);
  });
  await new Promise<void>((resolve) => host.listen(0, "127.0.0.1", resolve));
  t.after(() => host.close());
  const hostPort = (host.address() as { port: number }).port;

  const env = {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, "config"),
    KINBOT_HOME: home,
    PORT: String(gatewayPort),
    KINBOT_RELEASES_URL: `http://127.0.0.1:${hostPort}/releases`,
    KINBOT_RELEASE_BASE_URL: `http://127.0.0.1:${hostPort}/dl`,
    KINBOT_UPDATE_VERIFY_SECONDS: "2",
  };
  const update = (version: string) => {
    const child = startUpdater(version, { cli: path.join(installed, "server", "cli.mjs"), platform: "darwin", env });
    return new Promise<number | null>((resolve) => child.on("exit", resolve));
  };
  /** `kinbot <args>` as a person types it (the releases the tests install have no CLI of their own, so it is 0.1.0's). Async: the gateway above answers from this process. */
  const cli = (...args: string[]) =>
    new Promise<{ status: number | null; said: string }>((resolve) => {
      const child = spawn(
        process.execPath,
        [...runtimeArgs(currentRuntime()), path.join(installed, "server", "cli.mjs"), ...args],
        { env },
      );
      let said = "";
      child.stdout.on("data", (chunk) => (said += chunk));
      child.stderr.on("data", (chunk) => (said += chunk));
      child.on("close", (status) => resolve({ status, said }));
    });
  const current = () =>
    JSON.parse(readFileSync(path.join(home, "runtime", "current", "package.json"), "utf8")).version as string;
  const systemctl = () => (existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : []);
  const log = () => readFileSync(updateLogFile(home), "utf8");
  return { home, dbFile, notes, update, cli, unit, current, systemctl, log };
}

test(
  "a deliberately broken release goes back by itself, database included",
  { skip: process.platform !== "linux" },
  async (t) => {
    const w = await install(t, { "0.4.0": { broken: true } });
    assert.equal(await w.update("0.4.0"), 1, "the updater says it failed");
    assert.equal(w.current(), "0.3.0", "the service runs the version that worked");
    assert.deepEqual(w.notes(), ["before the update"], "the database is as it was before");
    assert.ok(
      readdirSync(path.dirname(w.dbFile)).some((name) => name.includes("rolled-back")),
      "what the broken version wrote is kept aside",
    );
    assert.equal(readdirSync(backupsDir(w.home)).length, 1, "the backup was taken");
    const run = readRun(w.home);
    assert.ok(
      run?.phase === "rolledBack" &&
        run.restored &&
        run.answering &&
        /^v0\.4\.0 didn't answer within 2 seconds$/.test(run.reason),
      JSON.stringify(run),
    );
    assert.deepEqual(
      w.systemctl().map((line) => line.replace(/ kinbot\.service$/, "")),
      ["--user restart", "--user stop", "--user start"],
    );
    assert.match(w.log(), /0\.4\.0 failed its check \(didn't answer within 2 seconds\); rolling back/);
  },
);

test(
  "an update that needs another T3 Code waits: nothing is switched, restarted or backed up",
  { skip: process.platform !== "linux" },
  async (t) => {
    const w = await install(t, { "0.4.0": { t3: { min: "0.2.0", before: "0.3.0" } } }, "0.1.14-nightly.20261203.5651");
    assert.equal(await w.update("0.4.0"), 1);
    assert.equal(w.current(), "0.3.0");
    assert.deepEqual(w.systemctl(), []);
    assert.equal(existsSync(backupsDir(w.home)), false);
    const run = readRun(w.home);
    assert.ok(
      run?.phase === "deferred" && run.code === "t3-incompatible" && /T3 Code 0\.2\.0 or newer/.test(run.reason),
      JSON.stringify(run),
    );
    assert.match(w.log(), /Kinbot didn't update to 0\.4\.0: v0\.4\.0 needs T3 Code 0\.2\.0 or newer/);
  },
);

test("a good release switches, passes its check and is kept", { skip: process.platform !== "linux" }, async (t) => {
  const w = await install(t, { "0.4.0": { t3: { min: "0.1.6", before: "0.2.0" } } });
  assert.equal(await w.update("0.4.0"), 0);
  assert.equal(w.current(), "0.4.0");
  assert.equal(readRun(w.home)?.phase, "done");
  assert.deepEqual(
    w.systemctl().map((line) => line.replace(/ kinbot\.service$/, "")),
    ["--user restart"],
  );
  assert.equal(readdirSync(backupsDir(w.home)).length, 1, "the backup stays for a rollback later");
});

test(
  "a second updater is turned away while one is running, and changes nothing",
  { skip: process.platform !== "linux" },
  async (t) => {
    const w = await install(t, { "0.4.0": {} });
    // The updater of another process (this one stands in for it: alive, on this boot) holds the lock.
    writeFileSync(lockFile(w.home), JSON.stringify({ pid: process.pid, boot: bootId(), at: new Date().toISOString() }));
    // The gateway's automatic update started this updater. The holder may be `kinbot rollback`, which writes no run (#85).
    const auto = autoUpdateFile(w.home);
    const pending = { from: "0.3.0", to: "0.4.0", url: "u", at: new Date().toISOString() };
    writeFileSync(auto, JSON.stringify({ auto: true, pending }));
    assert.equal(await w.update("0.4.0"), 1);
    assert.equal(w.current(), "0.3.0");
    assert.deepEqual(w.systemctl(), []);
    assert.equal(readRun(w.home), null, "it didn't touch the other updater's run");
    assert.match(w.log(), /Another update is running/);
    const saved = JSON.parse(readFileSync(auto, "utf8"));
    assert.deepEqual(
      [saved.pending ?? null, saved.skip ?? []],
      [null, []],
      "let go, to be looked at again, never skipped",
    );
  },
);

/** fork (#144): the automatic update's state, in the keys' folder of the test's HOME (made here when the CLI hasn't yet). */
function autoUpdateFile(home: string) {
  const keys = appKeysDir(home, home);
  mkdirSync(keys, { recursive: true, mode: 0o700 });
  return path.join(keys, "auto-update.json");
}

const calls = (w: { systemctl: () => string[] }) => w.systemctl().map((line) => line.replace(/ kinbot\.service$/, ""));

test(
  "rollback --restore-database after an automatic rollback says there is nothing to go back to, and leaves the service running",
  { skip: process.platform !== "linux" },
  async (t) => {
    const w = await install(t, { "0.4.0": { broken: true } });
    await w.update("0.4.0"); // rolled back by itself: `previous` is gone
    const before = calls(w);
    const done = await w.cli("rollback", "--restore-database");
    assert.equal(done.status, 1);
    assert.match(done.said, /no earlier version/);
    assert.deepEqual(calls(w), before, "the service wasn't stopped, so it isn't left stopped");
    assert.deepEqual(w.notes(), ["before the update"]);
  },
);

test(
  "rollback --restore-database puts the version and the database back, with the service stopped only for that",
  { skip: process.platform !== "linux" },
  async (t) => {
    const w = await install(t, { "0.4.0": { t3: { min: "0.1.6", before: "0.2.0" } } });
    assert.equal(await w.update("0.4.0"), 0);
    const db = new DatabaseSync(w.dbFile);
    db.exec("INSERT INTO notes VALUES ('written by 0.2.0')");
    db.close();
    const done = await w.cli("rollback", "--restore-database");
    assert.equal(done.status, 0, done.said);
    assert.equal(w.current(), "0.3.0");
    assert.deepEqual(w.notes(), ["before the update"]);
    assert.ok(
      readdirSync(path.dirname(w.dbFile)).some((name) => name.includes("rolled-back")),
      "what 0.2.0 wrote is kept",
    );
    assert.deepEqual(calls(w), ["--user restart", "--user stop", "--user start"]);
  },
);

// fork (#85): a gateway that ran between the skip and the restart could start an automatic update there, and the gateway that came
// back would count it as failed. The service is stopped before the switch and the skip, and started after them.
test(
  "rollback stops the service before it switches and skips the version it left, and starts it after",
  { skip: process.platform !== "linux" },
  async (t) => {
    const w = await install(t, { "0.4.0": { t3: { min: "0.1.6", before: "0.2.0" } } });
    assert.equal(await w.update("0.4.0"), 0);
    const auto = autoUpdateFile(w.home);
    // An automatic update the gateway had started before it was stopped: the skip lets it go.
    writeFileSync(
      auto,
      JSON.stringify({ auto: true, pending: { from: "0.4.0", to: "0.5.0", url: "u", at: new Date().toISOString() } }),
    );
    const done = await w.cli("rollback");
    assert.equal(done.status, 0, done.said);
    assert.equal(w.current(), "0.3.0");
    assert.deepEqual(calls(w), ["--user restart", "--user stop", "--user start"]);
    const saved = JSON.parse(readFileSync(auto, "utf8"));
    assert.deepEqual([saved.pending ?? null, saved.skip], [null, ["0.4.0"]]);
  },
);

test(
  "a restore that fails starts the service again instead of leaving it stopped, and changes no version",
  { skip: process.platform !== "linux" || process.getuid?.() === 0 },
  async (t) => {
    const w = await install(t, { "0.4.0": { t3: { min: "0.1.6", before: "0.2.0" } } });
    assert.equal(await w.update("0.4.0"), 0);
    chmodSync(latestBackup(w.home)!, 0o000); // the copy can't be read
    const done = await w.cli("rollback", "--restore-database");
    assert.equal(done.status, 1);
    assert.equal(w.current(), "0.4.0", "still on the version it was on");
    assert.deepEqual(calls(w), ["--user restart", "--user stop", "--user start"], "stopped, then started again");
  },
);

test(
  "rollback --restore-database refuses to replace the database under a gateway it can't stop",
  { skip: process.platform !== "linux" },
  async (t) => {
    const w = await install(t, { "0.4.0": { t3: { min: "0.1.6", before: "0.2.0" } } });
    assert.equal(await w.update("0.4.0"), 0);
    rmSync(w.unit); // no service: the gateway that answers was started by hand, in a terminal
    const before = calls(w);
    const done = await w.cli("rollback", "--restore-database");
    assert.equal(done.status, 1, done.said);
    assert.match(done.said, /running on its own/);
    assert.equal(w.current(), "0.4.0");
    assert.deepEqual(calls(w), before);
    assert.deepEqual(w.notes(), ["before the update"], "the database wasn't touched");
  },
);

test(
  "rollback --restore-database restores the copy taken by the version it goes back to, not the newest one there is",
  { skip: process.platform !== "linux" },
  async (t) => {
    const w = await install(t, { "0.4.0": { t3: { min: "0.1.6", before: "0.2.0" } } });
    assert.equal(await w.update("0.4.0"), 0);
    // A newer copy, taken by some other version, holding a different database.
    const other = path.join(backupsDir(w.home), "kinbot-0.9.0-2099-01-01T00-00-00-000Z.db");
    const db = new DatabaseSync(other);
    db.exec("CREATE TABLE notes (text TEXT); INSERT INTO notes VALUES ('from another version')");
    db.close();
    const done = await w.cli("rollback", "--restore-database");
    assert.equal(done.status, 0, done.said);
    assert.deepEqual(w.notes(), ["before the update"], "the copy 0.1.0 took, not the newer one");
  },
);

test(
  "rollback --restore-database with no copy from that version refuses, and stops nothing",
  { skip: process.platform !== "linux" },
  async (t) => {
    const w = await install(t, { "0.4.0": { t3: { min: "0.1.6", before: "0.2.0" } } });
    assert.equal(await w.update("0.4.0"), 0);
    rmSync(latestBackup(w.home)!); // the only copy there was, taken by 0.1.0
    const other = path.join(backupsDir(w.home), "kinbot-0.9.0-2099-01-01T00-00-00-000Z.db");
    new DatabaseSync(other).close();
    const before = calls(w);
    const done = await w.cli("rollback", "--restore-database");
    assert.equal(done.status, 1);
    assert.match(done.said, /no database backup taken by 0\.3\.0/);
    assert.deepEqual(calls(w), before);
    assert.equal(w.current(), "0.4.0");
    assert.ok(!existsSync(lockFile(w.home)), "the lock it took to read the target is let go");
  },
);
