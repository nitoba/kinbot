// What the gateway starts by name while bots are isolated, and the git it runs on a project a bot writes.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { trackedPaths } from "./adopted-bots.mts";
import { binary, findBinary, guardBinaries, lockedFromBots } from "./binaries.mts";
import { findBwrap } from "./isolation.mts";
import { needsSandboxHost } from "./test-platform.mts";

/** A name no system folder has, so `/usr/bin` never answers for it. */
const TOOL = "kinbot-test-tool";

function folders(t: TestContext) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "binaries-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  t.after(() => guardBinaries(undefined));
  return root;
}

function program(dir: string, name: string) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, name), "#!/bin/sh\n");
  chmodSync(path.join(dir, name), 0o755);
  return path.join(dir, name);
}

test("while bots are isolated, a program a bot planted on PATH is passed over for one it can't change", (t) => {
  const root = folders(t);
  const planted = program(path.join(root, ".bun", "bin"), TOOL);
  const locked = program(path.join(root, ".local", "bin"), TOOL);
  const pathEnv = [path.dirname(planted), path.dirname(locked)].join(path.delimiter);
  let isolated = false;
  guardBinaries({ isolated: () => isolated, locked: () => ({ dirs: [path.dirname(locked)], files: [] }) });

  assert.equal(binary(TOOL, { pathEnv }), TOOL, "off: spawn looks it up, as before");
  assert.equal(findBinary(TOOL, { pathEnv }), planted);
  isolated = true;
  assert.equal(binary(TOOL, { pathEnv }), locked);
  // A link the bot planted into the locked folder: the real file runs, never the link, which the bot could swap again.
  rmSync(planted);
  symlinkSync(locked, planted);
  assert.equal(binary(TOOL, { pathEnv }), locked);
  // Only the bot's own is left: refused, with what to do.
  rmSync(planted);
  rmSync(locked);
  program(path.dirname(planted), TOOL);
  assert.throws(() => binary(TOOL, { pathEnv }), /No kinbot-test-tool that a bot can't change was found/);
});

test(
  "a program in a folder only root writes is out of every bot's reach",
  { skip: needsSandboxHost.skip || process.getuid?.() === 0 },
  () => {
    assert.ok(lockedFromBots(realpathSync("/bin/sh"), { dirs: [], files: [] }));
    assert.ok(!lockedFromBots(realpathSync(tmpdir()), { dirs: [], files: [] }));
  },
);

test("the gateway's git never runs the fsmonitor a project's .git/config or ~/.gitconfig names", (t) => {
  const root = folders(t);
  const project = path.join(root, "project");
  mkdirSync(project);
  const env = { ...process.env, HOME: root, GIT_CONFIG_NOSYSTEM: "1" };
  execFileSync("git", ["init", "-q", project], { env });
  writeFileSync(path.join(project, "a.txt"), "a\n");
  execFileSync("git", ["-C", project, "add", "a.txt"], { env });
  const marker = path.join(root, "ran");
  const hook = path.join(root, "hook.sh").replaceAll("\\", "/"); // git reads a backslash in its config as an escape
  writeFileSync(hook, `#!/bin/sh\necho x >> '${marker}'\n`);
  chmodSync(hook, 0o755);
  execFileSync("git", ["-C", project, "config", "core.fsmonitor", hook], { env });
  writeFileSync(path.join(root, ".gitconfig"), `[core]\n\tfsmonitor = ${hook}\n`);

  // Control: the machine's git runs it on `ls-files`.
  execFileSync("git", ["-C", project, "ls-files"], { env });
  assert.ok(existsSync(marker), "this git runs core.fsmonitor; without that the test proves nothing");
  rmSync(marker);

  const previous = process.env.HOME;
  process.env.HOME = root;
  t.after(() => void (process.env.HOME = previous));
  return trackedPaths(project, ["a.txt"]).then((tracked) => {
    assert.deepEqual([...tracked], ["a.txt"]);
    assert.ok(!existsSync(marker), "the project's fsmonitor ran");
  });
});

test("the bwrap written into the wrapper is never one in a folder a bot writes, isolated or not", (t) => {
  const root = folders(t);
  const planted = program(path.join(root, ".bun", "bin"), "bwrap");
  const found = findBwrap(path.dirname(planted));
  assert.notEqual(found, planted);
  assert.ok(found === null || !found.startsWith(root));
});
