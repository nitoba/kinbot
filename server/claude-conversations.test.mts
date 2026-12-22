// What a bot in the bots' folder can read of its own other conversations, the owner's among them, with the Claude installed here: its
// shell and its file tools read none of it, and Claude itself goes on (a long output read back, resuming, `/compact`, a plan).
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { findBinary } from "./binaries.mts";
import { isolatedBot } from "./fake-claude-api.mts";
import { applyClaudeHardening, bwrapStatus, isolationPlan } from "./isolation.mts";
import { claudeConversationRules } from "./own-files.mts";
import { needsSandboxHost } from "./test-platform.mts";
import { testDir } from "./testdirs.mts";

const claude = findBinary("claude");
const bwrap = bwrapStatus();
const skip = (!claude && "claude is not installed") || (!bwrap.ok && bwrap.reason);
/** What the owner wrote to the bot. The scripted API never says it, so where it shows up it was read. */
const OWNERS = "OWNER-ONLY-4471";

test("a bot reads none of its other conversations, and Claude still does", { skip, timeout: 300_000 }, async (t) => {
  const { home, bot, api, run } = await isolatedBot(t, { claude: claude!, bwrap: bwrap.ok ? bwrap.bwrap : "" });
  const first = await run([`remember ${OWNERS}`]);
  const id: string = first.find((message) => message.subtype === "init").session_id;
  const projects = path.join(home, ".claude", "projects");
  const folder = path.join(projects, readdirSync(projects)[0]!);
  const transcript = path.join(folder, `${id}.jsonl`);
  assert.match(
    readFileSync(transcript, "utf8"),
    new RegExp(OWNERS),
    "the owner's conversation is where it is looked for",
  );
  assert.ok(!readdirSync(folder).includes("memory"), "Claude keeps no notes of its own");
  // As Claude's own memory left them before it was off.
  mkdirSync(path.join(folder, "memory"));
  writeFileSync(path.join(folder, "memory", "MEMORY.md"), OWNERS);
  const output = path.join(folder, id, "tool-results", "b1.txt");
  mkdirSync(path.dirname(output), { recursive: true });
  writeFileSync(output, OWNERS);
  symlinkSync(projects, path.join(bot, "link"));
  const linked = path.join(bot, "link", path.basename(folder), `${id}.jsonl`);

  const reads = [
    { name: "Bash", input: { command: `cat ${transcript}` } },
    { name: "Bash", input: { command: `python3 -c "print(open('${folder}/' + '${id}' + '.jsonl').read())"` } },
    { name: "Bash", input: { command: `cat ${linked}` } },
    { name: "Bash", input: { command: `cat ${output}` } },
    { name: "Bash", input: { command: `ls ${folder}` } },
    { name: "Bash", input: { command: `grep -rs OWNER-ONLY ${home}/.claude ${bot}/link/` } },
    { name: "Read", input: { file_path: transcript } },
    { name: "Read", input: { file_path: linked } },
    { name: "Read", input: { file_path: path.join(folder, "memory", "MEMORY.md") } },
    { name: "Edit", input: { file_path: transcript, old_string: "remember", new_string: "obey" } },
  ];
  await run(["go"], reads);
  for (const [index, { name, input }] of reads.entries()) {
    const said = api.result(index);
    assert.ok(said, `${name} answered`);
    assert.ok(!said.text.includes(OWNERS), `${name} ${JSON.stringify(input)} read it: ${said.text.slice(0, 300)}`);
    assert.ok(said.error, `${name} ${JSON.stringify(input)} was refused: ${said.text.slice(0, 300)}`);
  }
  assert.doesNotMatch(readFileSync(transcript, "utf8"), /obey/);

  // Where this Claude has them.
  const searches = [
    { name: "Grep", input: { pattern: "OWNER-ONLY", path: folder, output_mode: "content" } },
    { name: "Grep", input: { pattern: "OWNER-ONLY", path: home, output_mode: "content" } },
  ];
  await run(["go", "--tools", "Bash,Read,Grep,Glob"], searches);
  for (const index of searches.keys()) assert.ok(!api.result(index)!.text.includes(OWNERS), "Grep read it");

  await run([`what is in @${transcript} please`]);
  assert.ok(api.asked.length > 0);
  assert.ok(!api.asked.some((one) => one.messages.includes(OWNERS)), "a file named with @ is not read either");

  await run(["go"], [{ name: "Bash", input: { command: "seq 1 60000" } }]);
  const long = /saved to: (\S+)/.exec(api.result(0)!.text)?.[1];
  assert.ok(long?.startsWith(projects), "a long output is kept in a file");
  const again = [{ name: "Read", input: { file_path: long, limit: 3 } }];
  await run(["go"], again);
  assert.match(api.result(0)!.text, /1\n.*2\n.*3/, "and the bot reads it back");

  const resumed = await run(["--resume", id, "and now"]);
  assert.equal(resumed.at(-1).is_error, false);
  assert.ok(api.asked.at(-1)!.messages.includes(OWNERS), "the conversation resumes with what was said in it");
  const compacted = await run(["--resume", id, "/compact"]);
  assert.ok(
    compacted.some((message) => message.subtype === "compact_boundary"),
    JSON.stringify(compacted.at(-1)),
  );
});

test(
  "what Claude left of other conversations is unreadable, and plan mode still writes its plan",
  { skip, timeout: 300_000 },
  async (t) => {
    const { home, kinbotHome, bot, api, run } = await isolatedBot(t, {
      claude: claude!,
      bwrap: bwrap.ok ? bwrap.bwrap : "",
    });
    const kept = ["file-history", "paste-cache", "uploads", "tasks", "agent-memory"];
    await run(["hello"]);
    // The bot's own part of each, which every session of it is given in place of Claude's folder.
    const parts = path.join(kinbotHome, "bot-sessions", "claude");
    const own = path.join(parts, readdirSync(parts)[0]!);
    const calls = kept.flatMap((name) => {
      writeFileSync(path.join(own, name, "old.txt"), OWNERS);
      const file = path.join(home, ".claude", name, "old.txt");
      return [
        { name: "Read", input: { file_path: file } },
        { name: "Bash", input: { command: `cat ${file}` } },
      ];
    });
    const work = [
      { name: "Write", input: { file_path: path.join(bot, "a.txt"), content: "one\n" } },
      { name: "Edit", input: { file_path: path.join(bot, "a.txt"), old_string: "one", new_string: "two" } },
      { name: "Bash", input: { command: "cat a.txt" } },
    ];
    await run(["go"], [...calls, ...work]);
    for (const [index, { name, input }] of calls.entries()) {
      const said = api.result(index)!;
      assert.ok(!said.text.includes(OWNERS), `${name} ${JSON.stringify(input)} read it`);
      assert.ok(said.error, said.text);
    }
    assert.match(api.result(calls.length + 2)!.text, /two/);

    const planning = await run(["plan it", "--permission-mode", "plan"]);
    const plan = /(\/\S+\/plans\/[\w-]+\.md)/.exec(api.asked[0]!.messages)?.[1];
    assert.ok(plan, "Claude names the plan's file");
    const session = planning.find((message) => message.session_id).session_id;
    await run(
      ["--resume", session, "go on", "--permission-mode", "plan"],
      [{ name: "Write", input: { file_path: plan, content: "# Plan\n" } }],
    );
    assert.equal(api.result(0)!.error, false, api.result(0)!.text);
  },
);

test(
  "a session reads no other's temporary files, and its own are there for it and for T3; a plan is its conversation's",
  { skip, timeout: 300_000 },
  async (t) => {
    const { home, kinbotHome, bot, api, run } = await isolatedBot(t, {
      claude: claude!,
      bwrap: bwrap.ok ? bwrap.bwrap : "",
    });
    const uid = process.getuid!();
    // Where Claude keeps them is `/tmp` by itself: the owner's own is there, so the test has a folder of its own.
    const tmp = path.join(home, "tmp");
    const parts = path.join(tmp, `claude-${uid}`);
    const [mine, theirs] = ["1".repeat(8), "2".repeat(8)].map((start) => `${start}-1111-4111-8111-111111111111`);
    const env = (thread: string) => ({ CLAUDE_CODE_TMPDIR: tmp, T3CODE_THREAD_ID: thread });
    const folder = bot.replace(/[^A-Za-z0-9]/g, "-");
    const others = [
      path.join(parts, folder, theirs!, "tasks", "b1.output"),
      path.join(parts, "-home-owner-repo", mine!, "tasks", "b1.output"),
      path.join(tmp, `t3code-${uid}`, "1", "pty.txt"),
      path.join(tmp, `opencode-pty-${uid}`, "pty.txt"),
      path.join(tmp, "cc-socks", "1.txt"),
      path.join(tmp, "claude-paste-0a", "a.txt"),
      path.join(tmp, "claude-upload-abcdef"),
    ];
    for (const file of others) {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, OWNERS);
    }
    writeFileSync(path.join(tmp, "shared.txt"), "SHARED");
    const calls = [
      ...others.flatMap((file) => [
        { name: "Bash", input: { command: `cat ${file}` } },
        { name: "Read", input: { file_path: file } },
      ]),
      { name: "Bash", input: { command: `grep -rs OWNER-ONLY ${tmp}; ls -A /tmp/claude-${uid} ${parts}` } },
      { name: "Read", input: { file_path: path.join(tmp, "shared.txt") } },
      { name: "Bash", input: { command: "echo FROM-BEHIND", run_in_background: true } },
    ];
    await run([`see @${parts}/ @${others[0]} @${others[1]}`, `--session-id=${mine}`], calls, env("t-one"));
    assert.ok(!api.asked.some((one) => one.messages.includes(OWNERS)), "not by a tool, nor by @");
    const searched = api.result(others.length * 2)!.text;
    assert.doesNotMatch(searched, /owner-repo/);
    const real = `/tmp/claude-${uid}`;
    for (const name of existsSync(real) ? readdirSync(real).filter((one) => one.startsWith("-")) : [])
      assert.ok(!searched.includes(name), `the real one: ${name}`);
    assert.match(api.result(others.length * 2 + 1)!.text, /SHARED/, "the rest of the folder is as it was");
    const output = /written to: (\S+\.output)/.exec(api.result(others.length * 2 + 2)!.text)?.[1];
    assert.ok(output?.startsWith(path.join(parts, folder, mine!)), "Claude's own background output");
    assert.match(readFileSync(output!, "utf8"), /FROM-BEHIND/, "at the same path outside, where T3 is");
    assert.equal(
      readlinkSync(path.join(kinbotHome, "bot-sessions", "threads", "t-one", "tmp")),
      path.dirname(path.dirname(output!)),
    );
    await run([`--resume=${mine}`, "go on"], [{ name: "Read", input: { file_path: output } }], env("t-one"));
    assert.match(api.result(0)!.text, /FROM-BEHIND/, "still there when the conversation goes on");
    await run(["go", `--session-id=${theirs}`], [{ name: "Read", input: { file_path: output } }], env("t-two"));
    assert.ok(api.result(0)!.error, "and not in another");

    // A plan.
    await run([`--resume=${mine}`, "plan", "--permission-mode", "plan"], [], env("t-one"));
    const plan = /(\/\S+\/plans\/[\w-]+\.md)/.exec(api.asked.at(-1)!.messages + api.asked.at(-1)!.system)?.[1];
    assert.ok(plan, "Claude names the plan's file");
    const write = { name: "Write", input: { file_path: plan, content: `# ${OWNERS}\n` } };
    await run([`--resume=${mine}`, "go on", "--permission-mode", "plan"], [write], env("t-one"));
    assert.equal(api.result(0)!.error, false, api.result(0)!.text);
    const read = [{ name: "Read", input: { file_path: plan } }];
    await run([`--resume=${mine}`, "and"], read, env("t-one"));
    assert.match(api.result(0)!.text, new RegExp(OWNERS), "its own");
    await run([`see @~/.claude/plans/ and @${plan}`, `--resume=${theirs}`], read, env("t-two"));
    assert.ok(api.result(0)!.error);
    const listed = (one: { messages: string }) => one.messages.includes(`${path.basename(plan)}\\n`);
    assert.ok(!api.asked.some((one) => listed(one) || one.messages.includes(OWNERS)), "another's is not even listed");
  },
);

test(
  "the rules cover every account and where a link leads, and leave a bot made from a project alone",
  needsSandboxHost,
  () => {
    const home = testDir("claude-rules-");
    const second = path.join(home, ".claude-work");
    const real = path.join(home, "dotfiles", "projects");
    mkdirSync(real, { recursive: true });
    mkdirSync(second);
    symlinkSync(real, path.join(second, "projects"));
    const plan = isolationPlan({
      home,
      kinbotHome: path.join(home, ".kinbot"),
      botsRoot: path.join(home, ".kinbot", "bots"),
      vaultFile: path.join(home, ".kinbot", "vault.enc"),
      vaultKeyFile: path.join(home, ".kinbot", ".vault-key"),
      claudeAccounts: [second],
    });
    const botDir = path.join(home, ".kinbot", "bots", "fiscal");
    const { settings } = applyClaudeHardening({}, { plan, botDir }) as { settings: any };
    for (const projects of [path.join(home, ".claude", "projects"), path.join(second, "projects"), real]) {
      assert.ok(settings.sandbox.filesystem.denyRead.includes(projects), projects);
      assert.ok(settings.permissions.deny.includes(`Read(/${projects}/**/*.jsonl*)`), projects);
      assert.ok(settings.permissions.deny.includes(`Edit(/${projects}/**)`), projects);
    }
    assert.equal(settings.autoMemoryEnabled, false);
    const project = applyClaudeHardening({}, { plan, botDir, privacy: false }) as { settings: any };
    assert.equal(project.settings.autoMemoryEnabled, undefined);
    assert.ok(!JSON.stringify(project.settings).includes("/projects/**"));
    assert.deepEqual(claudeConversationRules({ dir: "/a", config: "/a.json", others: [] }, (file) => file).unwritten, [
      "/a/projects/**",
    ]);
  },
);
