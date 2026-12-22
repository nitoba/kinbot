// `kinbot doctor`'s line for memory search (issue #112): said from the files, and never a problem.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { AI_MEMORY_VERSION, releaseBinary } from "./memory-release.mts";
import { memoryCommand, memoryDoctor } from "./memory-cli.mts";
import { notOnWindows } from "./test-platform.mts";

const temp = () => mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), "kinbot-memory-cli-"));
const linuxOrMac = process.platform === "linux" || process.platform === "darwin";

test(
  "doctor says whether memory search is installed, off or missing, and a missing one is a hint",
  { skip: !linuxOrMac },
  async () => {
    const home = temp();
    try {
      const missing = await memoryDoctor(home, {});
      assert.equal(missing.installed, false);
      assert.match(missing.line, /not installed; the bots keep reading their memory files/);
      assert.match(String(missing.problem), /kinbot memory install/);
      const off = await memoryDoctor(home, { KINBOT_MEMORY: "off" });
      assert.match(off.line, /switched off/);
      assert.equal(off.problem, null);
      mkdirSync(path.dirname(releaseBinary(home)), { recursive: true });
      writeFileSync(releaseBinary(home), "#!/bin/sh\n", { mode: 0o755 });
      const there = await memoryDoctor(home, {});
      assert.equal(there.installed, true);
      assert.equal(there.line, `ai-memory ${AI_MEMORY_VERSION}, installed`);
      assert.equal(there.problem, null);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
);

test(
  "install says to restart only when the service is running (a first install has none yet)",
  notOnWindows("ai-memory has no Windows build"),
  async () => {
    const home = temp();
    try {
      const run = async (running: boolean) => {
        const lines: string[] = [];
        await memoryCommand("install", {
          home,
          say: (line = "") => void lines.push(line),
          fail: (message) => {
            throw new Error(message);
          },
          serviceRunning: async () => running,
          install: async () => ({ installed: true, binary: releaseBinary(home), version: AI_MEMORY_VERSION }),
        });
        return lines;
      };
      const first = await run(false);
      assert.ok(first.includes(`ai-memory ${AI_MEMORY_VERSION} is installed.`));
      assert.ok(!first.some((line) => /Restart/.test(line)));
      assert.ok((await run(true)).includes("Restart kinbot to start memory search: kinbot service restart"));
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
);
