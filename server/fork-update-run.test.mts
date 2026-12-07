// The run file and the backups are acted on by the updater outside the sandbox, so they live where a bot can't write
// and are parsed as untrusted input anyway. Every forged variant below must be ignored (and said so), never acted on.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { isolationPlan } from "./fork-isolation.mts";
import { backupsDir, lockFile, runFile, runtimeDir, versionsDir } from "./fork-update-paths.mts";
import { readRun, writeRun, type UpdateRun } from "./fork-update-run.mts";
import { runtimePaths } from "./release.mts";

const at = "2026-12-07T10:00:00.000Z";
const base = { from: "1.0.0", to: "1.1.0", startedAt: at, at, pid: 4242, boot: "boot-1" };
const backupName = "threebot-1.0.0-2026-12-07T09-59-00-000Z.db";

/** A THREEBOT_HOME with `1.0.0` installed and a database backup, as an update leaves it. */
function install() {
  const home = mkdtempSync(path.join(tmpdir(), "tb-run-"));
  const versions = versionsDir(home);
  mkdirSync(path.join(versions, "1.0.0"), { recursive: true });
  mkdirSync(backupsDir(home), { recursive: true });
  const backup = path.join(backupsDir(home), backupName);
  writeFileSync(backup, "a backup");
  const evil = path.join(home, "bots", "evil");
  mkdirSync(evil, { recursive: true });
  writeFileSync(path.join(evil, "x"), "a bot's file");
  writeFileSync(path.join(evil, "threebot.db"), "a bot's database");
  return { home, versions, previousDir: path.join(versions, "1.0.0"), backup, evil };
}
/** What a bot that could write the run file would put there. */
function forge(home: string, run: Record<string, unknown>) {
  mkdirSync(runtimeDir(home), { recursive: true });
  writeFileSync(runFile(home), JSON.stringify(run));
  const said: string[] = [];
  return { run: readRun(home, (line) => said.push(line)), said };
}
const verifying = (i: ReturnType<typeof install>, extra: Record<string, unknown> = {}) => ({
  ...base,
  phase: "verifying",
  backup: i.backup,
  previousDir: i.previousDir,
  t3: "0.1.14",
  deadline: at,
  ...extra,
});

test("the update's files live in the folder the sandbox makes read-only for bots", () => {
  const home = "/h/.threebot";
  const plan = isolationPlan({
    home: "/h",
    threebotHome: home,
    botsRoot: path.join(home, "bots"),
    vaultFile: path.join(home, "vault.enc"),
    vaultKeyFile: path.join(home, ".vault-key"),
  });
  assert.ok(plan.readOnlyDirs.includes(runtimeDir(home)), "runtime/ is read-only inside the wrapper");
  assert.ok(
    plan.hideDirs.includes(path.dirname(backupsDir(home))),
    "and the database copies in it read as empty: a bot has no use for them",
  );
  for (const file of [runFile(home), lockFile(home), backupsDir(home), versionsDir(home)])
    assert.ok(file.startsWith(runtimeDir(home) + path.sep), `${file} is inside it`);
  assert.equal(versionsDir(home), runtimePaths(home).versions, "the same versions folder release.mts installs into");
});

test("every phase of a run reads back as it was written", () => {
  const i = install();
  const runs: UpdateRun[] = [
    { ...base, phase: "checking" },
    { ...base, phase: "downloading" },
    { ...base, phase: "backingUp" },
    { ...base, phase: "switching", backup: i.backup, previousDir: i.previousDir, t3: "0.1.14" },
    { ...base, phase: "switching", backup: null, previousDir: null, t3: null },
    verifying(i) as UpdateRun,
    {
      ...base,
      phase: "rollingBack",
      backup: i.backup,
      previousDir: i.previousDir,
      t3: null,
      reason: "v1.1.0 didn't answer",
      restored: false,
    },
    { ...base, phase: "done", note: "Installed 1.1.0." },
    { ...base, phase: "rolledBack", t3: "0.1.14", reason: "v1.1.0 didn't answer", restored: true, answering: true },
    { ...base, phase: "deferred", reason: "T3 Code is down", code: "t3-down", t3: null },
  ];
  for (const run of runs) {
    writeRun(i.home, run);
    assert.deepEqual(readRun(i.home), run, run.phase);
  }
});

test("a run whose backup is gone is still read: the restore says so, and the update finishes without it", () => {
  const i = install();
  const gone = path.join(backupsDir(i.home), "threebot-1.0.0-2026-12-06T09-59-00-000Z.db");
  assert.equal(forge(i.home, verifying(i, { backup: gone })).run?.phase, "verifying");
});

test("a forged `from` or `to` that isn't a version is ignored, whatever it points at", () => {
  const i = install();
  for (const bad of [
    "../../bots/evil/x",
    "../evil",
    "1.0.0/../../bots/evil",
    "1.0",
    "v1.0.0",
    "1.0.0 ",
    "..",
    "1.0.0-../x",
    "",
    7,
    null,
  ]) {
    for (const key of ["from", "to"] as const) {
      const { run, said } = forge(i.home, { ...verifying(i), [key]: bad });
      assert.equal(run, null, `${key}: ${JSON.stringify(bad)}`);
      assert.match(said.join("\n"), /ignoring the update run/i);
    }
  }
});

test("a forged previousDir that isn't the version it came from is ignored", () => {
  const i = install();
  mkdirSync(path.join(i.versions, "0.9.0"));
  const outsideLink = path.join(i.versions, "9.9.9");
  symlinkSync(i.evil, outsideLink);
  const linkedIn = path.join(i.home, "somewhere");
  symlinkSync(i.versions, linkedIn);
  for (const previousDir of [
    i.evil, // a bot's folder
    `${i.versions}/../../bots/evil`, // a way out of versions/, `..` and all
    `${i.versions}/1.0.0/../../../bots/evil`,
    path.join(i.versions, "0.9.0"), // inside versions/, but not the version the update started from
    path.join(i.versions, "1.0.0", "server"), // inside a version, not the version
    outsideLink, // a link in versions/ that leads out of it
    "/etc",
    "relative/1.0.0",
    path.join(i.versions, "1.0.1"), // not there
    42,
  ]) {
    const { run, said } = forge(
      i.home,
      verifying(i, { previousDir, ...(previousDir === outsideLink ? { from: "9.9.9", backup: null } : {}) }),
    );
    assert.equal(run, null, String(previousDir));
    assert.match(said.join("\n"), /previousDir/);
  }
  // …and a link to versions/ from elsewhere is only another way to spell it.
  assert.equal(forge(i.home, verifying(i, { previousDir: path.join(linkedIn, "1.0.0") })).run?.phase, "verifying");
});

test("a forged backup that isn't a backup this install made is ignored", () => {
  const i = install();
  const outside = path.join(i.evil, "threebot.db");
  const linked = path.join(backupsDir(i.home), "threebot-1.0.0-2026-12-07T09-58-00-000Z.db");
  symlinkSync(outside, linked);
  const linkedDir = path.join(i.home, "backups-elsewhere");
  symlinkSync(i.evil, linkedDir);
  for (const backup of [
    outside, // a bot's database
    "/etc/passwd",
    `${backupsDir(i.home)}/../../../bots/evil/threebot.db`, // up and out, `..` and all
    `${backupsDir(i.home)}/../${backupName}`, // beside the folder, not in it
    path.join(backupsDir(i.home), "threebot-zzz.db"), // a name no backup has
    path.join(backupsDir(i.home), `${backupName}.partial`),
    path.join(backupsDir(i.home), "threebot-9.9.9-2026-12-07T09-59-00-000Z.db"), // taken by another version than the update's
    linked, // right name, in the folder, but a link to a bot's file
    path.join(linkedDir, backupName), // through a link to a bot's folder
    "threebot.db",
    42,
  ]) {
    const { run, said } = forge(i.home, verifying(i, { backup }));
    assert.equal(run, null, String(backup));
    assert.match(said.join("\n"), /backup/);
  }
});

test("a file that isn't a whole, well-formed run is ignored", () => {
  const i = install();
  const good = verifying(i);
  const without = (key: string) => Object.fromEntries(Object.entries(good).filter(([k]) => k !== key));
  for (const run of [
    { ...good, phase: "exploding" },
    { ...good, pid: -1 },
    { ...good, pid: 1.5 },
    { ...good, pid: "42" },
    { ...good, at: "yesterday" },
    { ...good, startedAt: 0 },
    { ...good, deadline: "soon" },
    { ...good, boot: "" },
    { ...good, boot: 7 },
    without("backup"),
    without("previousDir"),
    without("deadline"),
    { ...base, phase: "rolledBack", t3: null, reason: 5, restored: true, answering: true },
    { ...base, phase: "rolledBack", t3: null, reason: "x", restored: "yes", answering: true },
    { ...base, phase: "deferred", reason: "x", code: "whatever", t3: null },
    ["not", "a", "run"],
    "text",
    null,
  ])
    assert.equal(forge(i.home, run as never).run, null, JSON.stringify(run));
  writeFileSync(runFile(i.home), "{ not json");
  assert.equal(
    readRun(i.home, () => {}),
    null,
  );
});

test("a run file that is a link is never read", () => {
  const i = install();
  const elsewhere = path.join(i.evil, "run.json");
  writeFileSync(elsewhere, JSON.stringify({ ...base, phase: "checking" }));
  mkdirSync(runtimeDir(i.home), { recursive: true });
  symlinkSync(elsewhere, runFile(i.home));
  assert.equal(
    readRun(i.home, () => {}),
    null,
  );
});

test("a run that is ignored is said once, not every minute", () => {
  const i = install();
  const said: string[] = [];
  const log = (line: string) => void said.push(line);
  mkdirSync(runtimeDir(i.home), { recursive: true });
  writeFileSync(runFile(i.home), JSON.stringify({ ...verifying(i), from: "../x" }));
  for (let n = 0; n < 5; n++) readRun(i.home, log);
  assert.equal(said.length, 1);
});
