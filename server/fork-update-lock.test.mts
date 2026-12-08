// One updater at a time: an O_EXCL lockfile that names its holder by pid and boot, so a dead holder (killed, or gone with a
// reboot that gave its pid to someone else) never blocks the next one, and a live one always does.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { acquireUpdateLock, UpdateBusy } from "./fork-update-lock.mts";
import { lockFile, runtimeDir } from "./fork-update-paths.mts";
import { processStart, psStart } from "./fork-update-run.mts";

const home = () => mkdtempSync(path.join(tmpdir(), "tb-lock-"));
const holder = (h: string, content: string, ageMs = 0) => {
  mkdirSync(runtimeDir(h), { recursive: true });
  writeFileSync(lockFile(h), content);
  const when = new Date(Date.now() - ageMs);
  utimesSync(lockFile(h), when, when);
};

test("the lock is held by one updater at a time, and free again once it lets go", () => {
  const h = home();
  const first = acquireUpdateLock(h, { pid: 11, boot: "b1", alive: () => true });
  assert.deepEqual(JSON.parse(readFileSync(lockFile(h), "utf8")).pid, 11);
  assert.throws(() => acquireUpdateLock(h, { pid: 12, boot: "b1", alive: () => true }), UpdateBusy);
  first.release();
  assert.equal(existsSync(lockFile(h)), false);
  acquireUpdateLock(h, { pid: 12, boot: "b1", alive: () => true }).release();
});

test("a holder that is gone doesn't hold it: its pid is dead, or a reboot gave the pid to another process", () => {
  const h = home();
  holder(h, JSON.stringify({ pid: 11, boot: "b1", at: new Date().toISOString() }));
  acquireUpdateLock(h, { pid: 12, boot: "b1", alive: (pid) => pid !== 11 }).release();
  holder(h, JSON.stringify({ pid: 11, boot: "b1", at: new Date().toISOString() }));
  // Same pid, and it answers, but it is a pid from the boot before this one.
  acquireUpdateLock(h, { pid: 12, boot: "b2", alive: () => true }).release();
  assert.throws(() => {
    holder(h, JSON.stringify({ pid: 11, boot: "b2", at: new Date().toISOString() }));
    acquireUpdateLock(h, { pid: 12, boot: "b2", alive: () => true });
  }, UpdateBusy);
});

test("a lock that isn't readable is busy while it is new (its holder is still writing it) and free once it is old", () => {
  const h = home();
  holder(h, "");
  assert.throws(() => acquireUpdateLock(h, { pid: 12, boot: "b1", alive: () => true }), UpdateBusy);
  holder(h, "{ not json", 60_000);
  acquireUpdateLock(h, { pid: 12, boot: "b1", alive: () => true }).release();
});

test("letting go never removes a lock another updater took over", () => {
  const h = home();
  const first = acquireUpdateLock(h, { pid: 11, boot: "b1", alive: () => true });
  const second = acquireUpdateLock(h, { pid: 12, boot: "b1", alive: (pid) => pid !== 11 }); // the first one was thought dead
  first.release();
  assert.ok(existsSync(lockFile(h)), "the second still holds it");
  second.release();
  assert.equal(existsSync(lockFile(h)), false);
});

test("updaters that start at the same moment: exactly one gets the lock", async () => {
  const h = home();
  const here = path.dirname(fileURLToPath(import.meta.url));
  // A real process each: written to a file, since `-e` and its flags differ between Node and Bun.
  const script = path.join(home(), "contender.mjs");
  writeFileSync(
    script,
    `import { acquireUpdateLock } from ${JSON.stringify(path.join(here, "fork-update-lock.mts"))};
try { acquireUpdateLock(process.argv[2]); console.log("won"); setTimeout(() => {}, 1500); }
catch (error) { console.log(error.name); }
`,
  );
  const results = await Promise.all(
    Array.from(
      { length: 8 },
      () =>
        new Promise<string>((resolve) => {
          const child = spawn(process.execPath, [script, h], { stdio: ["ignore", "pipe", "inherit"] });
          let out = "";
          child.stdout.on("data", (chunk) => (out += chunk));
          // The winner keeps the lock for the whole test; the others answer at once.
          child.on("spawn", () => setTimeout(() => child.kill(), 2500));
          child.on("close", () => resolve(out.trim()));
        }),
    ),
  );
  assert.equal(results.filter((r) => r === "won").length, 1, results.join(","));
  assert.equal(results.filter((r) => r === "UpdateBusy").length, 7, results.join(","));
});

// fork (#85): a lock whose pid was given out again, to a process that answers, would turn every later update away forever.
const alive = () => true;
test("a holder whose pid now belongs to a process that started at another time doesn't hold it", () => {
  const h = home();
  acquireUpdateLock(h, { pid: 11, boot: "b1", alive, startOf: () => "t1" });
  assert.equal(JSON.parse(readFileSync(lockFile(h), "utf8")).start, "t1");
  assert.throws(
    () => acquireUpdateLock(h, { pid: 12, boot: "b1", alive, startOf: () => "t1" }),
    UpdateBusy,
    "the same process",
  );
  assert.throws(
    () => acquireUpdateLock(h, { pid: 12, boot: "b1", alive, startOf: () => null }),
    UpdateBusy,
    "can't tell: believed",
  );
  acquireUpdateLock(h, { pid: 12, boot: "b1", alive, startOf: (pid) => (pid === 11 ? "t2" : "t9") }).release();
  // A lock written before the start time was: a live pid still holds it.
  holder(h, JSON.stringify({ pid: 11, boot: "b1", at: new Date().toISOString() }));
  assert.throws(() => acquireUpdateLock(h, { pid: 12, boot: "b1", alive, startOf: () => "t2" }), UpdateBusy);
});

test("this process's start time is what the system says, and the same each time it is asked", (t) => {
  const own = processStart(process.pid);
  if (own === null) return t.skip("this system can't tell");
  assert.equal(processStart(process.pid), own);
  assert.equal(processStart(-1), null);
});

// fork (#85): BSD ps writes `lstart` in the caller's locale and time zone. The launchd gateway (no LANG) and a `kinbot rollback` from
// Terminal (pt_BR, a local TZ) read two dates for one live process, and the second took the first one's lock.
test("a process's start time is the same whatever locale and time zone ask for it", (t) => {
  const sp = psStart(process.pid, {
    ...process.env,
    LANG: "pt_BR.UTF-8",
    LC_ALL: "pt_BR.UTF-8",
    TZ: "America/Sao_Paulo",
  });
  if (sp === null) return t.skip("no ps here");
  assert.equal(psStart(process.pid, { ...process.env, LANG: "", LC_ALL: "", TZ: "Asia/Tokyo" }), sp);
  assert.equal(psStart(process.pid, { PATH: process.env.PATH }), sp);
  assert.match(sp, /^ps-utc:/);
});

test("a holder whose start time was read another way (an older version) is believed while its pid lives", () => {
  const h = home();
  holder(
    h,
    JSON.stringify({ pid: 11, boot: "b1", start: "ps:Mon Dec  8 07:11:12 2026", at: new Date().toISOString() }),
  );
  assert.throws(
    () =>
      acquireUpdateLock(h, {
        pid: 12,
        boot: "b1",
        alive: () => true,
        startOf: () => "ps-utc:Mon Dec  8 10:11:12 2026",
      }),
    UpdateBusy,
  );
});
