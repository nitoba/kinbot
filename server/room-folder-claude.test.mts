// The Claude installed here, started as T3 starts it on a room's account and on the bot's own (room-folder.mts), against a stand-in for
// its API: the project's CLAUDE.md and skills are in the first and in nothing else, the bot keeps its own, and the project's folder stays
// as it was. `bun run t3:real` asks the T3 installed here whether it passes these on.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fakeClaudeApi, type ScriptedCall } from "./fake-claude-api.mts";
import { resolveClaude } from "./isolation.mts";
import { copyOf, leftToRead } from "./room-folder.mts";
import { testDir } from "./testdirs.mts";

const claude = resolveClaude({ configured: null, searchPath: process.env.PATH, home: process.env.HOME ?? "/" });

/** T3 gives Claude its own folders and the account's launch arguments as arguments, and the account's variables. */
const asT3Starts = (account: { config?: Record<string, any>; environment?: any[] } | null, folder: string) => ({
  args: account?.config?.launchArgs ? ["--add-dir", folder] : [],
  env: Object.fromEntries((account?.environment ?? []).map(({ name, value }) => [name, value])),
});

const write = (file: string, text: string) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};

test(
  "the project's rules and skills load in a room's conversation, beside the bot's own, and in no other",
  { skip: claude ? false : "no Claude here" },
  async (t) => {
    const root = testDir("room-folder-claude-");
    const [home, bot, project] = ["home", "home/bots/alpha", "home/My project"].map((name) => path.join(root, name));
    write(path.join(home!, ".claude.json"), "{}");
    write(path.join(bot!, "AGENTS.md"), "BOT-RULE\n");
    write(path.join(bot!, "CLAUDE.md"), "@AGENTS.md\n");
    write(path.join(project!, "CLAUDE.md"), "PROJECT-RULE\n@AGENTS.md\n@docs/style.md\n");
    write(path.join(project!, "AGENTS.md"), "AGENTS-RULE\n");
    write(path.join(project!, "docs/style.md"), "STYLE-RULE\n");
    write(path.join(project!, "notes.txt"), "notes\n");
    write(
      path.join(project!, ".claude/skills/ship-it/SKILL.md"),
      "---\nname: ship-it\ndescription: PROJECT-SKILL\n---\nx\n",
    );
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", project!, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
        encoding: "utf8",
      });
    git("init", "-q");
    git("add", "-A");
    git("commit", "-qm", "first");
    const api = await fakeClaudeApi();
    t.after(() => (api.close(), rmSync(root, { recursive: true, force: true })));

    let folder = project!;
    /** One session in the bot's folder, and all that the model was given. */
    const run = async (account: Parameters<typeof asT3Starts>[0], calls: ScriptedCall[] = []) => {
      api.script(calls);
      const { args, env } = asT3Starts(account, folder);
      const child = spawn(claude!, ["-p", "hi", "--permission-mode", "bypassPermissions", "--add-dir", bot!, ...args], {
        cwd: bot!,
        stdio: "ignore",
        env: {
          PATH: process.env.PATH,
          HOME: home,
          ANTHROPIC_API_KEY: "sk-ant-not-a-key",
          ANTHROPIC_BASE_URL: api.url,
          DISABLE_AUTOUPDATER: "1",
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
          ...env,
        },
      });
      const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
      const code = await new Promise((resolve) => child.on("close", resolve));
      clearTimeout(timer);
      assert.equal(code, 0);
      const given = api.asked.map(({ system, messages }) => system + messages).at(-1)!;
      return ["BOT-RULE", "PROJECT-RULE", "PROJECT-SKILL", "AGENTS-RULE", "STYLE-RULE"].map(
        (mark) => given.split(mark).length - 1,
      );
    };

    const own = { driver: "claudeAgent", config: {}, environment: [] };
    const copy = copyOf(own, project!);
    assert.deepEqual(await run(own), [1, 0, 0, 0, 0], "the bot's other conversations");
    const calls = [
      { name: "Read", input: { file_path: path.join(project!, "notes.txt") } },
      { name: "Write", input: { file_path: path.join(project!, "new.txt"), content: "made here" } },
    ];
    // What the CLAUDE.md brings in doesn't come with it, so the room's words name those files, and a bot that reads them has it all.
    assert.deepEqual(await run(copy, calls), [1, 1, 1, 0, 0]);
    assert.deepEqual(
      [0, 1].map((at) => api.result(at)?.error),
      [false, false],
      "it reads and writes there",
    );
    const reads = (await leftToRead(project!)).map((file) => ({
      name: "Read",
      input: { file_path: path.join(project!, file) },
    }));
    assert.deepEqual(await run(copy, reads), [1, 1, 1, 1, 1]);
    assert.equal(git("status", "--short").trim(), "?? new.txt", "only what the bot was asked to write");
    assert.equal(existsSync(path.join(bot!, "new.txt")), false);
    assert.deepEqual(await run(own), [1, 0, 0, 0, 0], "and still not");
    // With Kinbot gone, nobody takes a conversation off a folder that is deleted: Claude starts all the same.
    folder = path.join(root, "gone");
    assert.deepEqual(await run(copyOf(own, folder)), [1, 0, 0, 0, 0]);
  },
);
