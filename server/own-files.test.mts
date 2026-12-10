// (#178) What a bot's session reads of T3's attachments, the files the user typed for `request_secret` and Claude's own folder: only
// what is its own. With real bubblewrap, a made up HOME and a made up `claude`; the relay is the real one. Skipped where bubblewrap can't start.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { linkSecret, secretNames, sweepThreadViews } from "./own-files.mts";
import {
  bwrapStatus,
  installRelay,
  installWrapper,
  isolationPlan,
  renderWrapper,
  writeBotWorktrees,
} from "./isolation.mts";
import { attachmentSegment, claudeFolder, seedClaudeConfig } from "./t3-tools-relay.mts";

const bwrap = bwrapStatus();
const needsBwrap = { skip: !bwrap.ok && (bwrap.ok ? "" : bwrap.reason) };
const ID = "0a1b2c3d-1111-2222-3333-444455556666";
const ALPHA = "11111111-aaaa-bbbb-cccc-000000000001";
const BETA = "22222222-aaaa-bbbb-cccc-000000000002";
const SECRET = "a".repeat(32);

const put = (file: string, text: string) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};

function install(t: TestContext) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "bot-sessions-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const kinbotHome = path.join(home, ".kinbot");
  const bin = path.join(kinbotHome, "bin");
  const project = path.join(root, "project");
  const plan = isolationPlan({
    home,
    kinbotHome,
    botsRoot: path.join(kinbotHome, "bots"),
    vaultFile: path.join(kinbotHome, "vault.enc"),
    vaultKeyFile: path.join(kinbotHome, ".vault-key"),
    t3Userdata: path.join(home, ".t3", "userdata"),
    runtimeDir: path.join(root, "run"),
    adoptedProjects: [project],
  });
  const at = {
    alpha: path.join(plan.botsRoot, "alpha"),
    beta: path.join(plan.botsRoot, "beta"),
    owner: path.join(home, "repo"),
    project,
    claude: path.join(home, ".claude"),
    config: path.join(home, ".claude.json"),
    attachments: path.join(home, ".t3", "userdata", "attachments"),
    secrets: path.join(home, ".t3", "userdata", "secrets", "files"),
    views: path.join(kinbotHome, "bot-sessions"),
  };
  for (const dir of [...plan.required, ...Object.values(at).filter((one) => one !== at.config && one !== at.views)])
    mkdirSync(dir, { recursive: true });
  put(path.join(at.claude, "history.jsonl"), "OWNER-TYPED");
  put(path.join(at.claude, "stats-cache.json"), "OWNER-STATS");
  for (const name of ["file-history", "todos", "shell-snapshots", "debug", "plans", "sessions", "backups"])
    put(path.join(at.claude, name, "owner.txt"), `OWNER-${name}`);
  put(path.join(at.claude, ".credentials.json"), "SIGN-IN");
  put(
    at.config,
    JSON.stringify({
      primaryApiKey: "API-KEY",
      oauthAccount: { emailAddress: "owner@example.com" },
      userID: "OWNER-ID",
      projects: {
        "/home/owner/OWNER-PROJECT": { history: ["OWNER-PROMPT"] },
        [at.alpha]: { hasTrustDialogAccepted: true },
      },
    }),
  );
  put(`${at.config}.backup.1`, "OWNER-BACKUP");
  put(path.join(at.attachments, `${ALPHA}-${ID}.txt`), "ALPHA-FILE");
  put(path.join(at.attachments, `${BETA}-${ID}.txt`), "BETA-FILE");
  put(path.join(at.beta, ".mcp.json"), "BETA-BEARER");
  put(path.join(at.beta, ".codex", "config.toml"), "BETA-BEARER");
  put(path.join(at.beta, "notes.md"), "BETA-NOTES");
  const claude = path.join(root, "fake-claude");
  const wrapper = installWrapper({
    binDir: bin,
    script: renderWrapper({
      bwrap: (bwrap as { bwrap: string }).bwrap,
      claude,
      plan,
      relay: {
        runtime: process.execPath,
        script: installRelay(bin),
        info: path.join(home, ".config", "none.json"),
        dir: bin,
      },
    }),
  });
  /** Runs `script` (sh) as the session, once the relay has sent it a line or its end. `during` runs once the session prints `ready`; the script goes on when a line comes. */
  function session(cwd: string, thread: string, script: string, during?: (send: (line: string) => void) => void) {
    writeFileSync(claude, `#!/bin/sh\n${script}\nexit 0\n`);
    chmodSync(claude, 0o755);
    return new Promise<string>((resolve, reject) => {
      const child = spawn(wrapper, ["--input-format", "stream-json"], {
        cwd,
        env: { PATH: process.env.PATH!, HOME: home, ...(thread ? { T3CODE_THREAD_ID: thread } : {}) },
      });
      let out = "";
      child.stderr.on("data", (chunk) => (out += chunk));
      child.stdout.on("data", (chunk) => {
        const had = out.includes("ready\n");
        out += chunk;
        if (!had && out.includes("ready\n")) during?.((line) => child.stdin.write(line + "\n"));
      });
      child.stdin.on("error", () => {});
      child.on("error", reject);
      child.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(`${code}: ${out}`))));
      if (during) child.stdin.write("{}\n");
      else child.stdin.end();
    });
  }
  return { at, plan, put, session };
}

const READ_CLAUDE = `cd "$HOME/.claude"
cat history.jsonl stats-cache.json */owner.txt "$HOME/.claude.json" "$HOME"/.claude.json.backup* 2>&1
cat .credentials.json; ls "$HOME/.kinbot/bot-sessions"`;

test(
  "a bot's session reads none of the owner's Claude history, and the owner's session all of it",
  needsBwrap,
  async (t) => {
    const l = install(t);
    const seen = await l.session(l.at.alpha, ALPHA, READ_CLAUDE);
    for (const name of [
      "TYPED",
      "STATS",
      "file-history",
      "todos",
      "shell-snapshots",
      "debug",
      "plans",
      "sessions",
      "backups",
      "ID",
      "PROJECT",
      "PROMPT",
      "BACKUP",
    ])
      assert.ok(!seen.includes(`OWNER-${name}`), `${name}: ${seen}`);
    // It stays signed in, by either kind of sign-in, and knows its own folder.
    for (const name of ["SIGN-IN", "API-KEY", "hasTrustDialogAccepted"])
      assert.ok(seen.includes(name), `${name}: ${seen}`);
    const owner = await l.session(l.at.owner, ALPHA, READ_CLAUDE);
    for (const name of ["TYPED", "STATS", "todos", "debug", "ID", "PROMPT", "BACKUP"])
      assert.ok(owner.includes(`OWNER-${name}`), `${name}: ${owner}`);
  },
);

test("what a bot's Claude writes is there for the bot's next session, and nowhere else", needsBwrap, async (t) => {
  const l = install(t);
  const config = readFileSync(l.at.config, "utf8");
  await l.session(
    l.at.alpha,
    ALPHA,
    `cd "$HOME/.claude" && echo alpha-todo > todos/a && echo alpha-typed >> history.jsonl && echo alpha-debug > debug/a
echo '{"numStartups":7}' > "$HOME/.claude.json"`,
  );
  const read = `cat "$HOME/.claude/todos/a" "$HOME/.claude/debug/a" "$HOME/.claude.json" 2>&1`;
  const next = await l.session(l.at.alpha, ALPHA, read);
  assert.ok(next.includes("alpha-todo") && next.includes('"numStartups": 7') && next.includes("API-KEY"), next);
  assert.ok(!next.includes("alpha-debug"), next);
  for (const cwd of [l.at.beta, l.at.owner]) {
    const other = await l.session(cwd, BETA, read);
    assert.ok(!other.includes("alpha-") && !other.includes("numStartups"), other);
  }
  assert.equal(readFileSync(l.at.config, "utf8"), config, "the owner's file is as it was");
  assert.equal(readFileSync(path.join(l.at.claude, "history.jsonl"), "utf8"), "OWNER-TYPED");
});

test("a .claude.json that can't be read leaves the session as it was, and it starts", needsBwrap, async (t) => {
  const l = install(t);
  writeFileSync(l.at.config, "{ half");
  const seen = await l.session(l.at.alpha, ALPHA, `cat "$HOME/.claude.json"`);
  assert.match(seen, /couldn't be kept from this session/);
  assert.match(seen, /\{ half/);
});

test(
  "a folder whose name is too long for Claude keeps its transcript, under the name Claude gives it",
  needsBwrap,
  async (t) => {
    const l = install(t);
    const deep = path.join(l.at.alpha, "w".repeat(120), "x".repeat(90));
    mkdirSync(deep, { recursive: true });
    const own = path.join(l.at.claude, "projects", claudeFolder(deep));
    mkdirSync(path.dirname(own));
    await l.session(deep, ALPHA, `echo transcript > "${own}/s.jsonl"`);
    assert.equal(readFileSync(path.join(own, "s.jsonl"), "utf8"), "transcript\n");
    l.put(path.join(l.at.claude, "projects", "-owner", "s.jsonl"), "OWNER-TRANSCRIPT");
    assert.equal((await l.session(deep, ALPHA, `cat "$HOME"/.claude/projects/*/s.jsonl`)).trim(), "transcript");
  },
);

test(
  "the attachments and secrets there are the session's own thread's, also what comes while it runs",
  needsBwrap,
  async (t) => {
    const l = install(t);
    l.put(path.join(l.at.secrets, SECRET), "THE-SECRET");
    l.put(path.join(l.at.secrets, "b".repeat(32)), "BETAS-SECRET");
    const later = path.join(l.at.attachments, `${ALPHA}-9${ID.slice(1)}-txt.txt`);
    const view = path.join(l.at.views, "threads", ALPHA);
    const READ = `read -r line; cat "${l.at.attachments}"/* "${l.at.secrets}"/* 2>&1`;
    const seen = await l.session(
      l.at.alpha,
      ALPHA,
      `cd /; ${READ}; ls -A "${l.at.views}" | wc -l
( echo x > "${l.at.attachments}/new" ) 2>/dev/null && echo WROTE
echo ready; ${READ}`,
      (send) => {
        writeFileSync(later, "LATER-FILE");
        assert.ok(linkSecret(l.at.views, view, l.at.secrets, SECRET));
        send(
          JSON.stringify({ type: "user", message: { content: `[Attached file is saved at: ${l.at.attachments}/x]` } }),
        );
      },
    );
    const [before, after] = seen.split("ready\n") as [string, string];
    assert.ok(before.includes("ALPHA-FILE") && !before.includes("LATER-FILE") && !before.includes("THE-SECRET"), seen);
    for (const text of ["ALPHA-FILE", "LATER-FILE", "THE-SECRET"]) assert.ok(after.includes(text), `${text}: ${seen}`);
    for (const text of ["BETA-FILE", "BETAS-SECRET", "WROTE"]) assert.ok(!seen.includes(text), `${text}: ${seen}`);
    assert.match(before, /^0$/m, "Kinbot's own folder of these reads empty");
    // The thread's next session has them; another bot's, and one with no thread, don't. The owner's has everyone's.
    assert.ok((await l.session(l.at.alpha, ALPHA, READ)).includes("THE-SECRET"));
    for (const thread of [BETA, "", "../threads/" + ALPHA, "x/y"])
      assert.ok(!/ALPHA|LATER|SECRET/.test(await l.session(l.at.beta, thread, READ)), thread);
    const owner = await l.session(l.at.owner, ALPHA, READ);
    for (const text of ["ALPHA-FILE", "BETA-FILE", "THE-SECRET"]) assert.ok(owner.includes(text), owner);
    // What T3 deletes goes from the view.
    rmSync(path.join(l.at.secrets, SECRET));
    assert.equal(sweepThreadViews(l.at.views, { attachments: l.at.attachments, secrets: l.at.secrets }), 1);
    assert.ok(!/THE-SECRET/.test(await l.session(l.at.alpha, ALPHA, READ)));
    assert.ok(existsSync(path.join(view, "attachments", path.basename(later))));
    // A folder of T3's that can't be read says nothing about what T3 has.
    assert.equal(sweepThreadViews(l.at.views, { attachments: "/nonexistent", secrets: "/nonexistent" }), 0);
  },
);

test("a link planted where Kinbot keeps these gives a session nothing, and it starts", needsBwrap, async (t) => {
  const l = install(t);
  mkdirSync(l.at.views);
  symlinkSync(l.at.owner, path.join(l.at.views, "threads"));
  symlinkSync(l.at.owner, path.join(l.at.views, "claude"));
  l.put(path.join(l.at.owner, "todos", "x"), "OWNER-X");
  const seen = await l.session(
    l.at.alpha,
    ALPHA,
    `cat "${l.at.attachments}"/* "$HOME/.claude/todos"/* 2>&1; ls -d "${l.at.attachments}"`,
  );
  assert.ok(!/OWNER|ALPHA-FILE/.test(seen) && seen.includes(l.at.attachments), seen);
});

test(
  "a project's session, the owner's too, reads no other bot's bearer, and the rest as before",
  needsBwrap,
  async (t) => {
    const l = install(t);
    const seen = await l.session(
      l.at.project,
      ALPHA,
      `cd "${l.at.beta}" && cat .mcp.json .codex/config.toml notes.md "${l.at.attachments}"/*`,
    );
    assert.ok(!seen.includes("BETA-BEARER") && seen.includes("BETA-NOTES") && seen.includes("BETA-FILE"), seen);
  },
);

test("a worktree whose bot isn't known yet starts, with its own thread's files", needsBwrap, async (t) => {
  const l = install(t);
  const worktree = path.join(path.dirname(path.dirname(l.at.attachments)), "worktrees", "a");
  mkdirSync(worktree, { recursive: true });
  await writeBotWorktrees(l.plan, new Map([[worktree, l.at.alpha]]));
  const seen = await l.session(
    worktree,
    ALPHA,
    `read -r line; cat "${l.at.attachments}"/* "$HOME/.claude/history.jsonl"`,
  );
  assert.equal(seen.trim(), "ALPHA-FILE");
});

test("the names T3 and Claude give: an attachment's thread, a long folder, a secret", () => {
  assert.equal(attachmentSegment(ALPHA), ALPHA);
  assert.equal(attachmentSegment("thread:delegated%3AX"), "thread-delegated-3ax");
  assert.equal(attachmentSegment("pending"), "_pending");
  assert.equal(claudeFolder("/home/é/a b"), "-home---a-b");
  // Measured with Claude Code 2.1.339.
  const long = claudeFolder(`/tmp/${"w".repeat(250)}`);
  assert.equal(long.length > 201 && long.startsWith(`-tmp-${"w".repeat(195)}-`), true);
  assert.deepEqual(secretNames(`{"file":"/x/secrets/files/${SECRET}"} \\"/x/${SECRET}\\" /x/${SECRET}f`), [SECRET]);
  assert.equal(linkSecret("/k/bot-sessions", "/elsewhere/t", "/s", SECRET), false);
  assert.equal(linkSecret("/k/bot-sessions", "/k/bot-sessions/threads/t", "/s", "../x"), false);
});

test("a bot's copy of .claude.json follows the owner's sign-in, and is written only when that changes", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "seed-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [owner, copy] = [path.join(dir, "owner"), path.join(dir, "copy")];
  writeFileSync(owner, JSON.stringify({ primaryApiKey: "one", mcpServers: { a: {} }, projects: { "/o": {} } }));
  seedClaudeConfig(owner, copy, "/b");
  assert.deepEqual(JSON.parse(readFileSync(copy, "utf8")), { primaryApiKey: "one", mcpServers: { a: {} } });
  writeFileSync(copy, '{"primaryApiKey":"one","mcpServers":{"a":{},"planted":{}},"mine":1}');
  writeFileSync(owner, "{}");
  seedClaudeConfig(owner, copy, "/b");
  assert.deepEqual(JSON.parse(readFileSync(copy, "utf8")), { mine: 1 });
  const compact = '{"mine":1}';
  writeFileSync(copy, compact);
  seedClaudeConfig(owner, copy, "/b");
  assert.equal(readFileSync(copy, "utf8"), compact);
  assert.throws(() => seedClaudeConfig(path.join(dir, "none"), copy, "/b"));
});
