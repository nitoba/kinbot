import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { currentRuntime, requestedRuntime, runtimeArgs, stableRuntime } from "./fork-runtime.mts";

const symlinks = { skip: process.platform === "win32" && "symlinks need a privilege on Windows" };

function sandbox() {
  const dir = mkdtempSync(path.join(tmpdir(), "kb-runtime-"));
  const binary = (...parts: string[]) => {
    const file = path.join(dir, ...parts);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "#!/bin/sh\n");
    chmodSync(file, 0o755);
    return file;
  };
  const link = (target: string, ...parts: string[]) => {
    const file = path.join(dir, ...parts);
    mkdirSync(path.dirname(file), { recursive: true });
    symlinkSync(target, file);
    return file;
  };
  return { dir, binary, link, join: (...dirs: string[]) => dirs.join(path.delimiter) };
}

test("a runtime is named by --runtime, then KINBOT_RUNTIME, and nothing asks for Node by default", () => {
  assert.equal(requestedRuntime(undefined, {}), undefined);
  assert.equal(requestedRuntime(undefined, { KINBOT_RUNTIME: "" }), undefined);
  assert.equal(requestedRuntime(undefined, { KINBOT_RUNTIME: "bun" }), "bun");
  assert.equal(requestedRuntime("node", { KINBOT_RUNTIME: "bun" }), "node");
  assert.equal(requestedRuntime(" Bun ", {}), "bun");
});

test("an unknown runtime is refused, naming the value and where it came from", () => {
  assert.throws(() => requestedRuntime("deno", {}), /Unknown runtime "deno" in --runtime\. Use node or bun\./);
  assert.throws(
    () => requestedRuntime(undefined, { KINBOT_RUNTIME: "nodejs" }),
    /Unknown runtime "nodejs" in KINBOT_RUNTIME/,
  );
  assert.throws(() => requestedRuntime("", {}), /Unknown runtime/);
  assert.throws(() => requestedRuntime(true, {}), /--runtime needs a value: node or bun/);
  assert.throws(() => requestedRuntime(false, {}), /--runtime needs a value/);
});

test("the running runtime is told apart by process.versions.bun", () => {
  assert.equal(currentRuntime({ bun: "1.4.5" }), "bun");
  assert.equal(currentRuntime({}), "node");
});

test("Bun gets --no-env-file, so it reads the same .env as Node (the CLI's own); Node gets nothing", () => {
  assert.deepEqual(runtimeArgs("node"), []);
  assert.deepEqual(runtimeArgs("bun"), ["--no-env-file"]);
});

test("the running runtime is written as its PATH entry, not the versioned folder", symlinks, () => {
  const s = sandbox();
  const versioned = s.binary("Cellar", "bun", "1.4.5", "bin", "bun");
  const entry = s.link(versioned, "bin", "bun");
  const pathEnv = s.join("/nowhere", path.join(s.dir, "bin"));
  assert.equal(stableRuntime("bun", { execPath: versioned, pathEnv, current: "bun" }), entry);
  assert.equal(stableRuntime("bun", { execPath: versioned, pathEnv: "/nowhere", current: "bun" }), versioned);
});

test("Bun is found on PATH when Node runs the CLI, and Node when Bun does", () => {
  const s = sandbox();
  const node = s.binary("node-install", "bin", "node");
  const bun = s.binary("bun-install", "bin", "bun");
  const pathEnv = s.join(path.dirname(node), path.dirname(bun));
  assert.equal(stableRuntime("bun", { execPath: node, pathEnv, current: "node" }), bun);
  assert.equal(stableRuntime("node", { execPath: bun, pathEnv, current: "bun" }), node);
});

test("a `node` that is only Bun's temporary link to itself is not a Node", symlinks, () => {
  const s = sandbox();
  const bun = s.binary("bun-install", "bin", "bun");
  const temporary = s.link(bun, "bun-node-abc", "node");
  const node = s.binary("node-install", "bin", "node");
  const only = s.join(path.dirname(temporary));
  assert.throws(() => stableRuntime("node", { execPath: bun, pathEnv: only, current: "bun" }), /Couldn't find node/);
  const both = s.join(path.dirname(temporary), path.dirname(node));
  assert.equal(stableRuntime("node", { execPath: bun, pathEnv: both, current: "bun" }), node);
});

test("Bun falls back to its own install folder, and a missing Bun is an error, never Node", () => {
  const s = sandbox();
  const node = s.binary("node-install", "bin", "node");
  const installed = s.binary("bun-home", "bin", process.platform === "win32" ? "bun.exe" : "bun");
  const bunInstall = path.join(s.dir, "bun-home");
  assert.equal(stableRuntime("bun", { execPath: node, pathEnv: "/nowhere", current: "node", bunInstall }), installed);
  assert.throws(
    () =>
      stableRuntime("bun", {
        execPath: node,
        pathEnv: path.dirname(node),
        current: "node",
        bunInstall: path.join(s.dir, "none"),
      }),
    /Couldn't find bun on PATH or in ~\/\.bun\/bin\. Install it from https:\/\/bun\.sh, or use --runtime node\./,
  );
});
