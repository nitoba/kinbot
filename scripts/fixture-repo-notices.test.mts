// (#279) Through the real gateway, on Linux with bots isolated: Health says what a repository in a bot's folder would run, the owner
// accepts it, and the bot is told where its clones go. With isolation off, none of it.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ANA, browser } from "../server/account-testkit.mts";
import { createFixture } from "./fixture.mts";

const cli = fileURLToPath(new URL("../server/cli.mts", import.meta.url));
type Row = { id: string; message: string; files?: { file: string }[]; also?: { id: string; param: string } };

test(
  "a repository that runs something is said in Health until it is accepted, only while bots are isolated",
  { timeout: 120_000, skip: process.platform !== "linux" && "Linux only" },
  async () => {
    process.env.FIXTURE_ACCOUNT = "setup";
    const fixture = await createFixture({ scenario: "adopt" }).finally(() => delete process.env.FIXTURE_ACCOUNT);
    try {
      const home = path.join(fixture.root, "home");
      const bots = path.join(fixture.root, "bots");
      const PORT = new URL(fixture.url).port;
      const env = {
        PATH: process.env.PATH!,
        HOME: home,
        BOTS_ROOT: bots,
        PORT,
        TMPDIR: process.env.TMPDIR ?? "/var/tmp",
      };
      const link = spawnSync(process.execPath, [cli, "setup-link"], { env, encoding: "utf8" });
      assert.equal(link.status, 0, link.stderr);
      const owner = browser(fixture.url);
      const token = new URL(link.stdout.trim().split("\n")[0]!).hash.split("=")[1];
      assert.equal((await owner.post("/api/account", { ...ANA, token })).status, 201);

      const clone = path.join(bots, "alpha", "tool");
      mkdirSync(clone, { recursive: true });
      execFileSync("git", ["init", "-q", clone], { env: { ...env, GIT_CONFIG_NOSYSTEM: "1" } });
      const hook = path.join(clone, ".git", "hooks", "pre-commit");
      writeFileSync(hook, "#!/bin/sh\n");
      chmodSync(hook, 0o755);
      const rows = async () =>
        ((await owner.get("/api/health/report?fresh=1")).body.checks as Row[]).filter(({ id }) =>
          id.startsWith("repo"),
        );
      assert.deepEqual(await rows(), []);

      const bin = path.join(home, ".kinbot", "bin");
      mkdirSync(bin, { recursive: true });
      const wrapper = path.join(bin, "kinbot-claude");
      writeFileSync(wrapper, "#!/bin/sh\nBWRAP='/usr/bin/bwrap'\nSETUP='0123456789abcdef'\n");
      const wrappers = { fixture: { wrapper, claude: "/opt/claude" } };
      writeFileSync(
        path.join(bin, "isolation-state.json"),
        JSON.stringify({ enabled: true, previous: { fixture: null }, wrappers }),
      );
      const [runs, elsewhere] = (await rows()).toSorted((a, b) => a.id.localeCompare(b.id));
      assert.ok(
        runs!.files!.some(({ file }) => file === ".git/hooks/pre-commit"),
        JSON.stringify(runs),
      );
      assert.equal(elsewhere!.id, "repos-elsewhere");
      const accept = (param: string) => owner.post("/api/health/actions/accept-repo", { param });
      assert.equal((await accept(`${runs!.id}/other`)).status, 409);
      assert.equal((await accept(runs!.also!.param)).status, 200);
      assert.deepEqual(
        (await rows()).map(({ id }) => id),
        ["repos-elsewhere"],
      );
      assert.ok(existsSync(hook), "nothing is moved or changed");

      const read = (await owner.get("/api/instructions?slug=alpha")).body;
      const text = "Be brief.";
      await owner.put("/api/instructions", { slug: "alpha", text, expectedRevision: read.revision });
      await owner.put("/api/bots/alpha", { label: "Helps" });
      assert.match(readFileSync(path.join(bots, "alpha", "AGENTS.md"), "utf8"), /goes in `repos\/<name>`/);
    } finally {
      await fixture.close();
    }
  },
);
