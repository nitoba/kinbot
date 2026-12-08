// `kinbot doctor`'s line for memory search (issue #112): said from the files, and never a problem.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { AI_MEMORY_VERSION, releaseBinary } from "./fork-memory-release.mts";
import { memoryDoctor } from "./fork-memory-cli.mts";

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
