import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";

import path from "node:path";
import { test } from "node:test";
import { currentRuntime } from "./fork-runtime.mts";
import { updaterCommand } from "./fork-updater.mts";
import { testDir } from "./fork-testdirs.mts"; // fork (#84): removed when the tests end

const cli = "/home/me/.threebot/runtime/current/server/cli.mjs";
const env = { PATH: "/usr/bin:/bin", HOME: "/home/me", THREEBOT_HOME: "/home/me/.threebot", OTHER: "no" };

test("on Node the updater is started exactly as it always was", () => {
  const node = { cli, env, execPath: "/usr/bin/node", runtime: "node" } as const;
  assert.deepEqual(updaterCommand("0.2.0", { ...node, platform: "linux" }), [
    "systemd-run",
    "--user",
    "--collect",
    "--quiet",
    "--setenv=PATH=/usr/bin:/bin",
    "--setenv=HOME=/home/me",
    "--setenv=THREEBOT_HOME=/home/me/.threebot",
    "/usr/bin/node",
    cli,
    "update",
    "--yes",
    "0.2.0",
  ]);
  for (const platform of ["darwin", "win32"] as const) {
    assert.deepEqual(updaterCommand("0.2.0", { ...node, platform, preview: true }), [
      "/usr/bin/node",
      cli,
      "update",
      "--yes",
      "--preview",
      "0.2.0",
    ]);
  }
});

test("on Bun the updater is the running bun, with --no-env-file, and goes through systemd-run on Linux like Node", () => {
  const bun = { cli, env, execPath: "/home/me/.bun/bin/bun", runtime: "bun" } as const;
  assert.deepEqual(updaterCommand("0.2.0", { ...bun, platform: "darwin" }), [
    "/home/me/.bun/bin/bun",
    "--no-env-file",
    cli,
    "update",
    "--yes",
    "0.2.0",
  ]);
  const linux = updaterCommand("0.2.0", { ...bun, platform: "linux" });
  assert.deepEqual(linux.slice(0, 4), ["systemd-run", "--user", "--collect", "--quiet"]);
  assert.deepEqual(linux.slice(-6), ["/home/me/.bun/bin/bun", "--no-env-file", cli, "update", "--yes", "0.2.0"]);
});

test("the updater runs the CLI on the runtime that started it, and not in the .env files of the folder it starts in", () => {
  const dir = testDir("kb-updater-");
  const fake = path.join(dir, "cli.mjs");
  writeFileSync(
    fake,
    `console.log(JSON.stringify({ runtime: process.versions.bun ? "bun" : "node", stray: process.env.KB_STRAY ?? null, argv: process.argv.slice(2) }));\n`,
  );
  writeFileSync(path.join(dir, ".env.local"), "KB_STRAY=read\n");
  const [command, ...args] = updaterCommand("0.2.0", { cli: fake, platform: "darwin" });
  assert.equal(command, process.execPath);
  const ran = spawnSync(command, args, { cwd: dir, encoding: "utf8" });
  assert.equal(ran.status, 0, ran.stderr);
  assert.deepEqual(JSON.parse(ran.stdout), {
    runtime: currentRuntime(),
    stray: null,
    argv: ["update", "--yes", "0.2.0"],
  });
});
