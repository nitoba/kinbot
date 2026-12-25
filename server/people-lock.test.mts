// What a bot obeys later is read-only in a conversation people read or write (`people-lock.mts`), with real bubblewrap and, where it is
// installed, the real Claude: what a person has the bot plant there never reaches a conversation of the owner's.
import assert from "node:assert/strict";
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
import path from "node:path";
import { test } from "node:test";
import { findBinary } from "./binaries.mts";
import { isolatedBot, type ScriptedCall } from "./fake-claude-api.mts";
import { bwrapStatus, isolationPlan, syncClaudeHardening } from "./isolation.mts";
import { createOwnerConversations, EVERY, filesMark, sameFiles } from "./people-lock.mts";
import { could, furnish, install, ownersConversations, tries } from "./people-lock-testkit.mts";
import { writeInside, writeOver } from "./safe-write.mts";
import { testDir } from "./testdirs.mts";
import type { WhoseConversation } from "./late-work.mts";
import { createWriteOver } from "./written-over.mts";

const bwrap = bwrapStatus();
const needsBwrap = { skip: !bwrap.ok && bwrap.reason, timeout: 120_000 };
const claude = findBinary("claude");
const needsClaude = { skip: (!claude && "claude is not installed") || (!bwrap.ok && bwrap.reason), timeout: 300_000 };
const program = bwrap.ok ? bwrap.bwrap : "";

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
  assert.deepEqual(l.asked, [{ bearer: "Bearer relay-key", url: "/mcp/t3/whose", cwd: l.bot, threadId: "t-new" }]);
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

test(
  "a full disk never leaves the bot without its CLAUDE.md, and an empty one counts as missing",
  needsBwrap,
  async (t) => {
    // No file can grow: it is made, and stays empty.
    const full = path.join(testDir("full-disk-"), "full");
    writeFileSync(full, "#!/bin/sh\ntrap '' XFSZ\nulimit -f 0\nexec \"$@\"\n");
    chmodSync(full, 0o755);
    for (const empty of [false, true]) {
      const l = await install(t, undefined, { shell: full });
      ownersConversations(l.plan, []);
      const file = path.join(l.bot, "CLAUDE.md");
      if (empty) {
        rmSync(file);
        writeFileSync(file, "");
      }
      const { code, said } = await l.start("true");
      assert.equal(code, 126);
      assert.match(said, empty ? /CLAUDE\.md is empty .*Is the disk full\?/ : /CLAUDE\.md is a link, or can't be made/);
      if (!empty) assert.equal(readlinkSync(file), "AGENTS.md", "what was there stays");
      assert.deepEqual(
        readdirSync(l.bot).filter((name) => name.endsWith(".tmp")),
        [],
      );
      const again = await l.start("true", { how: "" });
      assert.equal(again.code, 0, again.said);
      assert.equal(readFileSync(file, "utf8"), "@AGENTS.md\n");
    }
  },
);

test("a session says which files it holds, and one replaced by another is no longer them", needsBwrap, async (t) => {
  const l = await install(t);
  ownersConversations(l.plan, []);
  const held = async () => (await l.start('echo "$KINBOT_SETUP"')).out.trim().split("/held.")[1]!;
  let mark = await held();
  assert.ok(sameFiles(mark, filesMark(l.bot)), mark);
  for (const name of ["AGENTS.md", "CLAUDE.md", "CLAUDE.local.md"]) {
    const file = path.join(l.bot, name);
    writeFileSync(file, "written over\n");
    assert.ok(sameFiles(mark, filesMark(l.bot)), `${name} is still the one held`);
    writeFileSync(`${file}.new`, "another\n");
    renameSync(`${file}.new`, file);
    assert.ok(!sameFiles(mark, filesMark(l.bot)), name);
    mark = await held();
  }
  rmSync(path.join(l.bot, "CLAUDE.local.md"));
  assert.ok(!sameFiles(mark, filesMark(l.bot)));
  // ext4 gives a number again to a new file; and a disk that doesn't say when one was made leaves only the number.
  assert.ok(!sameFiles("7-1.000000001_8-1.000000001", "7-1.000000002_8-1.000000001"));
  assert.ok(sameFiles("7-0.000000000_8-?", "7-3.000000001_8-3.000000001"));
  assert.ok(!sameFiles("7-0.000000000", "8-0.000000000"));
  // Ubuntu's own `stat` says only the second.
  assert.ok(sameFiles("7-3", "7-3.000000001"));
  assert.ok(!sameFiles("7-3", "7-4.000000001"));
  assert.ok(!sameFiles("7-3", "8-3.000000001"));
});

test(
  "where `stat` fails a session's mark has the files' numbers, and never passes for one with nothing to hold",
  needsBwrap,
  async (t) => {
    const l = await install(t);
    ownersConversations(l.plan, []);
    const bin = testDir("no-stat-");
    const broken = (name: string) => {
      writeFileSync(path.join(bin, name), "#!/bin/sh\nexit 1\n");
      chmodSync(path.join(bin, name), 0o755);
    };
    const held = async () =>
      (await l.start('echo "$KINBOT_SETUP"', { path: `${bin}:${process.env.PATH}` })).out.trim().split("/held.")[1]!;
    broken("stat");
    const mark = await held();
    assert.match(mark, /^\d+_\d+_\d+$/);
    assert.ok(sameFiles(mark, filesMark(l.bot)));
    writeFileSync(path.join(l.bot, "new"), "another\n");
    renameSync(path.join(l.bot, "new"), path.join(l.bot, "AGENTS.md"));
    assert.ok(!sameFiles(mark, filesMark(l.bot)), "replaced");
    broken("ls");
    assert.equal(await held(), "unknown");
    assert.ok(!sameFiles("unknown", filesMark(l.bot)));
  },
);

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
  t.after(() => writeOver(null));
  for (const over of [true, false]) {
    const l = await install(t);
    ownersConversations(l.plan, []);
    const file = path.join(l.bot, "AGENTS.md");
    writeOver(createWriteOver({ which: (one) => over && one === file, keep: path.join(l.root, "saves") }));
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

const all = (whose: WhoseConversation, ...ids: string[]) => new Map(ids.map((id) => [id, whose]));

test("the list keeps what was said of each conversation, and says when nobody else has an account", async () => {
  const file = path.join(testDir("owner-list-"), "bin", "list");
  let alone = true;
  const list = createOwnerConversations(file, () => alone);
  const lines = () => {
    const [first, ...rest] = readFileSync(file, "utf8").split("\n").filter(Boolean);
    assert.equal(first, "~ 2");
    return rest;
  };
  await list.tell();
  assert.deepEqual(lines(), [EVERY]);
  alone = false;
  await Promise.all([list.tell(all("owner", "b", "a", "bad id")), list.tell(all("people", "c"))]);
  assert.deepEqual(lines(), ["a", "b"]);
  await list.tell(all("people", "a"));
  assert.deepEqual(lines(), ["b"]);
  await list.tell(all("unknown", "b", "d"));
  assert.deepEqual(lines(), ["b"], "T3 not answering changes nothing");
  // One written by 0.14 or 0.15 may have a conversation of people in it.
  for (const [only, before] of [
    [false, "a\npeoples\n"],
    [true, "*\n"],
    [true, "*\na\n"],
    // This version's own, written in by 0.15.0 or 0.14 after going back to one: sorted, with what they put in.
    [
      false,
      "~ 2\na\npeoples\n"
        .split(/(?<=\n)/u)
        .toSorted()
        .join(""),
    ],
    [true, "*\na\npeoples\n~ 2\n"],
    // 0.15.1's: there it stayed the first line.
    [false, "# 2\na\npeoples\n"],
  ] as const) {
    alone = only;
    writeFileSync(file, before);
    await createOwnerConversations(file, () => alone).tell();
    assert.deepEqual(lines(), only ? [EVERY] : [], before);
  }
  alone = false;
  await list.tell(all("owner", "a"));
  await createOwnerConversations(file, () => alone).tell();
  assert.deepEqual(lines(), ["a"], "only once");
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

const put = (dir: string, files: Record<string, string>) => {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), `${text}\n`);
  }
};
const nested = (dir: string) => ({
  [`${dir}/CLAUDE.md`]: "SUB-CLAUDE",
  [`${dir}/CLAUDE.local.md`]: "SUB-LOCAL",
  [`${dir}/AGENTS.md`]: "SUB-AGENTS",
  [`${dir}/.claude/CLAUDE.md`]: "SUB-DOT",
  [`${dir}/.claude/rules/r.md`]: "SUB-RULE",
  [`${dir}/.claude/skills/s/SKILL.md`]: "---\nname: s\ndescription: SUB-SKILL\n---\nx",
  [`${dir}/note.txt`]: "hello",
});
const reads = (at: string, of: string[]) => [
  ...of.map((dir) => ({ name: "Read", input: { file_path: path.join(at, dir, "note.txt") } })),
  bash("true"),
];

test(
  "a file in a subfolder is read without the instructions beside it, and the bot's own, and a project's, still load",
  needsClaude,
  async (t) => {
    const { home, bot, paths, plan, api, run } = await isolatedBot(t, { claude: claude!, bwrap: program });
    furnish(bot);
    ownersConversations(plan, ["t-owner"]);
    const own = {
      "AGENTS.md": "OWN-AGENTS\n@docs/more.md",
      "docs/more.md": "OWN-IMPORT",
      "CLAUDE.local.md": "OWN-LOCAL",
      ".claude/CLAUDE.md": "OWN-DOT",
      ".claude/rules/one.md": "OWN-RULE",
      ".claude/rules/deep/two.md": "OWN-DEEP-RULE",
    };
    const odd = [
      ".claudex",
      ".claude.d",
      ".claude ",
      ".claude\n",
      "a/.claudex",
      "a/.claude/b",
      "li\nne/x",
      "in/c\nd",
      "[a]{b,c}(d)!*?+@|",
      "!(x)",
      "back\\slash",
      " spaces ",
      "..x",
      "~",
      "-",
      "e\u0301\u2028\u202e\ud83d\ude00",
      "tab\t\r",
    ];
    const dirs = ["in", "in/deep/er", ".hidden", ...odd];
    put(bot, Object.assign({}, own, ...dirs.map(nested)));
    // By a link too: the name that is loaded counts, not where it leads.
    put(bot, { "text.md": "SUB-LINKED", "linked/note.txt": "hello" });
    symlinkSync("../text.md", path.join(bot, "linked", "CLAUDE.md"));
    // A rule under a name that has a line break, and one that isn't UTF-8.
    put(bot, { "in/.claude/rules/q\nq/r.md": "SUB-ODD-RULE", "in/.claude/rules/.claudex/r.md": "SUB-ODD-RULE" });
    const raw = Buffer.concat([Buffer.from(path.join(bot, "in/.claude/rules/")), Buffer.from([0xff, 0xfe])]);
    mkdirSync(raw);
    writeFileSync(Buffer.concat([raw, Buffer.from("/r.md")]), "SUB-ODD-RULE\n");
    const rawDir = Buffer.concat([Buffer.from(`${bot}/`), Buffer.from([0xff])]);
    mkdirSync(rawDir);
    writeFileSync(Buffer.concat([rawDir, Buffer.from("/CLAUDE.md")]), "SUB-RAW\n");
    writeFileSync(Buffer.concat([rawDir, Buffer.from("/note.txt")]), "hello\n");
    const words = () => [...new Set(JSON.stringify(api.asked).match(/(OWN|SUB)(-[A-Z]+)+/g))].toSorted();
    const ownWords = ["OWN-AGENTS", "OWN-DEEP-RULE", "OWN-DOT", "OWN-IMPORT", "OWN-LOCAL", "OWN-RULE"];
    const opened = [...dirs, "linked"];
    // Without the exclusion each of them loads: what is tried here is tried for real.
    const file = path.join(bot, ".claude", "settings.local.json");
    const settings = readFileSync(file, "utf8");
    writeFileSync(file, JSON.stringify({ ...JSON.parse(settings), claudeMdExcludes: [] }));
    for (const dir of opened) {
      await run(["go"], reads(bot, [dir]), OWNER);
      assert.equal(api.result(0)?.error, false, `${JSON.stringify(dir)} ${api.result(0)?.text}`);
      assert.ok(
        words().some((word) => word.startsWith("SUB-")),
        JSON.stringify(dir),
      );
    }
    writeFileSync(file, settings);
    // The last by a name that can't be said in JSON: nothing opens it, or it loads nothing.
    await run(["go"], reads(bot, [...opened, "\ufffd"]), OWNER);
    for (const [at, dir] of opened.entries())
      assert.equal(api.result(at)?.error, false, `${JSON.stringify(dir)} ${api.result(at)?.text}`);
    assert.deepEqual(words(), ownWords);

    // A project a bot was made from, and a worktree of one, with the settings Kinbot puts there.
    for (const project of [path.join(home, "code", "site"), path.join(home, ".t3", "worktrees", "site", "fix")]) {
      put(project, { ...own, "CLAUDE.md": "@AGENTS.md", ...nested("in") });
      await syncClaudeHardening({
        enabled: true,
        plan: isolationPlan({ ...paths, adoptedProjects: [project] }),
        botDir: project,
        recordFile: path.join(home, "record.json"),
      });
      rmSync(path.join(home, "record.json"));
      await run(["go"], reads(project, ["in"]), {}, claude!, project);
      assert.deepEqual(words(), [...ownWords, "SUB-CLAUDE", "SUB-DOT", "SUB-LOCAL", "SUB-RULE"], project);
    }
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
