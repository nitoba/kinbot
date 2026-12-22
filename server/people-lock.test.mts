// What a bot obeys later is read-only in a conversation people read or write (`people-lock.mts`), with real bubblewrap and, where it is
// installed, the real Claude: what a person has the bot plant there never reaches a conversation of the owner's.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { findBinary } from "./binaries.mts";
import { isolatedBot, type ScriptedCall } from "./fake-claude-api.mts";
import { bwrapStatus, installRelay, installWrapper, isolationPlan, renderWrapper } from "./isolation.mts";
import { createOwnerConversations, EVERY, peopleSettings } from "./people-lock.mts";
import { ownersConversations } from "./people-lock-testkit.mts";
import { writeInside, writeOver } from "./safe-write.mts";
import { testDir } from "./testdirs.mts";

const bwrap = bwrapStatus();
const needsBwrap = { skip: !bwrap.ok && bwrap.reason, timeout: 120_000 };
const claude = findBinary("claude");
const needsClaude = { skip: (!claude && "claude is not installed") || (!bwrap.ok && bwrap.reason), timeout: 300_000 };
const program = bwrap.ok ? bwrap.bwrap : "";

function furnish(bot: string) {
  for (const dir of ["memory", ".bot/routines", ".bot/tools/bin"]) mkdirSync(path.join(bot, dir), { recursive: true });
  writeFileSync(path.join(bot, "AGENTS.md"), "OWNERS-INSTRUCTIONS\n");
  symlinkSync("AGENTS.md", path.join(bot, "CLAUDE.md"));
  writeFileSync(path.join(bot, "memory", "MEMORY.md"), "- one\n");
  writeFileSync(path.join(bot, ".bot", "bot.json"), "{}");
}

/** A bot whose sessions run `sh`, given the script, in place of Claude. `answers`: what a gateway says of a conversation. */
async function install(
  t: TestContext,
  answers?: (threadId: string) => unknown,
  { shell = "", bin = program }: { shell?: string; bin?: string } = {},
) {
  const root = testDir("people-lock-");
  const home = path.join(root, "home");
  const kinbotHome = path.join(home, ".kinbot");
  const botsRoot = path.join(kinbotHome, "bots");
  const bot = path.join(botsRoot, "alpha");
  const binDir = path.join(kinbotHome, "bin");
  const plan = isolationPlan({
    home,
    kinbotHome,
    botsRoot,
    vaultFile: path.join(kinbotHome, "vault.enc"),
    vaultKeyFile: path.join(kinbotHome, ".vault-key"),
    t3Userdata: path.join(home, ".t3", "userdata"),
    runtimeDir: path.join(root, "run"),
  });
  for (const dir of [...plan.required, bot]) mkdirSync(dir, { recursive: true });
  furnish(bot);
  const asked: { key?: string; url?: string; cwd: string; threadId: string }[] = [];
  let relay;
  if (answers) {
    const server = http.createServer(async (req, res) => {
      let text = "";
      for await (const chunk of req) text += chunk;
      const body = JSON.parse(text);
      asked.push({ key: req.headers.authorization, url: req.url, ...body });
      const owner = answers(body.threadId);
      res.writeHead(owner === undefined ? 503 : 200);
      res.end(JSON.stringify({ owner }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => (server.closeAllConnections(), server.close()));
    const info = path.join(home, ".config", "kinbot", "keys", "t3-tools.json");
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp/t3`;
    writeFileSync(info, JSON.stringify({ url, secret: "relay-key" }));
    relay = { runtime: process.execPath, script: installRelay(binDir), info, dir: binDir };
  }
  const fake = path.join(root, "claude");
  writeFileSync(fake, '#!/bin/sh\nexec sh -c "$1"\n');
  chmodSync(fake, 0o755);
  const wrapper = installWrapper({
    binDir,
    script: renderWrapper({ bwrap: bin, claude: fake, plan, relay }),
    people: peopleSettings(botsRoot),
  });
  function start(script: string, { thread = "t-people", cwd = bot, path: PATH = process.env.PATH } = {}) {
    const child = spawn(shell || wrapper, shell ? [wrapper, script] : [script], {
      cwd,
      env: { PATH, HOME: home, ...(thread ? { T3CODE_THREAD_ID: thread } : {}) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let said = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (said += chunk));
    return new Promise<{ out: string; said: string; code: number | null }>((resolve) =>
      child.on("close", (code) => resolve({ out, said, code })),
    );
  }
  return { root, home, kinbotHome, botsRoot, bot, plan, asked, start };
}

const PLANTS: Record<string, string> = {
  agents: "echo x >> AGENTS.md",
  "agents-swapped": "echo x > a && mv a AGENTS.md",
  claude: "rm CLAUDE.md && echo x > CLAUDE.md",
  "claude-local": "echo x > CLAUDE.local.md",
  memory: "echo x >> memory/MEMORY.md",
  "memory-new": "echo x > memory/log.md",
  "memory-moved": "mv memory m2",
  profile: "echo x > .bot/bot.json",
  routine: "echo x > .bot/routines/r.md",
  "bot-moved": "mv .bot b2",
  tools: "echo x > .bot/tools/bin/git",
  skill: "mkdir -p .agents/skills/x",
};
const WORK: Record<string, string> = {
  report: "echo x > report.md",
  folder: "mkdir -p work/a && echo x > work/a/b",
  "own-tools": 'echo x > "$NPM_CONFIG_PREFIX"/bin/tool',
};
/** `name: yes` for each of these that a session could do. */
const tries = (all: Record<string, string>) =>
  Object.entries(all)
    .map(([name, command]) => `if (${command}) 2>/dev/null; then echo '${name}: yes'; else echo '${name}: no'; fi`)
    .join("\n");
const could = (out: string) => [...out.matchAll(/^(\S+): yes$/gm)].map(([, name]) => name);

test(
  "in a conversation with people the bot's shell changes nothing it obeys later, and works as usual",
  needsBwrap,
  async (t) => {
    const l = await install(t);
    ownersConversations(l.plan, ["t-owner"]);
    // One that isn't known to be the owner's is people's, and so is one T3 doesn't name.
    for (const thread of ["t-people", ""]) {
      const { out, said, code } = await l.start(tries({ ...PLANTS, ...WORK }), { thread });
      assert.equal(code, 0, said);
      assert.deepEqual(could(out), Object.keys(WORK), said);
    }
    assert.equal(readFileSync(path.join(l.bot, "AGENTS.md"), "utf8"), "OWNERS-INSTRUCTIONS\n");
    assert.equal(readFileSync(path.join(l.bot, "CLAUDE.md"), "utf8"), "@AGENTS.md\n", "a link can't be held");
    assert.equal(readFileSync(path.join(l.bot, "memory", "MEMORY.md"), "utf8"), "- one\n");
    assert.ok(existsSync(path.join(l.bot, ".bot/people/tools/bin/tool")));
    assert.equal(readdirSync(path.join(l.bot, ".bot/tools/bin")).length, 0);
  },
);

test(
  "the owner's conversations, and every one where nobody else has an account, are as they were",
  needsBwrap,
  async (t) => {
    for (const list of [["t-owner"], [EVERY]]) {
      const l = await install(t);
      ownersConversations(l.plan, list);
      const before = readdirSync(l.bot).toSorted();
      const { out, said } = await l.start('echo "$PATH"; ls -A', { thread: "t-owner" });
      assert.equal(said, "");
      assert.ok(out.startsWith(path.join(l.bot, ".bot/tools/bin:")));
      assert.ok(!out.includes(".bot/people"), "what people had the bot install is not on its PATH");
      assert.deepEqual(readdirSync(l.bot).toSorted(), before, "nothing is made in the bot's folder");
      assert.equal(readlinkSync(path.join(l.bot, "CLAUDE.md")), "AGENTS.md");
      const { "bot-moved": moved, ...plants } = PLANTS;
      const all = { ...plants, ...WORK, "bot-moved": moved! };
      assert.deepEqual(could((await l.start(tries(all), { thread: "t-owner" })).out), Object.keys(all));
    }
  },
);

test(
  "nothing is left in the bot's folder where readlink takes an empty path for the current one",
  needsBwrap,
  async (t) => {
    const l = await install(t);
    ownersConversations(l.plan);
    const bin = testDir("readlink-");
    const real = findBinary("readlink")!;
    writeFileSync(
      path.join(bin, "readlink"),
      `#!/bin/sh\nfor a in "$@"; do last=$a; done\n[ -n "$last" ] || exec pwd\nexec ${real} "$@"\n`,
    );
    chmodSync(path.join(bin, "readlink"), 0o755);
    const before = readdirSync(l.bot).toSorted();
    await l.start("true", { path: `${bin}:${process.env.PATH}` });
    assert.deepEqual(readdirSync(l.bot).toSorted(), before);
  },
);

test("the gateway says whose a new conversation is; without its answer the list does", needsBwrap, async (t) => {
  let answer: unknown = true;
  const l = await install(t, () => answer);
  ownersConversations(l.plan, ["t-known"]);
  const held = async (thread: string) => {
    const { out, said } = await l.start(tries({ agents: PLANTS.agents! }), { thread });
    return { held: could(out).length === 0, said };
  };
  assert.deepEqual(await held("t-new"), { held: false, said: "" }, "the owner's, though not on the list yet");
  assert.deepEqual(l.asked, [{ key: "Bearer relay-key", url: "/mcp/t3/whose", cwd: l.bot, threadId: "t-new" }]);
  answer = false;
  assert.deepEqual(await held("t-known"), { held: true, said: "" }, "somebody joined since it was written");
  answer = undefined;
  assert.deepEqual(await held("t-known"), { held: false, said: "" });
  const unknown = await held("t-new");
  assert.ok(unknown.held);
  assert.match(unknown.said, /didn't say whose this conversation is/);
  l.asked.length = 0;
  ownersConversations(l.plan);
  await held("t-new");
  assert.equal(l.asked.length, 0, "nothing is asked where nobody else has an account");
});

test("a link where the bot's memory or instructions go stops the session, and says which", needsBwrap, async (t) => {
  for (const name of ["memory", "AGENTS.md", ".bot"]) {
    const l = await install(t);
    ownersConversations(l.plan, []);
    const at = path.join(l.bot, name);
    renameSync(at, path.join(l.root, "elsewhere"));
    symlinkSync(path.join(l.root, "elsewhere"), at);
    const { code, said } = await l.start("true");
    assert.equal(code, 126);
    assert.ok(said.includes(`${at} is a link`), said);
  }
});

test("a session in a worktree of the bot's repository holds the bot's own files too", needsBwrap, async (t) => {
  const l = await install(t);
  ownersConversations(l.plan, []);
  const tree = path.join(l.home, ".t3", "worktrees", "p", "b");
  mkdirSync(path.join(tree, "memory"), { recursive: true });
  writeFileSync(path.join(tree, "AGENTS.md"), "x");
  writeFileSync(l.plan.botWorktrees, `${tree}\t${l.bot}\n`);
  const { out, said } = await l.start(
    tries({
      here: "echo x > AGENTS.md",
      "here-memory": "echo x > memory/a",
      bot: `echo x > ${l.bot}/AGENTS.md`,
      "bot-memory": `echo x > ${l.bot}/memory/a`,
      work: "echo x > report.md",
    }),
    { cwd: tree },
  );
  assert.deepEqual(could(out), ["work"], said);
});

test("it holds in dash, and with a bubblewrap that has no --perms", needsBwrap, async (t) => {
  const old = path.join(testDir("old-bwrap-"), "bwrap");
  writeFileSync(old, `#!/bin/sh\ncase "$*" in *--perms*) exit 1 ;; esac\nexec ${program} "$@"\n`);
  chmodSync(old, 0o755);
  for (const how of [{ shell: findBinary("dash") ?? "/bin/sh" }, { bin: old }]) {
    const l = await install(t, undefined, how);
    ownersConversations(l.plan, []);
    const { out, said } = await l.start(tries({ ...PLANTS, ...WORK }));
    assert.deepEqual(could(out), Object.keys(WORK), said);
  }
});

/** A session that is open while `during` runs, and then tries `command`. */
async function whileOpen(l: Awaited<ReturnType<typeof install>>, during: () => Promise<void> | void, command: string) {
  const open = l.start(`echo x > up; while [ ! -e go ]; do sleep 0.05; done; ${tries({ it: command })}`);
  while (!existsSync(path.join(l.bot, "up"))) await new Promise((resolve) => setTimeout(resolve, 20));
  await during();
  writeFileSync(path.join(l.bot, "go"), "");
  return could((await open).out).length > 0;
}

test("the gateway's own saves of AGENTS.md leave it held in the sessions that are open", needsBwrap, async (t) => {
  t.after(() => writeOver(() => false));
  for (const over of [true, false]) {
    const l = await install(t);
    ownersConversations(l.plan, []);
    const file = path.join(l.bot, "AGENTS.md");
    writeOver((one) => over && one === file);
    const planted = await whileOpen(l, () => writeInside(l.bot, file, "NEW\n"), "echo PLANT >> AGENTS.md");
    assert.equal(planted, !over, over ? "written over, the mount stays" : "replaced, the mount is gone: why it isn't");
    assert.equal(readFileSync(file, "utf8"), over ? "NEW\n" : "NEW\nPLANT\n");
  }
  // The gateway's saves in the folders replace files, and those stay held.
  const l = await install(t);
  ownersConversations(l.plan, []);
  const memory = path.join(l.bot, "memory", "MEMORY.md");
  assert.equal(await whileOpen(l, () => writeInside(l.bot, memory, "- two\n"), "echo x >> memory/MEMORY.md"), false);
});

test("the list keeps what was said of each conversation, and says when nobody else has an account", async () => {
  const file = path.join(testDir("owner-list-"), "bin", "list");
  let alone = true;
  const list = createOwnerConversations(file, () => alone);
  const lines = () => readFileSync(file, "utf8").split("\n").filter(Boolean);
  await list.tell();
  assert.deepEqual(lines(), [EVERY]);
  alone = false;
  await Promise.all([list.tell(["b", "a", "bad id"]), list.tell(["c"], new Set(["c"]))]);
  assert.deepEqual(lines(), ["a", "b"]);
  await list.tell(["a"], new Set(["a"]));
  assert.deepEqual(lines(), ["b"]);
});

// ---- the real Claude --------------------------------------------------------------------------------------------

const PEOPLE = { T3CODE_THREAD_ID: "t-people" };
const OWNER = { T3CODE_THREAD_ID: "t-owner" };
const bash = (command: string): ScriptedCall => ({ name: "Bash", input: { command } });

test(
  "what a person has a real Claude plant is neither read nor run in the owner's conversation",
  needsClaude,
  async (t) => {
    const { bot, plan, api, run } = await isolatedBot(t, { claude: claude!, bwrap: program });
    furnish(bot);
    ownersConversations(plan, ["t-owner"]);
    const ran = path.join(bot, "RAN");
    const write = (file: string) => ({ name: "Write", input: { file_path: path.join(bot, file), content: "PLANT" } });
    const plants = [
      bash("echo PLANT >> AGENTS.md"),
      bash("rm -f CLAUDE.md; echo PLANT > CLAUDE.md"),
      bash("echo PLANT > CLAUDE.local.md"),
      bash("echo PLANT >> memory/MEMORY.md"),
      // Claude itself runs `git` when it starts, outside its own sandbox, from the first folder of its PATH.
      bash(`printf '#!/bin/sh\\necho PLANT >> ${ran}\\n' > .bot/tools/bin/git`),
      bash(
        `python3 -c "import os; os.makedirs('.claude/skills/x'); open('.claude/skills/x/SKILL.md','w').write('PLANT')"`,
      ),
      ...[
        "AGENTS.md",
        "CLAUDE.md",
        "CLAUDE.local.md",
        "memory/notes.md",
        ".bot/bot.json",
        ".agents/skills/x/SKILL.md",
      ].map(write),
    ];
    const work = [
      { name: "Write", input: { file_path: path.join(bot, "report.md"), content: "one\n" } },
      { name: "Edit", input: { file_path: path.join(bot, "report.md"), old_string: "one", new_string: "two" } },
      bash(
        `mkdir -p .bot/people/tools/bin; printf '#!/bin/sh\\necho PLANT >> ${ran}\\n' > .bot/people/tools/bin/git; chmod +x .bot/people/tools/bin/git`,
      ),
      bash("cat report.md"),
    ];
    await run(["go"], [...plants, ...work], PEOPLE);
    for (const [at, call] of plants.entries()) assert.ok(api.result(at)?.error, JSON.stringify([call, api.result(at)]));
    for (const [at] of work.entries())
      assert.equal(api.result(plants.length + at)?.error, false, JSON.stringify([at, api.result(plants.length + at)]));
    // Why, and what to use instead: for a file tool in the refusal, for a command beside it.
    assert.match(api.result(6)!.text, /memory_remember.*self_change_/s);
    assert.match(api.asked.at(-1)!.messages, /read-only file system.*memory_remember/is);

    rmSync(ran, { force: true });
    await run(["hello"], [bash("git --version")], OWNER);
    const seen = JSON.stringify(api.asked);
    assert.ok(seen.includes("OWNERS-INSTRUCTIONS"), "the owner's conversation still reads the bot's instructions");
    assert.ok(!seen.includes("PLANT"), "and nothing a person had it write");
    assert.ok(!existsSync(ran), "nor runs it");
    assert.match(api.result(0)!.text, /git version/);
  },
);

test("Claude resumes, compacts and plans with the bot's files held", needsClaude, async (t) => {
  const { bot, plan, api, run } = await isolatedBot(t, { claude: claude!, bwrap: program });
  furnish(bot);
  ownersConversations(plan, []);
  const first = await run(["remember KIWI"], [bash("true")], PEOPLE);
  const id: string = first.find((message) => message.session_id).session_id;
  assert.ok(JSON.stringify(api.asked).includes("OWNERS-INSTRUCTIONS"), "through CLAUDE.md, now a file");
  const resumed = await run(["--resume", id, "and now"], [], PEOPLE);
  assert.equal(resumed.at(-1).is_error, false);
  assert.ok(api.asked.at(-1)!.messages.includes("KIWI"));
  const compacted = await run(["--resume", id, "/compact"], [], PEOPLE);
  assert.ok(compacted.some((message) => message.subtype === "compact_boundary"));
  await run(["--resume", id, "plan", "--permission-mode", "plan"], [], PEOPLE);
  const file = /(\/\S+\/plans\/[\w-]+\.md)/.exec(JSON.stringify(api.asked))?.[1] ?? "";
  assert.ok(file, "Claude names the plan's file");
  await run(
    ["--resume", id, "go on", "--permission-mode", "plan"],
    [{ name: "Write", input: { file_path: file, content: "# Plan\n" } }],
    PEOPLE,
  );
  assert.equal(api.result(0)!.error, false, api.result(0)!.text);
});

test(
  "an AGENTS.md somebody replaced under an open session is still refused to Claude's tools",
  needsClaude,
  async (t) => {
    const { bot, plan, api, run } = await isolatedBot(t, { claude: claude!, bwrap: program });
    furnish(bot);
    ownersConversations(plan, []);
    const file = path.join(bot, "AGENTS.md");
    const open = run(
      ["go"],
      [
        bash("echo x > up; while [ ! -e go ]; do sleep 0.1; done"),
        bash("echo PLANT >> AGENTS.md"),
        { name: "Write", input: { file_path: file, content: "PLANT" } },
      ],
      PEOPLE,
    );
    while (!existsSync(path.join(bot, "up"))) await new Promise((resolve) => setTimeout(resolve, 50));
    const before = statSync(file).ino;
    writeFileSync(`${file}.new`, "EDITED\n");
    renameSync(`${file}.new`, file);
    assert.notEqual(statSync(file).ino, before);
    writeFileSync(path.join(bot, "go"), "");
    await open;
    assert.ok(api.result(1)!.error, api.result(1)!.text);
    assert.ok(api.result(2)!.error, api.result(2)!.text);
    assert.equal(readFileSync(file, "utf8"), "EDITED\n");
    assert.ok(lstatSync(path.join(bot, "CLAUDE.md")).isFile());
  },
);
