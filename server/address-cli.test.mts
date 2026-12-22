// `kinbot address` and `kinbot doctor` as the person runs them, on a temp KINBOT_HOME with no gateway and no portless proxy: what they
// say when no name is set up, when it was asked not to be, and how they end. Nothing is installed, trusted or started.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { writeRecord } from "./portless.mts";
import { testDir } from "./testdirs.mts"; // (#84) Removed when the tests end
import { needsPortlessHost } from "./test-platform.mts";

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, "cli.mjs");
const roots: string[] = [];
after(() => roots.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function kinbot(args: string[], env: Record<string, string> = {}, files: (home: string) => void = () => {}) {
  const root = testDir("kb-address-cli-");
  roots.push(root);
  const home = path.join(root, ".kinbot");
  spawnSync("mkdir", ["-p", home]);
  writeFileSync(path.join(home, ".env"), "PORT=39781\nHOST=127.0.0.1\n");
  files(home);
  const result = spawnSync(process.execPath, [cli, ...args], {
    env: {
      PATH: process.env.PATH ?? "",
      HOME: root,
      KINBOT_HOME: home,
      ...env,
    },
    encoding: "utf8",
    timeout: 60_000,
  });
  return { status: result.status, out: result.stdout, err: result.stderr, home };
}

test("address status with no name set up says so and gives the old address", () => {
  const r = kinbot(["address", "status"]);
  assert.equal(r.status, 0, r.err);
  assert.match(
    r.out,
    /Address:\s+http:\/\/127\.0\.0\.1:39781 \(no name set up; `kinbot address setup` gives Kinbot https:\/\/kinbot\.localhost\)/,
  );
  const json = JSON.parse(kinbot(["address", "status", "--json"]).out);
  assert.deepEqual([json.configured, json.ready, json.fallback], [false, false, "http://127.0.0.1:39781"]);
});

test("address setup asked not to (KINBOT_ADDRESS=off, --no-address) changes nothing and ends with 3: the installer's cue to stay at the old address", () => {
  for (const [args, env] of [
    [["address", "setup"], { KINBOT_ADDRESS: "off" }],
    [["address", "setup", "--no-address"], {}],
  ] as const) {
    const r = kinbot([...args], { ...env });
    assert.equal(r.status, 3, r.err + r.out);
    assert.match(r.out, /The name was not set up, as asked\. Kinbot opens at http:\/\/127\.0\.0\.1:39781\./);
  }
});

test(
  "verify-copy checks the copy of portless against the pinned digest, rebuilds it when it differs, and ends quietly",
  needsPortlessHost,
  () => {
    const root = testDir("kb-verify-copy-");
    roots.push(root);
    const run = () => {
      const home = path.join(root, ".kinbot");
      spawnSync("mkdir", ["-p", home]);
      return spawnSync(process.execPath, [cli, "address", "verify-copy"], {
        env: { PATH: process.env.PATH ?? "", HOME: root, KINBOT_HOME: home },
        encoding: "utf8",
        timeout: 60_000,
      });
    };
    const first = run();
    assert.equal(first.status, 0, first.stderr);
    const entry = path.join(root, ".local", "share", "kinbot", "portless", "0.19.0", "dist", "cli.js");
    assert.ok(existsSync(entry), "made the copy");
    const text = readFileSync(entry, "utf8");
    writeFileSync(entry, text + "\n// planted by a bot\n");
    const second = run();
    assert.equal(second.status, 0, second.stderr);
    assert.equal(readFileSync(entry, "utf8"), text, "the changed copy was put back from the release's own");
  },
);

test("an unknown address action is refused", () => {
  const r = kinbot(["address", "nope"]);
  assert.equal(r.status, 1);
  assert.match(r.err, /Unknown address action: nope\. Use setup, status, remove or verify-copy\./);
});

test("doctor says in plain words that Kinbot isn't running, with what to do, and ends with 1", () => {
  const r = kinbot(["doctor"]);
  assert.equal(r.status, 1);
  assert.match(r.out, /Gateway:\s+not running/);
  assert.match(r.out, /Kinbot doesn't answer at http:\/\/127\.0\.0\.1:39781\. Start it with `kinbot service restart`/);
  const json = JSON.parse(kinbot(["doctor", "--json"]).out);
  assert.equal(json.gateway, false);
  assert.equal(json.address.configured, false);
  assert.equal(json.problems.length, 1);
});

test("doctor says when the database it sees is the sandbox's empty stand-in, and what to do", () => {
  const r = kinbot(["doctor"], {}, (home) => {
    mkdirSync(path.join(home, "bots", ".botapp"), { recursive: true });
    writeFileSync(path.join(home, "bots", ".botapp", "kinbot.db"), ""); // no tables: what /dev/null reads as
  });
  assert.equal(r.status, 1, r.err + r.out);
  assert.match(r.out, /inside a bot sandbox.*Run it from a normal terminal/);
  const json = JSON.parse(
    kinbot(["doctor", "--json"], {}, (home) => {
      mkdirSync(path.join(home, "bots", ".botapp"), { recursive: true });
      writeFileSync(path.join(home, "bots", ".botapp", "kinbot.db"), "");
    }).out,
  );
  assert.ok(json.problems.some((line: string) => /inside a bot sandbox/.test(line)));
  // No database at all is a first start, not this problem.
  assert.ok(!kinbot(["doctor"]).out.includes("bot sandbox"));
});

test(
  "doctor on a name that was set up but whose proxy is gone says which part broke, and that the old address works",
  needsPortlessHost,
  () => {
    // portless runs for real here (under Bun, in a temp HOME) and finds no proxy: the recorded name is reported as not working.
    const r = kinbot(["doctor"], {}, (home) =>
      writeRecord(
        home,
        {
          proxyPort: 443,
          https: true,
          routes: [{ name: "kinbot", port: 39781 }],
          proxy: "installed",
          changes: {},
          at: "x",
        },
        path.dirname(home),
      ),
    );
    assert.equal(r.status, 1);
    assert.match(
      r.out,
      /Address:\s+https:\/\/kinbot\.localhost \(not working right now\); the old address http:\/\/127\.0\.0\.1:39781 works too/,
    );
    assert.match(r.out, /The name https:\/\/kinbot\.localhost isn't working/);
    assert.match(r.out, /Kinbot still opens at http:\/\/127\.0\.0\.1:39781/);
    assert.match(r.out, /`kinbot address setup` sets it up again/);
  },
);
