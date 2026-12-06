// fork: the gateway repairs threebot-serve.cmd after the Windows bundle swapped its runtime (BUN.md slice 6).
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { repairWindowsRunner } from "./fork-windows-runner.mts";
import { serviceSpec, windowsRunnerPath, windowsRunnerScript } from "./service.mts";

/** An install whose runtime folder holds `exe`, and the specs a runner for node.exe or bun.exe would have. */
function install(t: TestContext, exe: "node.exe" | "bun.exe") {
  const root = mkdtempSync(path.join(tmpdir(), "fork-windows-runner-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const runtime = path.join(root, "Threebot", "runtime");
  mkdirSync(home, { recursive: true });
  mkdirSync(runtime, { recursive: true });
  writeFileSync(path.join(runtime, exe), "");
  const cli = path.join(root, "Threebot", "app", "server", "cli.mjs");
  const specFor = (name: "node" | "bun") =>
    serviceSpec({ runtime: name, bin: path.join(runtime, `${name}.exe`), cli, home, pathEnv: "" });
  return { home, specFor };
}

test("a runner naming a runtime the bundle no longer has is rewritten for the one running", (t) => {
  const { specFor } = install(t, "bun.exe");
  const runner = windowsRunnerPath(specFor("node"));
  writeFileSync(runner, windowsRunnerScript(specFor("node")));
  assert.equal(
    repairWindowsRunner(() => specFor("bun"), "win32"),
    runner,
  );
  assert.equal(readFileSync(runner, "utf8"), windowsRunnerScript(specFor("bun")));
});

test("a runner whose runtime still exists is left exactly as it is", (t) => {
  const { specFor } = install(t, "node.exe");
  const runner = windowsRunnerPath(specFor("node"));
  const written = windowsRunnerScript(specFor("node")).replace("serve >>", "serve  >>");
  writeFileSync(runner, written);
  assert.equal(
    repairWindowsRunner(() => specFor("bun"), "win32"),
    undefined,
  );
  assert.equal(readFileSync(runner, "utf8"), written);
});

test("no runner means none is created", (t) => {
  const { specFor } = install(t, "bun.exe");
  assert.equal(
    repairWindowsRunner(() => specFor("bun"), "win32"),
    undefined,
  );
  assert.equal(existsSync(windowsRunnerPath(specFor("bun"))), false);
});

test("a runner that names no executable is not guessed at", (t) => {
  const { specFor } = install(t, "bun.exe");
  const runner = windowsRunnerPath(specFor("bun"));
  writeFileSync(runner, "@echo off\r\nrem hand-written\r\n");
  assert.equal(
    repairWindowsRunner(() => specFor("bun"), "win32"),
    undefined,
  );
  assert.equal(readFileSync(runner, "utf8"), "@echo off\r\nrem hand-written\r\n");
});

const notOnWindows = () => assert.fail("the spec is only built on Windows");

test("only Windows has a runner: elsewhere nothing is read, built or written", (t) => {
  const { specFor } = install(t, "bun.exe");
  const runner = windowsRunnerPath(specFor("node"));
  writeFileSync(runner, windowsRunnerScript(specFor("node")));
  assert.equal(repairWindowsRunner(notOnWindows, "linux"), undefined);
  assert.equal(readFileSync(runner, "utf8"), windowsRunnerScript(specFor("node")));
});
