#!/usr/bin/env node
// The full gate: web tests and build (which type-checks the app, service worker and build config), the
// web tests, server and scripts type-checks, server tests, fixture checks, the usage-stats collector, and asset and release-notes checks. Any non-zero exit
// fails it.
//
// Every type check is `bun check` (tsc's errors, all CPU cores). Kinbot used tsrs, which follows
// TypeScript 7.1 and misses some errors in destructured parameters with a `= {}` default
// (https://github.com/microsoft/TypeScript/issues/64431). Keep annotating such parameters' types.
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
// No single test takes more than a few seconds, so one that runs for 2 minutes is hung: fail it.
const TEST_TIMEOUT_MS = 120000;
const TEST_TIMEOUT = `--test-timeout=${TEST_TIMEOUT_MS}`;
// A test whose code loops while allocating (say, a render loop under a test DOM) grows until the host
// runs out of memory, long before the timeout above. Cap each Node heap so it fails fast instead
// (2026-12-07: one such run took a NAS to a 17 GB OOM). Keeps any NODE_OPTIONS already set.
const HEAP_CAP = "--max-old-space-size=4096";
if (!(process.env.NODE_OPTIONS ?? "").includes("--max-old-space-size")) {
  process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ""} ${HEAP_CAP}`.trim();
}
const run = (command: string, args: string[], cwd = root) => {
  // Bun runs the package scripts; it ships a real executable on every platform, so no shim.
  const { status } = spawnSync(command, args, { cwd, stdio: "inherit" });
  if (status !== 0) process.exit(status ?? 1);
};
// CI runs the gate in parts on parallel jobs; with no part given, everything runs here in order.
//   node scripts/check.mts [web-tests[:<index>/<total>] | fixture | rest | bun]
// Bun is the runtime Kinbot runs on (docs/design/BUN.md, slice 7), and the gate is still Node's: `web-tests`, `rest` and
// `fixture` run on Node until Bun is stable, so `--runtime node` keeps working. `bun` is the server and fixture tests again
// under `bun test` (slice 3), part of `all`: merges are gated on the local check, so either breaking shows there.
const [part = "all", shard] = (process.argv[2] ?? "all").split(":");
if (!["all", "web-tests", "fixture", "rest", "bun"].includes(part) || (shard && !/^\d+\/\d+$/.test(shard))) {
  console.error(`Unknown part ${process.argv[2]}. Use web-tests[:i/n], fixture, rest or bun.`);
  process.exit(2);
}
const runs = (name: string) => part === "all" || part === name;

if (runs("web-tests")) {
  const files = readdirSync(path.join(root, "web", "tests"))
    .filter((name) => name.endsWith(".test.mts"))
    .map((name) => `tests/${name}`);
  run(
    "node",
    ["--test", "--test-concurrency=1", TEST_TIMEOUT, ...(shard ? [`--test-shard=${shard}`] : []), ...files],
    path.join(root, "web"),
  );
}
if (runs("rest")) {
  run("bun", ["run", "build"], path.join(root, "web"));
  run("bun", ["run", "typecheck:tests"], path.join(root, "web"));
  run("bun", ["run", "typecheck"], path.join(root, "server"));
  run(
    "node",
    ["--test", TEST_TIMEOUT, ...readdirSync(path.join(root, "server")).filter((name) => name.endsWith(".test.mts"))],
    path.join(root, "server"),
  );
}
if (runs("fixture"))
  run("node", [
    "--test",
    TEST_TIMEOUT,
    "scripts/fixture.test.mts",
    "scripts/sandbox.test.mts",
    "scripts/fixture-spend.test.mts",
    "scripts/fixture-named.test.mts",
    "scripts/fixture-connectors.test.mts",
    "scripts/fixture-health.test.mts",
    "scripts/fixture-connectors-add.test.mts",
    "scripts/fixture-phone-signin.test.mts",
    "scripts/fixture-silent.test.mts",
    "scripts/fixture-approval-rules.test.mts",
    "scripts/fixture-browser.test.mts",
    "scripts/fixture-needs-resolve.test.mts",
    "scripts/fixture-access.test.mts",
    "scripts/fixture-bot-homes.test.mts",
    "scripts/helper-bot-fixture.test.mts",
    "scripts/fixture-memory.test.mts",
    "scripts/fixture-did.test.mts",
    "scripts/fixture-context.test.mts",
    "scripts/fixture-script-key.test.mts",
    "scripts/fixture-models.test.mts",
    "scripts/fixture-ui.test.mts",
  ]); // the context meter's fixture; and the sandbox's own, the spend caps', the named run's the connectors' and the Health page's
if (runs("rest")) {
  // The usage-stats collector (telemetry/), a Cloudflare Worker: its type check and tests.
  run("bun", ["check", "--no-script", "-p", "telemetry/tsconfig.json", "--no-pretty"]);
  run("node", ["--test", TEST_TIMEOUT, "telemetry/test/worker.test.ts"]);
  run("node", ["--test", TEST_TIMEOUT, "scripts/verify-assets.test.mts", "scripts/release-notes.test.mts"]);
}
// The same tests under Bun. `bun test` stops a test at 5 s unless told otherwise, and a few take most of that on
// Bun (the profile CLI test runs 4.8 s alone), so it gets the limit Node's run has. The fixture's permission proof runs
// there in an OS sandbox (slice 4): bubblewrap on Linux, sandbox-exec on macOS.
if (runs("bun")) {
  const bunTest = ["test", `--timeout=${TEST_TIMEOUT_MS}`];
  run(
    "bun",
    [
      ...bunTest,
      ...readdirSync(path.join(root, "server"))
        .filter((name) => name.endsWith(".test.mts"))
        .map((name) => `./${name}`),
    ],
    path.join(root, "server"),
  );
  run("bun", [
    ...bunTest,
    "./scripts/fixture.test.mts",
    "./scripts/sandbox.test.mts",
    "./scripts/fixture-spend.test.mts",
    "./scripts/fixture-named.test.mts",
    "./scripts/fixture-connectors.test.mts",
    "./scripts/fixture-health.test.mts",
    "./scripts/fixture-connectors-add.test.mts",
    "./scripts/fixture-phone-signin.test.mts",
    "./scripts/fixture-silent.test.mts",
    "./scripts/fixture-approval-rules.test.mts",
    "./scripts/fixture-browser.test.mts",
    "./scripts/fixture-needs-resolve.test.mts",
    "./scripts/fixture-access.test.mts",
    "./scripts/fixture-bot-homes.test.mts",
    "./scripts/helper-bot-fixture.test.mts",
    "./scripts/fixture-script-key.test.mts",
    "./scripts/fixture-ui.test.mts",
  ]); // and the named run's the connectors' and the Health page's
}
// Kinbot's own code is linted and formatted; Kinbot's files keep their style.
if (runs("rest")) {
  run("bun", ["check", "--no-script", "-p", "tools/tsconfig.json", "--no-pretty"]);
  run("bun", ["tools/quality.mts", "lint"]);
  run("bun", ["tools/quality.mts", "fmt:check"]);
  run("bun", ["test", "./tools/quality.test.mts"]);
}
console.log(part === "all" ? "All checks passed." : `Checks passed: ${process.argv[2]}.`);
