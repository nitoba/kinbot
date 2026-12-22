// (#78 second review) The Linux wrapper makes a bot's `.bot/tools/bin` when its session starts (`toolsStep`). It tested for links and
// then ran `mkdir -p` as you, outside any sandbox: a bot process swapping `.bot/tools` for a link while sessions start had the `mkdir`
// make `bin` wherever the link led. Now the `mkdir` runs in a bubblewrap where only the session's folder is writable, as on a Mac. With
// real bubblewrap, in a temp HOME; nothing here touches the real one.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { bwrapStatus, installWrapper, isolationPlan, renderWrapper } from "./isolation.mts";
import { ownersConversations } from "./people-lock-testkit.mts";
import { later } from "./test-cleanup.mts";

const bwrap = bwrapStatus();
const needsBwrap = { skip: !bwrap.ok && (bwrap.ok ? "" : bwrap.reason) };

function install(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "tools-mkdir-"));
  later(t, () => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const kinbotHome = path.join(home, ".kinbot");
  const botsRoot = path.join(kinbotHome, "bots");
  const plan = isolationPlan({
    home,
    kinbotHome,
    botsRoot,
    vaultFile: path.join(kinbotHome, "vault.enc"),
    vaultKeyFile: path.join(kinbotHome, ".vault-key"),
    t3Userdata: path.join(home, ".t3", "userdata"),
    runtimeDir: path.join(root, "run"),
  });
  for (const dir of plan.required) mkdirSync(dir, { recursive: true });
  const bot = path.join(botsRoot, "alpha");
  mkdirSync(path.join(bot, ".bot"), { recursive: true });
  const fake = path.join(root, "fake-claude");
  writeFileSync(fake, '#!/bin/sh\necho "PATH=$PATH"\n');
  chmodSync(fake, 0o755);
  ownersConversations(plan);
  const wrapper = installWrapper({
    binDir: path.join(kinbotHome, "bin"),
    script: renderWrapper({ bwrap: (bwrap as { bwrap: string }).bwrap, claude: fake, plan }),
  });
  const start = () =>
    spawnSync(wrapper, [], {
      cwd: bot,
      env: { PATH: process.env.PATH!, HOME: home },
      encoding: "utf8",
      timeout: 30_000,
    });
  return { root, home, bot, start };
}

test("a bot's session makes its .bot/tools/bin and puts it first on its PATH", needsBwrap, (t) => {
  const l = install(t);
  const out = l.start();
  assert.equal(out.status, 0, out.stderr);
  const bin = path.join(l.bot, ".bot", "tools", "bin");
  assert.ok(existsSync(bin));
  assert.match(out.stdout, new RegExp(`^PATH=${bin}:`, "m"));
});

test(
  "a .bot/tools swapped for a link while sessions start never has a folder made where it leads",
  { ...needsBwrap, timeout: 300_000 },
  async (t) => {
    const l = install(t);
    const target = path.join(l.home, "elsewhere");
    mkdirSync(target);
    const tools = path.join(l.bot, ".bot", "tools");
    // The bot's own process, as fast as it can: `.bot/tools` between nothing and a link to the target.
    const swapper = spawn(
      "/bin/sh",
      ["-c", `while :; do ln -s "${target}" "${tools}" 2>/dev/null; rm -rf "${tools}"; done`],
      // Its own process group, so an `ln` or `rm` still running goes with the loop, before the folder is removed.
      { stdio: "ignore", detached: true },
    );
    const exited = new Promise((resolve) => swapper.once("exit", resolve));
    later(t, async () => {
      process.kill(-swapper.pid!, "SIGKILL");
      await exited;
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    const runs = Number(process.env.KINBOT_RACE_RUNS) || 120;
    let started = 0;
    for (let i = 0; i < runs; i++) {
      if (l.start().status === 0) started++;
      await new Promise((resolve) => setImmediate(resolve));
    }
    t.diagnostic(`${started} of ${runs} sessions started`);
    assert.ok(started > 0);
    assert.deepEqual(readdirSync(target), [], "nothing was made in the target");
  },
);
