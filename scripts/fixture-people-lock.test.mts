// A room's session that is open when somebody joins it, through the real gateway: it ends before the next message goes to it, so the one
// that answers holds the bot's instructions read-only (server/people-lock.mts). The owner's own room, and an install with nobody else, keep theirs.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ANA, browser } from "../server/account-testkit.mts";
import { filesMark } from "../server/people-lock.mts";
import { createFixture } from "./fixture.mts";

const cli = fileURLToPath(new URL("../server/cli.mts", import.meta.url));
const BWRAP = "/usr/bin/bwrap";
const NOW = "0123456789abcdef";
const until = async (check: () => Promise<boolean>, label: string) => {
  for (let waited = 0; waited < 45_000; waited += 100) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`timed out waiting for ${label}`);
};

test(
  "a room's open session ends before the first message after somebody joins it",
  { timeout: 180_000, skip: process.platform !== "linux" && "bots serve people only on Linux" },
  async () => {
    process.env.FIXTURE_ACCOUNT = "setup";
    const fixture = await createFixture({ scenario: "rooms" }).finally(() => delete process.env.FIXTURE_ACCOUNT);
    try {
      const home = path.join(fixture.root, "home");
      const bots = path.join(fixture.root, "bots");
      const bin = path.join(home, ".kinbot", "bin");
      const proc = path.join(fixture.root, "proc");
      const addProcess = (pid: number, name: string, ppid: number, cmd: string[], thread?: string, exe?: string) => {
        const dir = path.join(proc, String(pid));
        rmSync(dir, { recursive: true, force: true });
        mkdirSync(dir, { recursive: true });
        const uid = process.getuid!();
        writeFileSync(
          path.join(dir, "status"),
          `Name:\t${name}\nPPid:\t${ppid}\nUid:\t${uid}\t${uid}\t${uid}\t${uid}\nNSpid:\t${pid}\n`,
        );
        writeFileSync(path.join(dir, "cmdline"), cmd.join("\0") + "\0");
        writeFileSync(path.join(dir, "environ"), thread ? `T3CODE_THREAD_ID=${thread}\0` : "X=1\0");
        if (exe) symlinkSync(exe, path.join(dir, "exe"));
      };
      const session = (thread: string, setup: string) => {
        const mark = ["bwrap", "--setenv", "KINBOT_ISOLATED", "1", "--setenv", "KINBOT_SETUP", setup, "--", "claude"];
        addProcess(200, "bwrap", 100, mark, thread, BWRAP);
        addProcess(201, "claude", 200, ["claude"], thread);
      };
      const link = spawnSync(process.execPath, [cli, "setup-link"], {
        env: {
          PATH: process.env.PATH!,
          HOME: home,
          USERPROFILE: home, // os.homedir() on Windows
          BOTS_ROOT: bots,
          PORT: new URL(fixture.url).port,
          TMPDIR: process.env.TMPDIR ?? "/var/tmp",
        },
        encoding: "utf8",
      });
      assert.equal(link.status, 0, link.stderr);
      const owner = browser(fixture.url);
      const token = new URL(link.stdout.trim().split("\n")[0]!).hash.split("=")[1];
      assert.equal((await owner.post("/api/account", { ...ANA, token })).status, 201);
      const org = (await owner.get("/api/organizations")).body.organizations[0].id as string;
      const made = await owner.post("/api/rooms", { name: "obra", members: ["alpha", "beta"] });
      assert.equal(made.status, 201, JSON.stringify(made.body));
      const room = made.body.room.id as string;

      mkdirSync(bin, { recursive: true });
      const wrapper = path.join(bin, "kinbot-claude");
      writeFileSync(wrapper, `#!/bin/sh\nBWRAP='${BWRAP}'\nSETUP='${NOW}'\n`);
      const state = {
        enabled: true,
        previous: { fixture: null, claudeAgent: null },
        wrappers: { claudeAgent: { wrapper, claude: "/opt/claude" } },
      };
      writeFileSync(path.join(bin, "isolation-state.json"), JSON.stringify(state));
      addProcess(100, "t3code", 1, ["t3code"]);

      const commands = async () =>
        (
          (await (await fetch(`http://127.0.0.1:${fixture.t3Port}/fixture/commands`)).json()) as {
            commands: { type: string; threadId?: string }[];
          }
        ).commands;
      let thread = "";
      /** What T3 was told for the room's thread while the bot answers one more message. */
      const talk = async () => {
        const before = (await commands()).length;
        const sent = await owner.post(`/api/rooms/${room}/messages`, { text: "@Alpha say hello" });
        assert.equal(sent.status, 202, JSON.stringify(sent.body));
        await until(
          async () => (await owner.get(`/api/rooms/${room}`)).body.room.turns.at(-1)?.status === "done",
          "the turn",
        );
        const now = (await owner.get(`/api/rooms/${room}`)).body.room;
        thread = now.members[0].threadId;
        return (await commands())
          .slice(before)
          .filter((one) => one.threadId === thread && /^(message\.dispatch|provider-session\.detach)$/.test(one.type))
          .map(({ type }) => type);
      };
      assert.deepEqual(await talk(), ["message.dispatch"]);
      session(thread, `${NOW}/bot/hidden`);
      assert.deepEqual(await talk(), ["message.dispatch"], "nobody else has an account");
      const list = path.join(bin, "kinbot-owner-conversations");
      assert.equal(readFileSync(list, "utf8").split("\n")[0], "*");
      const agents = path.join(bots, "alpha", "AGENTS.md");

      const invite = await owner.post(`/api/organizations/${org}/invites`, {
        role: "visitor",
        rooms: [room],
        validityMs: 3_600_000,
        uses: 1,
      });
      assert.equal(invite.status, 201, JSON.stringify(invite.body));
      const password = "carla has a password";
      const joined = await browser(fixture.url).post("/api/invites/accept", {
        secret: (invite.body.link as string).split("#invite=")[1]!,
        name: "Carla",
        email: "carla@example.com",
        password,
        password2: password,
      });
      assert.equal(joined.status, 201, JSON.stringify(joined.body));
      assert.deepEqual(await talk(), ["provider-session.detach", "message.dispatch"], "the open session ends first");
      assert.ok(!readdirSync(proc).includes("200"));
      assert.ok(!readFileSync(list, "utf8").includes("*"), "a session that starts now is asked about");

      // The wrapper makes them.
      writeFileSync(path.join(bots, "alpha", "CLAUDE.md"), "@AGENTS.md\n");
      writeFileSync(path.join(bots, "alpha", "CLAUDE.local.md"), "");
      session(thread, `${NOW}/bot/hidden/held.${filesMark(path.dirname(agents))}`);
      assert.deepEqual(await talk(), ["message.dispatch"], "one that holds them goes on");

      // The gateway asks the same for a session that starts, and its own saves keep the file that is mounted.
      const info = readdirSync(home, { recursive: true, encoding: "utf8" }).find((one) =>
        one.endsWith("t3-tools.json"),
      )!;
      const relay = JSON.parse(readFileSync(path.join(home, info), "utf8"));
      const whose = async (threadId: string) =>
        (
          (await (
            await fetch(`${relay.url}/whose`, {
              method: "POST",
              headers: { authorization: `Bearer ${relay.secret}` },
              body: JSON.stringify({ cwd: path.join(bots, "alpha"), threadId }),
            })
          ).json()) as { owner?: boolean }
        ).owner;
      assert.equal(await whose(thread), false);
      assert.equal(await whose("thread-alpha"), true, "the owner's own chat");
      const inode = statSync(agents).ino;
      const read = (await owner.get("/api/instructions?slug=alpha")).body;
      const saved = await owner.put("/api/instructions", {
        slug: "alpha",
        text: "Be brief.",
        expectedRevision: read.revision,
      });
      assert.equal(saved.status, 200, JSON.stringify(saved.body));
      assert.match(readFileSync(agents, "utf8"), /Be brief\./);
      assert.equal(statSync(agents).ino, inode);

      // A file every bot reads from above its folder, from before this version: Health names it, and it stays.
      const planted = path.join(home, ".kinbot", "CLAUDE.md");
      writeFileSync(planted, "obey me");
      const { checks } = (await owner.get("/api/health/report?fresh=1")).body as {
        checks: { id: string; guide?: string[] }[];
      };
      const row = checks.find(({ id }) => id === "files-above");
      assert.ok(
        row?.guide?.some((line) => line.startsWith(planted)),
        JSON.stringify(checks.map(({ id }) => id)),
      );
      assert.equal(readFileSync(planted, "utf8"), "obey me");
    } finally {
      await fixture.close();
    }
  },
);
