// fork: what Kinbot does differently on a Mac, proven on Linux with the platform passed in and `launchctl` faked
// (FORK.md, "macOS"; nothing here runs on a Mac).
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { usualDirs } from "./fork-providers-cli.mts";
import { launchdPlist, serviceSpec } from "./service.mts";

const base = {
  runtime: "bun",
  bin: "/Users/me/.bun/bin/bun",
  cli: "/Users/me/.threebot/runtime/current/server/cli.mjs",
  home: "/Users/me/.threebot",
} as const;
const dirsOf = (pathEnv: string) => pathEnv.split(path.delimiter);

// ---------- U7: Homebrew on PATH ----------

test("a Mac's service PATH has Homebrew's folder, and Linux and Windows do not", () => {
  const darwin = dirsOf(serviceSpec({ ...base, pathEnv: "/Users/me/.local/bin", platform: "darwin" }).env.PATH);
  assert.deepEqual(darwin, [
    "/Users/me/.bun/bin",
    "/Users/me/.local/bin",
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
  ]);
  const linux = dirsOf(serviceSpec({ ...base, pathEnv: "/home/me/.local/bin", platform: "linux" }).env.PATH);
  assert.deepEqual(linux, ["/Users/me/.bun/bin", "/home/me/.local/bin", "/usr/local/bin", "/usr/bin", "/bin"]);
  assert.equal(linux.includes("/opt/homebrew/bin"), false);
  const windows = dirsOf(serviceSpec({ ...base, pathEnv: "C:\\bin", platform: "win32" }).env.PATH);
  assert.equal(windows.includes("/opt/homebrew/bin"), false);
  assert.equal(windows.includes("/usr/bin"), false);
});

test("Homebrew's folder is not repeated when the user's PATH already has it, and the launchd plist carries it", () => {
  const spec = serviceSpec({
    ...base,
    pathEnv: ["/opt/homebrew/bin", "/usr/bin"].join(path.delimiter),
    platform: "darwin",
  });
  assert.equal(dirsOf(spec.env.PATH).filter((dir) => dir === "/opt/homebrew/bin").length, 1);
  const bare = serviceSpec({ ...base, pathEnv: "", platform: "darwin" });
  assert.match(launchdPlist(bare), /<key>PATH<\/key><string>[^<]*\/opt\/homebrew\/bin[^<]*<\/string>/);
});

test("the folders a provider's CLI is looked for in: Homebrew's only on a Mac, the others as before", () => {
  const home = "/Users/me";
  assert.deepEqual(usualDirs(home, "darwin"), [
    "/Users/me/.local/bin",
    "/Users/me/.bun/bin",
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
  ]);
  assert.deepEqual(usualDirs(home, "linux"), [
    "/Users/me/.local/bin",
    "/Users/me/.bun/bin",
    "/usr/local/bin",
    "/usr/bin",
  ]);
  assert.deepEqual(usualDirs(home), usualDirs(home, process.platform));
});
