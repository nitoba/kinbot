// What a session finds of a bot's memory (`people-lock.mts`, `own-memory.mts`), with real bubblewrap and, where it is installed, the real
// Claude: a conversation with people finds none of it but what `AGENTS.md` says to everybody, and one of the owner's has a key of its own.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { findBinary } from "./binaries.mts";
import { writeContextSnapshot } from "./bot-placement.mts";
import { createNodeSync } from "./node-sync.mts";
import { writeOver } from "./safe-write.mts";
import { createWriteOver } from "./written-over.mts";
import { isolatedBot, type ScriptedCall } from "./fake-claude-api.mts";
import { bwrapStatus } from "./isolation.mts";
import { OWN_MEMORY_METHOD } from "./isolation-guard.mts";
import { ownMemoryText } from "./own-memory.mts";
import { could, install, ownersConversations, tries } from "./people-lock-testkit.mts";

const bwrap = bwrapStatus();
const claude = findBinary("claude");
const needsBwrap = { skip: !bwrap.ok && bwrap.reason, timeout: 120_000 };
const needsClaude = { skip: (!claude && "claude is not installed") || (!bwrap.ok && bwrap.reason), timeout: 300_000 };

const MEMORY = "# Atlas\n\nBe kind.\n\n<memory>\n### This Bot (memory/MEMORY.md)\n- SECRET one\n</memory>\n\nAfter.\n";
const apart = (l: { plan: { memoryApart: string }; bot: string }, yes: boolean) =>
  writeFileSync(l.plan.memoryApart, yes ? `${l.bot}\n` : "");

test(
  "a conversation with people finds nothing the bot remembers in its folder, nor in its history",
  needsBwrap,
  async (t) => {
    const l = await install(t, (id) => id === "t-owner");
    ownersConversations(l.plan, ["t-owner"]);
    mkdirSync(path.join(l.bot, "memory", "notes"));
    writeFileSync(path.join(l.bot, "memory", "MEMORY.md"), "- SECRET one\n");
    writeFileSync(path.join(l.bot, "memory", "log.md"), "- SECRET two\n");
    writeFileSync(path.join(l.bot, "memory", "notes", "a.md"), "- SECRET three\n");
    writeFileSync(path.join(l.bot, ".bot", "routines", "r.md"), "SECRET four\n");
    writeFileSync(path.join(l.bot, ".bot", "last-context.md"), "You: SECRET six\n");
    writeFileSync(path.join(l.bot, "AGENTS.md"), MEMORY);
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: l.bot, stdio: "ignore" });
    git("init", "-q");
    git("add", "-f", "-A");
    git("commit", "-q", "-m", "SECRET five");
    const look = `cat AGENTS.md; grep -rs SECRET . ; git log --all --format=%s 2>/dev/null; git show HEAD:memory/log.md 2>/dev/null; cat ${l.plan.memoryApart}`;
    for (const separated of [false, true]) {
      apart(l, separated);
      const people = await l.start(look, { thread: "t-people" });
      assert.equal(people.code, 0, people.said);
      assert.match(people.out, /Be kind\.[\s\S]*After\./, "its instructions are there");
      // Told apart, what AGENTS.md says is for everybody; until then nothing of the bot's memory is.
      assert.equal((people.out.match(/SECRET/g) ?? []).length, separated ? 2 : 0, people.out);
      const owner = await l.start(look, { thread: "t-owner" });
      assert.ok(
        ["SECRET two", "SECRET three", "SECRET four"].every((one) => owner.out.includes(one)),
        owner.out,
      );
    }
    const { out, said } = await l.start(
      tries({
        memory: "echo x > memory/a",
        routine: "echo x > .bot/routines/a",
        git: "echo x > .git/a",
        work: "echo x > a",
      }),
      { thread: "t-people" },
    );
    assert.deepEqual(could(out), ["work"], said);
    assert.equal(readFileSync(path.join(l.bot, "AGENTS.md"), "utf8"), MEMORY, "the file itself is as it was");
  },
);

test(
  "a worktree's copy of the instructions, as some old commit had it, never says what the bot remembers",
  needsBwrap,
  async (t) => {
    const l = await install(t, (id) => id === "t-owner");
    ownersConversations(l.plan, ["t-owner"]);
    apart(l, true);
    writeFileSync(path.join(l.bot, "AGENTS.md"), MEMORY.replace("SECRET one", "COMMON one"));
    const tree = path.join(l.home, ".t3", "worktrees", "p", "b");
    mkdirSync(tree, { recursive: true });
    writeFileSync(path.join(tree, "AGENTS.md"), MEMORY);
    writeFileSync(l.plan.botWorktrees, `${tree}\t${l.bot}\n`);
    const { out, said } = await l.start(`cat AGENTS.md; echo ---; cat ${l.bot}/AGENTS.md`, {
      cwd: tree,
      thread: "t-people",
    });
    assert.match(out, /Be kind[\s\S]*---[\s\S]*COMMON one/, said);
    assert.doesNotMatch(out, /SECRET/);
  },
);

test(
  "the owner's last words stay hidden in a session that was open before they were written",
  needsBwrap,
  async (t) => {
    const l = await install(t, () => false);
    ownersConversations(l.plan, ["t-owner"]);
    const file = path.join(l.bot, ".bot", "last-context.md");
    assert.ok(!existsSync(file));
    writeOver(createWriteOver({ which: (one) => one === file, keep: path.join(l.home, "saves") }));
    t.after(() => writeOver(null));
    const look = "cat .bot/last-context.md; grep -rs SECRET .bot";
    const running = l.start(
      `touch ready; n=0; while [ ! -e go ] && [ $n -lt 400 ]; do sleep 0.05; n=$((n+1)); done; ${look}; echo done`,
      {
        thread: "t-people",
      },
    );
    while (!existsSync(path.join(l.bot, "ready"))) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(statSync(file).size, 0);
    assert.ok(statSync(file).mtimeMs < Date.parse("2000-01-01"), "older than any another computer has");
    await writeContextSnapshot(l.bot, "You: SECRET one");
    await writeContextSnapshot(l.bot, "You: SECRET two, and longer");
    const sync = createNodeSync({
      botsRoot: path.dirname(l.bot),
      appDir: path.join(l.home, "app"),
      vaultFile: path.join(l.home, "v"),
      vaultKeyFile: path.join(l.home, "k"),
      sessionSecretFile: path.join(l.home, "s"),
    });
    const theirs = Buffer.from("You: SECRET three");
    assert.equal(await sync.applyIncomingFile("alpha/.bot/last-context.md", theirs, Date.now() + 60_000), true);
    assert.match(readFileSync(file, "utf8"), /SECRET three/);
    writeFileSync(path.join(l.bot, "go"), "");
    const { out, said } = await running;
    assert.equal(out.trim(), "done", said);
  },
);

test("only a conversation of the owner's with a bot whose memory is in two parts has a key", needsBwrap, async (t) => {
  let answer: unknown;
  const l = await install(t, (id) => (answer === undefined ? undefined : id === "t-owner" && answer));
  ownersConversations(l.plan, ["t-owner"]);
  const settings = path.join(l.home, ".claude", "settings.json");
  mkdirSync(path.dirname(settings), { recursive: true });
  writeFileSync(settings, "{}");
  const session = async (thread: string) => {
    l.asked.length = 0;
    const { out, said } = await l.start(`echo "key=$KINBOT_CONVERSATION"; cat ${settings}`, { thread });
    return {
      key: /^key=(.*)$/m.exec(out)![1]!,
      hook: out.includes(`ask ${l.bot}/.mcp.json`),
      asked: l.asked[0]?.key,
      said,
    };
  };
  apart(l, false);
  answer = true;
  assert.deepEqual(await session("t-owner"), { key: "", hook: false, asked: undefined, said: "" });
  apart(l, true);
  const one = await session("t-owner");
  assert.match(one.key, /^[0-9a-f]{64}$/);
  assert.deepEqual([one.hook, one.asked, one.said], [true, one.key, ""], "the gateway was told the same one");
  assert.notEqual((await session("t-owner")).key, one.key, "new for each session");
  const people = await session("t-people");
  assert.deepEqual([people.key, people.hook], ["", false]);
  assert.doesNotMatch(readFileSync(l.plan.peopleSettings, "utf8"), /--memory|SessionStart/);
  // Without an answer the list says whose it is; the key it has then opens nothing, and the session says that.
  answer = undefined;
  assert.equal((await session("t-owner")).hook, true);
  assert.equal((await session("t-new")).key, "");
  // One of the owner's that hears only what is common has no key and no hook: nothing to wait for and nothing to say.
  answer = "common";
  const room = await session("t-owner");
  assert.deepEqual([room.key, room.hook, room.said], ["", false, ""]);
  // One T3 handed over in its environment is worth nothing in a conversation with people.
  process.env.KINBOT_CONVERSATION = "planted";
  t.after(() => delete process.env.KINBOT_CONVERSATION);
  assert.equal((await session("t-people")).key, "");
});

test("a wrapper where nobody else has an account asks nothing and gives no key", needsBwrap, async (t) => {
  const l = await install(t, () => true);
  ownersConversations(l.plan);
  const { out } = await l.start('echo "key=$KINBOT_CONVERSATION"', { thread: "t-owner" });
  assert.equal(out, "key=\n");
  assert.equal(l.asked.length, 0);
  assert.ok(!existsSync(l.plan.memoryApart));
});

test(
  "the real Claude hears the owner's part at its start, when it resumes and after /compact, and says when it didn't come",
  needsClaude,
  async (t) => {
    let lines: string | null = "- OWNERS one";
    let slow = 0;
    const keys = new Map<string, string>();
    const calls: { method: string; key: unknown }[] = [];
    const { bot, plan, api, run } = await isolatedBot(t, {
      claude: claude!,
      bwrap: bwrap.ok ? bwrap.bwrap : "",
      gateway: ({ path: at, body, headers }) => {
        if (at === "/mcp/t3/whose") {
          if (body.key && body.threadId === "t-owner") keys.set(body.key, body.threadId);
          return { owner: body.threadId === "t-owner" };
        }
        const reply = (result: unknown) => ({ jsonrpc: "2.0", id: body.id, result });
        if (body.method === OWN_MEMORY_METHOD) {
          if (slow-- > 0) return undefined; // restarting
          const text = lines !== null && keys.has(body.params.conversation) ? ownMemoryText(lines) : null;
          return reply({ text });
        }
        if (body.method === "initialize")
          return reply({
            protocolVersion: "2025-06-18",
            capabilities: { tools: {} },
            serverInfo: { name: "bot", version: "1" },
          });
        if (body.method === "tools/list")
          return reply({ tools: [{ name: "memory_search", description: "x", inputSchema: { type: "object" } }] });
        if (body.method === "tools/call") {
          calls.push({ method: body.params.name, key: headers["x-kinbot-conversation"] });
          return reply({ content: [{ type: "text", text: "found" }] });
        }
        return reply({});
      },
    });
    ownersConversations(plan, ["t-owner"]);
    writeFileSync(path.join(bot, "AGENTS.md"), "Hello\n");
    writeFileSync(plan.memoryApart, `${bot}\n`);
    const owner = { T3CODE_THREAD_ID: "t-owner" };
    const heard = () => api.asked.at(-1)!.messages;
    const search: ScriptedCall[] = [{ name: "mcp__bot__memory_search", input: {} }];

    const first = await run(["hello"], search, owner);
    assert.match(heard(), /OWNERS one/);
    assert.equal(calls.length, 1);
    assert.ok(keys.has(String(calls[0]!.key)), "the bot's own server is told which conversation calls");
    const id = first.find((message) => message.session_id).session_id;

    lines = "- OWNERS two";
    await run(["--resume", id, "again"], [], owner);
    assert.match(heard(), /OWNERS two/);
    // Why a conversation people come into starts over instead of going on: ending the session leaves what it had loaded.
    assert.match(heard(), /OWNERS one/, "what an earlier session loaded comes back with the conversation");
    lines = "- OWNERS three";
    const compacted = await run(["--resume", id, "/compact"], [], owner);
    assert.ok(compacted.some((message) => message.subtype === "compact_boundary"));
    lines = "- OWNERS four";
    await run(["--resume", id, "and now"], [], owner);
    assert.match(heard(), /OWNERS three[\s\S]*OWNERS four/, "said again after the compaction, and at the next start");

    // As long as Claude takes whole: the most the gateway gives.
    lines = Array.from({ length: 150 }, (_, at) => `- ${String(at).padStart(3, "0")} ${"x".repeat(44)}`).join("\n");
    assert.ok(lines.length > 7_400);
    await run(["long"], [], owner);
    assert.match(heard(), /- 000 x[\s\S]*- 149 x{44}/);

    slow = 2;
    lines = "- OWNERS five";
    await run(["slow"], [], owner);
    assert.match(heard(), /OWNERS five/, "a gateway that is restarting is asked again");
    lines = null;
    const started = Date.now();
    await run(["none"], [], owner);
    assert.match(heard(), /started without some of it/, "the bot is told, and says it");
    assert.doesNotMatch(heard(), /OWNERS/);
    assert.ok(Date.now() - started < 12_000, "and the session starts all the same");

    lines = "- OWNERS six";
    calls.length = 0;
    await run(["hi"], search, { T3CODE_THREAD_ID: "t-people" });
    assert.doesNotMatch(heard(), /OWNERS|own-memory|started without/, "with people, not a word");
    assert.equal(calls[0]?.key || "", "");
  },
);
