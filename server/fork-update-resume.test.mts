// A version that crash-loops after a reboot never gets its gateway up to look for a stuck update, so the CLI's `serve` looks
// first, and starts the same updater the gateway would. Both go through startResume.
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { startResume } from "./fork-update-resume.mts";
import { versionsDir } from "./fork-update-paths.mts";
import { writeRun, type UpdateRun } from "./fork-update-run.mts";

const at = new Date().toISOString();
const verifying = (pid: number, extra: Partial<UpdateRun> = {}) =>
  ({
    phase: "verifying",
    from: "1.0.0",
    to: "1.1.0",
    startedAt: at,
    at,
    pid,
    boot: "boot-1",
    backup: null,
    previousDir: null,
    t3: null,
    deadline: at,
    ...extra,
  }) as UpdateRun;

function setup() {
  const home = mkdtempSync(path.join(tmpdir(), "tb-resume-"));
  const older = path.join(versionsDir(home), "1.0.0", "server", "cli.mjs");
  mkdirSync(path.dirname(older), { recursive: true });
  writeFileSync(older, "// the old CLI");
  const started: { version: string; options: { resume: true; cli?: string } }[] = [];
  const start = (version: string, options: { resume: true; cli?: string }) => {
    started.push({ version, options });
    return {} as ChildProcess;
  };
  const said: string[] = [];
  return { home, older, started, start, log: (line: string) => void said.push(line), said };
}
const sameBoot = { boot: () => "boot-1" };

test("an update nobody is finishing is finished by the CLI of the version it started from", () => {
  const s = setup();
  writeRun(s.home, verifying(0)); // its updater let go of it
  startResume({ home: s.home, version: "1.1.0", start: s.start, log: s.log, check: sameBoot });
  assert.deepEqual(s.started, [{ version: "1.1.0", options: { resume: true, cli: s.older } }]);
});

test("the version that started the update finishes it with its own CLI", () => {
  const s = setup();
  writeRun(s.home, verifying(0));
  startResume({ home: s.home, version: "1.0.0", start: s.start, log: s.log, check: sameBoot });
  assert.deepEqual(s.started, [{ version: "1.1.0", options: { resume: true } }]);
});

test("after a reboot the run is stuck even though its pid answers", () => {
  const s = setup();
  writeRun(s.home, verifying(process.pid));
  assert.equal(
    startResume({ home: s.home, version: "1.1.0", start: s.start, log: s.log, check: { boot: () => "boot-2" } }) !==
      null,
    true,
  );
  assert.equal(s.started.length, 1);
});

test("an update that is still being worked on, or none at all, starts nothing", () => {
  const s = setup();
  assert.equal(startResume({ home: s.home, version: "1.1.0", start: s.start, log: s.log }), null);
  writeRun(s.home, verifying(process.pid, { boot: "boot-1" }));
  assert.equal(startResume({ home: s.home, version: "1.1.0", start: s.start, log: s.log, check: sameBoot }), null);
  writeRun(s.home, { phase: "done", from: "1.0.0", to: "1.1.0", startedAt: at, at, pid: 0, boot: "boot-1" });
  assert.equal(startResume({ home: s.home, version: "1.1.0", start: s.start, log: s.log, check: sameBoot }), null);
  assert.deepEqual(s.started, []);
});

test("a forged run never starts an updater, nor runs the file its `from` points at", () => {
  const s = setup();
  mkdirSync(path.join(s.home, "runtime"), { recursive: true });
  writeFileSync(
    path.join(s.home, "runtime", "update-run.json"),
    JSON.stringify({ ...verifying(0), from: "../../bots/evil" }),
  );
  assert.equal(startResume({ home: s.home, version: "1.1.0", start: s.start, log: s.log, check: sameBoot }), null);
  assert.deepEqual(s.started, []);
  assert.match(s.said.join("\n"), /Ignoring the update run/);
});

test("the CLI looks for a stuck update before it starts the gateway", () => {
  const source = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "cli.mts"), "utf8");
  const serve = source.slice(
    source.indexOf("async function serve()"),
    source.indexOf("The default profile's T3 token"),
  );
  assert.ok(serve.includes("startResume("), "serve() calls startResume");
  assert.ok(
    serve.indexOf("startResume(") < serve.indexOf('import("./gateway.mts")'),
    "and does it before the gateway is imported",
  );
});
