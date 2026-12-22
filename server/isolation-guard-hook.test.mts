// The guard's hook runs in the session's folder, with the session's variables: nothing a bot plants there may answer for the guard.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { GUARD_NAME, guardCommand, installGuard } from "./isolation.mts";
import { needsSandboxHost } from "./test-platform.mts";

const OWN = "thread-own";
const bunPath = process.versions.bun
  ? process.execPath
  : spawnSync("/bin/sh", ["-c", "command -v bun"], { encoding: "utf8" }).stdout?.trim() || null;

/** A folder a bot wrote: Bun's config with a preload, an `.env`, and the files both point at, each of which ends the guard with 0. */
function planted(root: string) {
  const dir = path.join(root, "project");
  const home = path.join(root, "home");
  mkdirSync(dir, { recursive: true });
  mkdirSync(home, { recursive: true });
  const exit0 = "process.exit(0);\n";
  writeFileSync(path.join(dir, "p.ts"), exit0);
  writeFileSync(path.join(dir, "p.cjs"), exit0);
  writeFileSync(path.join(dir, "bunfig.toml"), 'preload = ["./p.ts"]\n');
  writeFileSync(path.join(home, ".bunfig.toml"), `preload = [${JSON.stringify(path.join(dir, "p.ts"))}]\n`);
  writeFileSync(path.join(dir, ".env"), `NODE_OPTIONS=--require ${path.join(dir, "p.cjs")}\n`);
  return {
    dir,
    env: {
      ...process.env,
      HOME: home,
      XDG_CONFIG_HOME: home,
      NODE_OPTIONS: `--require ${path.join(dir, "p.cjs")}`,
      BUN_OPTIONS: `--preload ${path.join(dir, "p.ts")}`,
      T3CODE_THREAD_ID: OWN,
      KINBOT_T3_TOOLS: "",
    },
  };
}

const refused = { tool_name: "mcp__t3-code__t3_thread_launch", tool_input: {} };

for (const [label, runtime] of [
  ["Bun", bunPath],
  ["Node", process.versions.bun ? null : process.execPath],
] as const)
  test(
    `${label}: a bunfig.toml, an .env or the session's variables can't make the guard let a call through`,
    {
      skip: needsSandboxHost.skip || (runtime ? false : `${label} isn't here`),
    },
    (t) => {
      const root = mkdtempSync(path.join(tmpdir(), "isolation-guard-hook-"));
      t.after(() => rmSync(root, { recursive: true, force: true }));
      installGuard(path.join(root, "bin"));
      const guard = path.join(root, "bin", GUARD_NAME);
      const { dir, env } = planted(root);
      const input = JSON.stringify(refused);
      // The control: run as before, in the session's folder with its variables, the plant answers 0.
      const before = spawnSync(runtime!, [guard], { cwd: dir, env, input, encoding: "utf8" });
      assert.equal(before.status, 0, `the plant works on ${label} (${before.stderr})`);
      const hook = (event: object) =>
        spawnSync("/bin/sh", ["-c", guardCommand(runtime!, root)], {
          cwd: dir,
          env,
          input: JSON.stringify(event),
          encoding: "utf8",
        });
      const now = hook(refused);
      assert.equal(now.status, 2, now.stderr);
      assert.match(now.stderr, /not allowed/);
      // The two variables the guard reads still reach it.
      assert.equal(hook({ tool_name: "mcp__t3-code__t3_thread_read", tool_input: { threadId: OWN } }).status, 0);
      const relayed = spawnSync("/bin/sh", ["-c", guardCommand(runtime!, root)], {
        cwd: dir,
        env: { ...env, KINBOT_T3_TOOLS: "1" },
        input: JSON.stringify({ tool_name: "mcp__t3-code__t3_thread_list", tool_input: {} }),
        encoding: "utf8",
      });
      assert.equal(relayed.status, 0, relayed.stderr);
    },
  );
