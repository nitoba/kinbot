// The old copies of Executor's token (#174), through the real gateway: found in a bot's history, and quiet once revoked.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { createFixture } from "./fixture.mts";

test(
  "Settings › Connectors finds the token an older version left in a bot's history",
  { timeout: 120000 },
  async () => {
    const fixture = await createFixture({ scenario: "connectors" });
    try {
      const dir = path.join(fixture.root, "bots", "alpha");
      const git = (...args: string[]) =>
        execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "gc.auto=0", ...args], {
          cwd: dir,
          stdio: "pipe",
        });
      if (!existsSync(path.join(dir, ".git"))) git("init", "-q");
      // What a version from before #101 committed and no longer has in its folder.
      const old = path.join(fixture.root, "old-mcp.json");
      await writeFile(
        old,
        JSON.stringify({
          mcpServers: {
            executor: {
              url: "https://mcp.executor.sh/org/acme/mcp",
              headers: { Authorization: "Bearer fake-old-token" },
            },
          },
        }),
      );
      const blob = String(git("hash-object", "-w", old)).trim();
      const tree = String(
        execFileSync("git", ["mktree"], { cwd: dir, input: `100644 blob ${blob}\t.mcp.json\n`, encoding: "utf8" }),
      ).trim();
      git("update-ref", "refs/heads/before", String(git("commit-tree", "-m", "old", tree)).trim());
      const found = await fixture.request("/api/executor/copies");
      assert.deepEqual(found.body, { found: true, inUse: false, bots: ["alpha"], worktrees: 0, env: false });
      const done = await fixture.request("/api/executor/copies/revoked", "POST", {});
      assert.equal(done.body.found, false);
      assert.equal((await fixture.request("/api/executor/copies")).body.found, false);
    } finally {
      await fixture.close();
    }
  },
);
