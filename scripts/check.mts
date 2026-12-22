#!/usr/bin/env node
// The full gate: web tests and build (which type-checks the app, service worker and build config), the
// web tests, server and scripts type-checks, server tests, fixture checks, the usage-stats collector, and asset and release-notes checks. Any non-zero exit
// fails it.
//
// Every type check is `bun check` (tsc's errors, all CPU cores). Kinbot used tsrs, which follows
// TypeScript 7.1 and misses some errors in destructured parameters with a `= {}` default
// (https://github.com/microsoft/TypeScript/issues/64431). Keep annotating such parameters' types.
import { spawn, spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
// No single test takes more than a few seconds, so one that runs for 2 minutes is hung: fail it.
const TEST_TIMEOUT_MS = 120000;
// A file that never gets to its tests, or that leaves something running after them (a server a failed hook never stopped), is
// ended, named, after a few minutes (test-file-limit.mts). Not `--test-force-exit`: it drops, in silence, the tests that come after
// an `await` at the top of a file.
// Node 22 takes `--test-timeout` as a whole file's limit too, and ends a file of slow tests that all pass: there it sits past the
// file's own limit (5 minutes), which names the file. Node 24 and Bun still time each test.
const NODE_TEST_TIMEOUT_MS = Number(process.versions.node.split(".")[0]) < 24 ? 6 * 60_000 : TEST_TIMEOUT_MS;
const TEST_TIMEOUT = [
  `--test-timeout=${NODE_TEST_TIMEOUT_MS}`,
  `--import=${pathToFileURL(path.join(root, "scripts", "test-file-limit.mts")).href}`,
];
// What those can't catch (a runner that hangs): a step past this is killed, with
// everything it started, and named. The longest step, the fixture tests on CI, takes about 6 minutes.
const STEP_LIMIT_MS = 30 * 60_000;
// A test whose code loops while allocating (say, a render loop under a test DOM) grows until the host
// runs out of memory, long before the timeout above. Cap each Node heap so it fails fast instead
// (2026-12-07: one such run took a NAS to a 17 GB OOM). Keeps any NODE_OPTIONS already set.
const HEAP_CAP = "--max-old-space-size=4096";
if (!(process.env.NODE_OPTIONS ?? "").includes("--max-old-space-size")) {
  process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ""} ${HEAP_CAP}`.trim();
}
const run = async (command: string, args: string[], cwd = root) => {
  // Bun runs the package scripts; it ships a real executable on every platform, so no shim. Its own process group, so a
  // step that hangs is killed whole.
  const child = spawn(command, args, { cwd, stdio: "inherit", detached: process.platform !== "win32" });
  let hung = false;
  const limit = setTimeout(() => {
    hung = true;
    const line = [command, ...args].join(" ");
    const step = line.length > 160 ? `${line.slice(0, 160)}…` : line;
    console.error(
      `\nHung: \`${step}\` (in ${path.relative(root, cwd) || "."}) ran past ${STEP_LIMIT_MS / 60_000} minutes; killed.`,
    );
    if (process.platform === "win32")
      spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
    else
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {} // it ended on its own meanwhile
  }, STEP_LIMIT_MS);
  // Ctrl-C reaches only this process now that the step has its own group: pass it on.
  const stop = (signal: NodeJS.Signals) => {
    try {
      process.kill(process.platform === "win32" ? child.pid! : -child.pid!, signal);
    } catch {}
    process.exit(130);
  };
  process.once("SIGINT", stop).once("SIGTERM", stop);
  const status = await new Promise<number | null>((resolve) => child.once("close", (code) => resolve(code)));
  clearTimeout(limit);
  process.off("SIGINT", stop).off("SIGTERM", stop);
  if (hung) process.exit(124);
  if (status !== 0) process.exit(status ?? 1);
};
// CI runs the gate in parts on parallel jobs; with no part given, everything runs here in order.
//   node scripts/check.mts [web-tests | server | fixture | rest | bun][:<index>/<total>]
// An index and a total take every total-th test file, so a part too long for one job runs in several (not `fixture` or `rest`).
// Bun is the runtime Kinbot runs on (docs/design/BUN.md, slice 7), and the gate is still Node's: `web-tests`, `server`,
// `rest` and `fixture` run on Node until Bun is stable, so `--runtime node` keeps working. `bun` is the server and fixture tests again
// under `bun test` (slice 3), part of `all`: merges are gated on the local check, so either breaking shows there.
const [part = "all", shard] = (process.argv[2] ?? "all").split(":");
const SHARDED = ["web-tests", "server", "bun"];
if (
  !["all", "fixture", "rest", ...SHARDED].includes(part) ||
  (shard && !(SHARDED.includes(part) && /^\d+\/\d+$/.test(shard)))
) {
  console.error(`Unknown part ${process.argv[2]}. Use web-tests[:i/n], server[:i/n], bun[:i/n], fixture or rest.`);
  process.exit(2);
}
/** This job's share of `files`. */
const mine = (files: string[]) => {
  if (!shard) return files;
  const [index, total] = shard.split("/").map(Number);
  return files.filter((_, at) => (at % total!) + 1 === index);
};
const runs = (name: string) => part === "all" || part === name;
// Every test in scripts/ (the fixture's, the sandbox's, the local PWA's) but the two `rest` runs: a list kept by hand left new ones out,
// and they broke unseen.
const scriptTests = readdirSync(path.join(root, "scripts"))
  .filter((name) => name.endsWith(".test.mts") && !["verify-assets.test.mts", "release-notes.test.mts"].includes(name))
  .map((name) => `scripts/${name}`);

if (runs("web-tests")) {
  const files = readdirSync(path.join(root, "web", "tests"))
    .filter((name) => name.endsWith(".test.mts"))
    .map((name) => `tests/${name}`);
  await run("node", ["--test", "--test-concurrency=1", ...TEST_TIMEOUT, ...mine(files)], path.join(root, "web"));
}
if (runs("rest")) {
  await run("bun", ["run", "build"], path.join(root, "web"));
  await run("bun", ["run", "typecheck:tests"], path.join(root, "web"));
  await run("bun", ["run", "typecheck"], path.join(root, "server"));
}
const serverTests = readdirSync(path.join(root, "server")).filter((name) => name.endsWith(".test.mts"));
if (runs("server")) await run("node", ["--test", ...TEST_TIMEOUT, ...mine(serverTests)], path.join(root, "server"));
if (runs("fixture")) await run("node", ["--test", ...TEST_TIMEOUT, ...scriptTests]);
if (runs("rest")) {
  // The usage-stats collector (telemetry/), a Cloudflare Worker: its type check and tests.
  await run("bun", ["check", "--no-script", "-p", "telemetry/tsconfig.json", "--no-pretty"]);
  await run("node", ["--test", ...TEST_TIMEOUT, "telemetry/test/worker.test.ts"]);
  await run("node", ["--test", ...TEST_TIMEOUT, "scripts/verify-assets.test.mts", "scripts/release-notes.test.mts"]);
}
// The same tests under Bun. `bun test` stops a test at 5 s unless told otherwise, and a few take most of that on
// Bun (the profile CLI test runs 4.8 s alone), so it gets the limit Node's run has. The fixture's permission proof runs
// there in an OS sandbox (slice 4): bubblewrap on Linux, sandbox-exec on macOS.
if (runs("bun")) {
  const bunTest = ["test", `--timeout=${TEST_TIMEOUT_MS}`];
  await run("bun", [...bunTest, ...mine(serverTests).map((name) => `./${name}`)], path.join(root, "server"));
  await run("bun", [...bunTest, ...mine(scriptTests).map((file) => `./${file}`)]);
}
// Kinbot's own code is linted and formatted; Kinbot's files keep their style.
if (runs("rest")) {
  await run("bun", ["check", "--no-script", "-p", "tools/tsconfig.json", "--no-pretty"]);
  await run("bun", ["tools/quality.mts", "lint"]);
  await run("bun", ["tools/quality.mts", "fmt:check"]);
  await run("bun", ["test", "./tools/quality.test.mts"]);
}
console.log(part === "all" ? "All checks passed." : `Checks passed: ${process.argv[2]}.`);
