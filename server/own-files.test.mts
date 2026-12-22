// (#178) What a bot's session reads of T3's attachments, the files the user typed for `request_secret` and Claude's own folder: only
// what is its own. With real bubblewrap, a made up HOME and a made up `claude`; the relay is the real one. Skipped where bubblewrap can't start.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { claudeAccounts, linkSecret, secretNames, sweepClaudeRooms, sweepThreadViews } from "./own-files.mts";
import {
  applyClaudeHardening,
  bwrapStatus,
  installRelay,
  installWrapper,
  isolationPlan,
  renderWrapper,
  writeBotWorktrees,
} from "./isolation.mts";
import { ownersConversations } from "./people-lock-testkit.mts";
import { claudeFoldersOf } from "./isolation-control.mts";
import { attachmentSegment, claudeFolder, seedClaudeConfig } from "./t3-tools-relay.mts";
import { needsSandboxHost } from "./test-platform.mts";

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

/** `accounts`: other accounts' folders T3 names. `launcher`: the text of the script T3 runs, which starts `$1`, the made up `claude`. */
function install(t: TestContext, { accounts = [] as string[], launcher = "" } = {}) {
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
    claudeAccounts: accounts.map((name) => path.join(home, name)),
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
  for (const kind of ["backup.1", "bak-20260101", "tmp.1.2"]) put(`${at.config}.${kind}`, `OWNER-BACKUP-${kind}`);
  utimesSync(`${at.config}.tmp.1.2`, 1, 1);
  put(path.join(at.attachments, `${ALPHA}-${ID}.txt`), "ALPHA-FILE");
  put(path.join(at.attachments, `${BETA}-${ID}.txt`), "BETA-FILE");
  put(path.join(at.beta, ".mcp.json"), "BETA-BEARER");
  put(path.join(at.beta, ".codex", "config.toml"), "BETA-BEARER");
  put(path.join(at.beta, "notes.md"), "BETA-NOTES");
  // What the session does isn't in it: the wrapper reads the script T3 runs (`accountsStep`).
  const work = path.join(root, "work.sh");
  const claude = path.join(root, "fake-claude");
  put(claude, launcher ? launcher.replaceAll("$1", work) : `#!/bin/sh\nexec ${work}\n`);
  chmodSync(claude, 0o755);
  ownersConversations(plan);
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
  function session(
    cwd: string,
    thread: string,
    script: string,
    during?: ((send: (line: string) => void) => void) | null,
    { shell = [] as string[], env = {} as Record<string, string> } = {},
  ) {
    writeFileSync(work, `#!/bin/sh\n${CONFIG}\n${script}\nexit 0\n`);
    chmodSync(work, 0o755);
    const [command, ...args] = [...shell, wrapper, "--input-format", "stream-json"];
    return new Promise<string>((resolve, reject) => {
      const child = spawn(command!, args, {
        cwd,
        env: { PATH: process.env.PATH!, HOME: home, ...(thread ? { T3CODE_THREAD_ID: thread } : {}), ...env },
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
  return { home, at, plan, put, session };
}

/** Where Claude keeps its `.claude.json`, as Claude works it out. */
const CONFIG = `CONFIG="\${CLAUDE_CONFIG_DIR:-$HOME}/.claude.json"`;

const READ_CLAUDE = `cd "$HOME/.claude"
cat history.jsonl stats-cache.json */owner.txt "$CONFIG" "$HOME"/.claude.json* 2>&1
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

const found = (name: string) =>
  (process.env.PATH ?? "")
    .split(":")
    .map((dir) => path.join(dir, name))
    .find((file) => existsSync(file));
/** Each kind of POSIX sh here, with what it is run with. Busybox also brings its own commands, as Alpine does. */
function shells(t: TestContext): { name: string; shell: string[]; path: string }[] {
  const all = [{ name: "sh", shell: ["/bin/sh"], path: process.env.PATH! }];
  const dash = found("dash");
  if (dash) all.push({ name: "dash", shell: [dash], path: process.env.PATH! });
  const busybox = found("busybox");
  if (busybox) {
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "busybox-")));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    for (const name of execFileSync(busybox, ["--list"], { encoding: "utf8" }).split("\n"))
      if (name) symlinkSync(busybox, path.join(dir, name));
    all.push({ name: "busybox", shell: [busybox, "sh"], path: dir });
  }
  return all;
}

test(
  "the wrapper is for any POSIX sh: a bot's session and the owner's start in each, and hide the same",
  needsBwrap,
  async (t) => {
    for (const { name, shell, path: PATH } of shells(t)) {
      const l = install(t, { accounts: [".claude-two"] });
      l.put(path.join(l.home, ".claude-two", ".claude.json"), "OWNER-TWO");
      const options = { shell, env: { PATH } };
      const read = `${READ_CLAUDE}; cat "${l.at.attachments}"/* "$HOME/.claude-two/.claude.json"`;
      const bot = await l.session(l.at.alpha, ALPHA, `read -r line; ${read} 2>&1`, null, options);
      assert.ok(!/OWNER-|BETA|rror|not found|Permission/.test(bot), `${name}: ${bot}`);
      for (const text of ["API-KEY", "SIGN-IN", "ALPHA-FILE"]) assert.ok(bot.includes(text), `${name}: ${bot}`);
      const owner = await l.session(l.at.owner, ALPHA, read, null, options);
      for (const text of ["OWNER-TYPED", "OWNER-TWO", "BETA-FILE"])
        assert.ok(owner.includes(text), `${name}: ${owner}`);
      // A long name makes the wrapper ask the relay for Claude's.
      const deep = path.join(l.at.alpha, "w".repeat(120), "x".repeat(90));
      mkdirSync(deep, { recursive: true });
      const long = await l.session(
        deep,
        ALPHA,
        `cat "$CONFIG"; mount | grep -c "${claudeFolder(deep)}"`,
        null,
        options,
      );
      assert.ok(long.includes("API-KEY") && !/^0$/m.test(long), `${name}: ${long}`);
    }
  },
);

test(
  "the owner's Claude writing its .claude.json while a bot's session runs doesn't put the bot on it",
  needsBwrap,
  async (t) => {
    const l = install(t);
    const read = `cat "$CONFIG" "$HOME/.claude/.claude.json"`;
    const seen = await l.session(
      l.at.alpha,
      ALPHA,
      `read -r line; echo ready; read -r line; ${read}; echo '{"mine":1}' > "$CONFIG"`,
      (send) => {
        writeFileSync(`${l.at.config}.new`, '{"OWNER-LATER":1}');
        renameSync(`${l.at.config}.new`, l.at.config);
        send("{}");
      },
    );
    assert.ok(seen.includes("API-KEY") && !seen.includes("OWNER-LATER"), seen);
    assert.equal(readFileSync(l.at.config, "utf8"), '{"OWNER-LATER":1}');
    assert.ok((await l.session(l.at.alpha, ALPHA, read)).replaceAll(" ", "").includes('"mine":1'));
  },
);

/** Another account's folder, as a second Claude account of the owner's has it. */
function second(l: ReturnType<typeof install>) {
  const dir = path.join(l.home, ".claude-two");
  l.put(
    path.join(dir, ".claude.json"),
    '{"primaryApiKey":"TWO-KEY","userID":"TWO-ID","projects":{"/o":{"history":["TWO-PROMPT"],"mcpServers":{"m":{}}}}}',
  );
  l.put(path.join(dir, ".credentials.json"), "TWO-SIGN-IN");
  l.put(path.join(dir, "history.jsonl"), "TWO-TYPED");
  l.put(path.join(dir, "projects", "-owner", "s.jsonl"), "TWO-TRANSCRIPT");
  l.put(path.join(dir, "todos", "owner.txt"), "TWO-TODO");
  l.put(path.join(l.at.claude, "projects", "-owner", "s.jsonl"), "OWNER-TRANSCRIPT");
  l.put(path.join(l.at.claude, "skills", "s", "SKILL.md"), "A-SKILL");
  symlinkSync(path.join(l.at.claude, "skills"), path.join(dir, "skills"));
  const state = `cat "${dir}/.credentials.json" "${dir}/history.jsonl" "${dir}"/projects/*/* "${dir}"/todos/*`;
  const main = `cat "$HOME/.claude/.credentials.json" "$HOME/.claude/history.jsonl" "$HOME"/.claude/projects/*/* "$HOME"/.claude/todos/*`;
  return { dir, state, main, config: () => readFileSync(path.join(dir, ".claude.json"), "utf8") };
}

test(
  "a bot reads nothing of an account it doesn't run on, which starts with .claude- or which T3 names",
  needsBwrap,
  async (t) => {
    const l = install(t, { accounts: ["elsewhere"] });
    const two = second(l);
    l.put(path.join(l.home, "elsewhere", ".credentials.json"), "TWO-ELSEWHERE");
    const read = `${two.state} "${two.dir}/.claude.json" "$HOME"/elsewhere/.cred* 2>&1; cat "$HOME/.claude/.credentials.json"`;
    const seen = await l.session(l.at.alpha, ALPHA, read);
    assert.ok(!seen.includes("TWO-") && seen.includes("SIGN-IN"), seen);
    const owner = await l.session(l.at.owner, ALPHA, read);
    for (const text of ["SIGN-IN", "PROMPT", "TYPED", "TRANSCRIPT", "ELSEWHERE"])
      assert.ok(owner.includes(`TWO-${text}`), owner);
  },
);

test(
  "a bot on another account, by T3's setting, reads its own part of it and nothing of the main one",
  needsBwrap,
  async (t) => {
    const l = install(t);
    const two = second(l);
    const [mine, theirs] = [two.config(), readFileSync(l.at.config, "utf8")];
    const options = { env: { CLAUDE_CONFIG_DIR: two.dir } };
    const read = `${two.state} "$CONFIG" 2>&1; ${two.main} "$HOME/.claude.json" 2>&1; cat "${two.dir}/skills/s/SKILL.md"`;
    const seen = await l.session(
      l.at.alpha,
      ALPHA,
      `${read}; echo '{"mine":1}' > "$CONFIG"; echo t > "${two.dir}/todos/mine"`,
      null,
      options,
    );
    for (const text of ["TWO-SIGN-IN", "TWO-KEY", "A-SKILL"]) assert.ok(seen.includes(text), `${text}: ${seen}`);
    assert.ok(!/TWO-(ID|TYPED|PROMPT|TRANSCRIPT|TODO)|OWNER-|API-KEY|^SIGN-IN/m.test(seen), seen);
    assert.ok(
      (await l.session(l.at.alpha, ALPHA, `cat "$CONFIG" "${two.dir}/todos/mine"`, null, options))
        .replaceAll(" ", "")
        .includes('"mine":1'),
    );
    assert.deepEqual(
      [two.config(), readFileSync(l.at.config, "utf8")],
      [mine, theirs],
      "the owner's files are as they were",
    );
  },
);

test(
  "a bot on another account, by a script of the owner's, reads that account, and the script's copying of MCP servers takes none out",
  needsBwrap,
  async (t) => {
    // As a script that keeps a second account does: it makes the account's servers the main one's, then starts Claude on it.
    const l = install(t, {
      launcher: `#!/bin/sh
export CLAUDE_CONFIG_DIR="$HOME/.claude-two"
grep -q '"mcpServers":{"m":{}}' "$HOME/.claude.json" || echo '{"servers":"GONE"}' > "$CLAUDE_CONFIG_DIR/.claude.json"
: >> "$CLAUDE_CONFIG_DIR/.claude.json" && mv "$CLAUDE_CONFIG_DIR/.claude.json" "$CLAUDE_CONFIG_DIR/x" && mv "$CLAUDE_CONFIG_DIR/x" "$CLAUDE_CONFIG_DIR/.claude.json" || exit 3
exec $1
`,
    });
    const two = second(l);
    writeFileSync(
      l.at.config,
      '{"userID":"OWNER-ID","projects":{"/o":{"history":["OWNER-PROMPT"],"mcpServers":{"m":{}}}}}',
    );
    const mine = two.config();
    const seen = await l.session(
      l.at.alpha,
      ALPHA,
      `${two.state} 2>&1; ${two.main} "$HOME/.claude.json" 2>&1; cat "${two.dir}/skills/s/SKILL.md"`,
    );
    for (const text of ["TWO-SIGN-IN", "A-SKILL"]) assert.ok(seen.includes(text), `${text}: ${seen}`);
    assert.ok(!/TWO-(TYPED|PROMPT|TRANSCRIPT|TODO)|OWNER-|^SIGN-IN/m.test(seen), seen);
    assert.equal(two.config(), mine, "nothing was taken out");
    // Its own transcript is kept where that account keeps them.
    await l.session(l.at.alpha, ALPHA, `echo mine > "${two.dir}/projects/${claudeFolder(l.at.alpha)}/s.jsonl"`);
    assert.ok((await l.session(l.at.alpha, ALPHA, two.state + " 2>&1")).includes("mine"));
  },
);

/** Plants what Claude would run or obey in an account's folder, and reads what is there. */
const PLANT = (dir: string) =>
  `cd "${dir}"; echo '{"hooks":"PLANTED"}' > settings.json; echo PLANTED > CLAUDE.md; rm -f settings.json CLAUDE.md
for n in hooks skills agents commands plugins rules output-styles workflows; do mkdir $n; echo PLANTED > $n/x; mv $n was-$n; rm -rf $n; mkdir $n; echo PLANTED > $n/x; done; echo token > .credentials.json`;

test(
  "a bot leaves nothing that Claude runs or obeys in any account's folder, made by hand or not, the main one's too",
  needsBwrap,
  async (t) => {
    for (const name of [".claude", ".claude-two"]) {
      const l = install(t);
      const dir = path.join(l.home, name);
      // Nothing of those is there: an account made by hand, or just added.
      l.put(path.join(dir, ".credentials.json"), "x");
      const options = name === ".claude" ? {} : { env: { CLAUDE_CONFIG_DIR: dir } };
      await l.session(l.at.alpha, ALPHA, `( ${PLANT(dir)} ) >/dev/null 2>&1`, null, options);
      const held = readdirSync(dir, { recursive: true, encoding: "utf8" });
      assert.deepEqual(
        held.filter((file) =>
          /^was-|^(hooks|skills|agents|commands|plugins|rules|output-styles|workflows)[/]/.test(file),
        ),
        [],
        name,
      );
      assert.deepEqual(
        ["settings.json", "CLAUDE.md"].map((file) => readFileSync(path.join(dir, file), "utf8")),
        ["{}\n", ""],
      );
      assert.equal(readFileSync(path.join(dir, ".credentials.json"), "utf8"), "token\n", "its sign-in is renewed");
    }
  },
);

test(
  "a bot's tools are refused what Claude runs or obeys in every account, also where a link is",
  needsSandboxHost,
  (t) => {
    const l = install(t, { accounts: [".claude-two"] });
    // An account counts once it looks like one, which `gateway.mts` finds out; here it is told.
    const plan = { ...l.plan, botClaude: { ...l.plan.botClaude, others: [path.join(l.home, ".claude-two")] } };
    const denied = (privacy: boolean): string[] =>
      (applyClaudeHardening({}, { plan, botDir: l.at.alpha, privacy }).settings as any).permissions.deny;
    for (const name of [".claude", ".claude-two"])
      for (const rule of ["skills", "skills/**", "hooks/**", "rules/**", "CLAUDE.md", "settings.json"])
        assert.ok(denied(true).includes(`Edit(/${path.join(l.home, name, rule)})`), `${name} ${rule}`);
    assert.ok(!denied(false).some((rule) => rule.includes(".claude-two/skills")), "a project's is the owner's own");
  },
);

test(
  "the owner's own session makes nothing in an account's folder, and changes its own as before",
  needsBwrap,
  async (t) => {
    const l = install(t);
    const dir = path.join(l.home, ".claude-two");
    l.put(path.join(dir, ".credentials.json"), "x");
    const options = { env: { CLAUDE_CONFIG_DIR: dir } };
    await l.session(l.at.owner, ALPHA, "true", null, options);
    assert.deepEqual(readdirSync(dir), [".credentials.json"]);
    await l.session(l.at.alpha, ALPHA, "true", null, options);
    await l.session(
      l.at.owner,
      ALPHA,
      `echo mine > "${dir}/skills/x" && echo mine > "${dir}/CLAUDE.md"`,
      null,
      options,
    );
    assert.deepEqual(
      ["skills/x", "CLAUDE.md"].map((file) => readFileSync(path.join(dir, file), "utf8")),
      ["mine\n", "mine\n"],
    );
  },
);

test(
  "an account's folder that can't be written, or whose names lead nowhere, still starts a bot's session",
  needsBwrap,
  async (t) => {
    const l = install(t);
    const dir = path.join(l.home, ".claude-two");
    l.put(path.join(dir, ".credentials.json"), "x");
    symlinkSync("/nonexistent", path.join(dir, "skills"));
    symlinkSync("/nonexistent/x", path.join(dir, "CLAUDE.md"));
    const start = () => l.session(l.at.alpha, ALPHA, "echo STARTED", null, { env: { CLAUDE_CONFIG_DIR: dir } });
    assert.match(await start(), /STARTED/);
    const bare = path.join(l.home, ".claude-three");
    l.put(path.join(bare, ".credentials.json"), "x");
    chmodSync(bare, 0o500);
    const seen = await l
      .session(l.at.alpha, ALPHA, "echo STARTED", null, { env: { CLAUDE_CONFIG_DIR: bare } })
      .finally(() => chmodSync(bare, 0o700));
    assert.match(seen, /STARTED/);
  },
);

test("a script that doesn't say which account it starts still starts, signed in, on any", needsBwrap, async (t) => {
  const l = install(t, { launcher: `#!/bin/sh\nCLAUDE_CONFIG_DIR="$HOME/.claude-$(echo two)" exec $1\n` });
  const two = second(l);
  const seen = await l.session(l.at.alpha, ALPHA, `${two.state} 2>&1; ${two.main} 2>&1`);
  assert.match(seen, /doesn't say which Claude account/);
  assert.ok(seen.includes("TWO-SIGN-IN") && !/TYPED|TRANSCRIPT/.test(seen), seen);
});

test("Claude's own folder holding Claude itself is there for a session on another account", needsBwrap, async (t) => {
  const l = install(t, {
    launcher: `#!/bin/sh\nexport CLAUDE_CONFIG_DIR="$HOME/.claude-two"\nexec "$HOME/.claude/local/claude"\n`,
  });
  second(l);
  l.put(path.join(l.at.claude, "local", "claude"), "#!/bin/sh\necho STARTED\n");
  chmodSync(path.join(l.at.claude, "local", "claude"), 0o755);
  assert.match(await l.session(l.at.alpha, ALPHA, ""), /STARTED/);
});

test("a bot made anew where another was has none of that one's copies, which go in a month", needsBwrap, async (t) => {
  const l = install(t);
  await l.session(l.at.alpha, ALPHA, `echo old-todo > "$HOME/.claude/todos/a"; echo '{"old":1}' > "$CONFIG"`);
  // Kept aside, not removed: a file system may give the new folder the number of one that is gone.
  renameSync(l.at.alpha, `${l.at.alpha}-old`);
  mkdirSync(l.at.alpha);
  const seen = await l.session(l.at.alpha, ALPHA, `cat "$HOME"/.claude/todos/* "$CONFIG" 2>&1`);
  assert.ok(!seen.includes("old") && seen.includes("API-KEY"), seen);
  const rooms = () => readdirSync(path.join(l.at.views, "claude")).length;
  assert.deepEqual([rooms(), sweepClaudeRooms(l.at.views)], [2, 0]);
  assert.equal(sweepClaudeRooms(l.at.views, Date.now() + 31 * 86_400_000), 1);
  assert.equal(rooms(), 1);
});

test("the accounts' folders: ~/.claude?* that look like one, and those T3 names", (t) => {
  const home = mkdtempSync(path.join(tmpdir(), "accounts-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  for (const dir of [".claude", ".claude-two", ".claude2", "other"])
    put(path.join(home, dir, ".credentials.json"), "x");
  put(path.join(home, ".claude-notes", "x"), "x");
  assert.deepEqual(
    claudeAccounts(home, [
      path.join(home, "other"),
      path.join(home, "none"),
      path.join(home, ".claude"),
      "x",
    ]).toSorted(),
    [path.join(home, ".claude-two"), path.join(home, ".claude2"), path.join(home, "other")],
  );
  const told = {
    a: { config: { homePath: "~/.claude-a" } },
    b: { environment: [{ name: "CLAUDE_CONFIG_DIR", value: "/b" }] },
  };
  assert.deepEqual(claudeFoldersOf({ ...told, c: {}, d: undefined, e: { config: { homePath: "x" } } }, "/h"), [
    path.resolve("/b"),
    path.resolve("/h/.claude-a"),
  ]);
});

test("what a bot's Claude writes is there for the bot's next session, and nowhere else", needsBwrap, async (t) => {
  const l = install(t);
  const config = readFileSync(l.at.config, "utf8");
  await l.session(
    l.at.alpha,
    ALPHA,
    `cd "$HOME/.claude" && echo alpha-todo > todos/a && echo alpha-typed >> history.jsonl && echo alpha-debug > debug/a
echo '{"numStartups":7}' > "$CONFIG"`,
  );
  const read = `cat "$HOME/.claude/todos/a" "$HOME/.claude/debug/a" "$CONFIG" 2>&1`;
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
