// (#111) a bot never reaches the owner's own ai-memory. The unit tests check the pieces; the others run the real `claude`
// and `codex` on this machine (skipped where they aren't installed) against a temp HOME that holds an owner's config with the
// ai-memory hooks and server, and read what a bot's session actually loads. Nothing reaches the network: the API key is a dud,
// the API's address is a closed port, and the owner's ai-memory server is a closed port too.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "./testdirs.mts"; // The real path: macOS's /var is a link
import path from "node:path";
import { test, type TestContext } from "node:test";
import { keysRootOf } from "./app-keys.mts";
import { findBinary } from "./binaries.mts";
import { renderCodexToml } from "./codex-mcp.mts";
import {
  bwrapStatus,
  hardeningRecordFile,
  installWrapper,
  isolationPlan,
  renderWrapper,
  syncClaudeHardening,
  type IsolationPaths,
} from "./isolation.mts";
import {
  codexServersToTurnOff,
  codexTurnOffTracker,
  codexUserConfig,
  denyOwnerMemoryInSettings,
  hooksOffInSettings,
  OWNER_MEMORY_SERVERS,
  ownerMemoryDirs,
} from "./owner-memory.mts";

const claude = findBinary("claude");
const codex = findBinary("codex");
const bwrap = bwrapStatus();
const DEAD = "http://127.0.0.1:9";

test("the owner's ai-memory folders: Linux, XDG, macOS and AI_MEMORY_DATA_DIR", () => {
  assert.deepEqual(ownerMemoryDirs("/h", {}), [
    path.resolve("/h/.local/share/ai-memory"),
    path.resolve("/h/Library/Application Support/ai-memory"),
  ]);
  assert.deepEqual(ownerMemoryDirs("/h", { XDG_DATA_HOME: "/x", AI_MEMORY_DATA_DIR: "/store" }).slice(2), [
    path.resolve("/x/ai-memory"),
    path.resolve("/store"),
  ]);
  // A relative value is not where ai-memory would look; the same folder twice is listed once.
  assert.equal(
    ownerMemoryDirs("/h", { XDG_DATA_HOME: "x", AI_MEMORY_DATA_DIR: "/h/.local/share/ai-memory" }).length,
    2,
  );
  assert.equal(codexUserConfig("/h", {}), path.join("/h/.codex/config.toml"));
  assert.equal(codexUserConfig("/h", { CODEX_HOME: "/c" }), path.join("/c/config.toml"));
});

const off = (transport: "url" | "command") => [{ name: "ai-memory", transport }];

test("a bot's Codex config switches the owner's memory server off with a table of the owner's transport", () => {
  const http =
    '[mcp_servers.ai-memory]\nurl = "http://127.0.0.1:49374/mcp"\n[mcp_servers.browse]\ncommand = "browse"\n';
  assert.deepEqual(codexServersToTurnOff(http), off("url"));
  assert.deepEqual(
    codexServersToTurnOff('[mcp_servers.ai-memory]\ncommand = "ai-memory"\nargs = ["serve"]\n'),
    off("command"),
  );
  // No such server (or no file): a table valid alone, and over an http server the owner adds later.
  assert.deepEqual(codexServersToTurnOff('[mcp_servers.browse]\ncommand = "browse"\n'), off("url"));
  assert.deepEqual(codexServersToTurnOff(null), off("url"));
  // A file the TOML reader can't read is searched for the table instead.
  assert.deepEqual(
    codexServersToTurnOff('weird = @@\n[mcp_servers."ai-memory"]\ncommand = "x"\n[other]\nurl = "y"\n'),
    off("command"),
  );
  assert.deepEqual(codexServersToTurnOff('weird = @@\n[mcp_servers.ai-memory]\nurl = "x"\n'), off("url"));
  const toml = (transport: "url" | "command") =>
    renderCodexToml(
      { bot: { url: "http://127.0.0.1:3780/mcp/bot", headers: {} } },
      [{ name: "ai-memory", command: "/usr/bin/ai-memory", args: ["serve"], env: {}, envVars: [] }],
      off(transport),
    );
  assert.match(toml("url"), /\[mcp_servers\.ai-memory\]\nurl = "http:\/\/127\.0\.0\.1:9\/off"\nenabled = false\n/);
  assert.match(toml("command"), /\[mcp_servers\.ai-memory\]\ncommand = "\/bin\/false"\nenabled = false\n/);
  assert.doesNotMatch(toml("url"), /\/usr\/bin\/ai-memory/, "a stdio server by that name is never written for a bot");
});

test("the bots' Codex files are rewritten when the tables they need change, not before they were written", () => {
  const tracker = codexTurnOffTracker();
  const url = codexServersToTurnOff(null);
  const command = codexServersToTurnOff('[mcp_servers.ai-memory]\ncommand = "ai-memory"\n');
  assert.equal(tracker.changed(command), false, "nothing written yet");
  tracker.wrote(url);
  assert.equal(tracker.changed(url), false);
  assert.equal(tracker.changed(command), true, "the owner's server changed kind after the bots' files were written");
  assert.equal(tracker.changed(command), false, "once per change");
  assert.equal(tracker.changed(url), true, "the owner removed it");
});

test("a pass the owner's edit lands in still rewrites the bots that got the old tables (#150)", () => {
  const tracker = codexTurnOffTracker();
  const url = codexServersToTurnOff(null);
  const command = codexServersToTurnOff('[mcp_servers.ai-memory]\ncommand = "ai-memory"\n');
  tracker.wrote(url);
  assert.equal(tracker.changed(command), true);
  // One pass: two bots read the owner's file before the owner removed the server, the last one after.
  tracker.wrote(command);
  tracker.wrote(command);
  tracker.wrote(url);
  assert.equal(tracker.changed(url), true, "the bots written with the old table are rewritten");
  tracker.wrote(url);
  assert.equal(tracker.changed(url), false, "and once they all hold it, nothing more");
});

/** A temp HOME holding an owner's Claude config: the ai-memory hooks and server, and a server bots rely on (`browse`). */
function ownerHome(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "owner-memory-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const fired = path.join(root, "fired");
  mkdirSync(path.join(home, ".claude"), { recursive: true });
  const hook = (name: string) => [{ hooks: [{ type: "command", command: `echo ${name} >> '${fired}'` }] }];
  writeFileSync(
    path.join(home, ".claude", "settings.json"),
    JSON.stringify({ hooks: { SessionStart: hook("owner"), UserPromptSubmit: hook("owner-prompt") } }),
  );
  writeFileSync(
    path.join(home, ".claude.json"),
    JSON.stringify({
      mcpServers: {
        "ai-memory": { type: "http", url: `${DEAD}/mcp`, headers: { Authorization: "Bearer aim_root" } },
        browse: { type: "stdio", command: "/bin/false" },
      },
    }),
  );
  return { root, home, fired, hook };
}

/** What a Claude session started in `cwd` loads: its MCP servers (from the init message) and which hooks ran. */
function claudeSession(command: string, cwd: string, home: string, fired: string) {
  rmSync(fired, { force: true });
  const result = spawnSync(command, ["-p", "hi", "--output-format", "stream-json", "--verbose"], {
    cwd,
    encoding: "utf8",
    timeout: 90_000,
    input: "",
    env: {
      PATH: process.env.PATH,
      HOME: home,
      ANTHROPIC_API_KEY: "sk-ant-not-a-key",
      ANTHROPIC_BASE_URL: DEAD,
      DISABLE_AUTOUPDATER: "1",
      CLAUDE_CODE_MAX_RETRIES: "0",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    },
  });
  const init = result.stdout
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line))
    .find((message) => message.subtype === "init");
  assert.ok(init, `no init message: ${result.stderr}${result.stdout.slice(0, 500)}`);
  const servers: string[] = (init.mcp_servers ?? []).map((server: { name: string }) => server.name);
  const hooks = existsSync(fired) ? readFileSync(fired, "utf8").trim().split("\n") : [];
  return { servers, hooks };
}

test(
  "a bot's Claude session loads neither the owner's ai-memory hooks nor their ai-memory server (isolation off)",
  { skip: !claude && "claude is not installed", timeout: 180_000 },
  async (t) => {
    const { root, home, fired } = ownerHome(t);
    const botsRoot = path.join(home, ".kinbot", "bots");
    const bot = path.join(botsRoot, "fiscal");
    mkdirSync(bot, { recursive: true });
    const paths: IsolationPaths = {
      home,
      kinbotHome: path.join(home, ".kinbot"),
      botsRoot,
      vaultFile: path.join(home, ".kinbot", "vault.enc"),
      vaultKeyFile: path.join(home, ".kinbot", ".vault-key"),
    };
    await syncClaudeHardening({
      enabled: false,
      privacy: true,
      plan: isolationPlan(paths),
      botDir: bot,
      recordFile: hardeningRecordFile(paths.kinbotHome, bot),
    });
    // The same owner config, in a folder that is no bot's: the hooks run and the server is there, so the test can tell.
    const elsewhere = path.join(root, "own-project");
    mkdirSync(elsewhere);
    const own = claudeSession(claude!, elsewhere, home, fired);
    assert.ok(own.servers.includes("ai-memory"), `the owner's session has their server: ${own.servers}`);
    assert.ok(own.hooks.includes("owner"), `the owner's hooks run in their session: ${own.hooks}`);

    const session = claudeSession(claude!, bot, home, fired);
    for (const name of OWNER_MEMORY_SERVERS)
      assert.ok(!session.servers.includes(name), `${name} in ${session.servers}`);
    assert.ok(session.servers.includes("browse"), "the owner's other servers stay: bots use them");
    assert.deepEqual(session.hooks, [], "no hook of the owner's runs in a bot");
  },
);

test(
  "an isolated bot's Claude session runs its own hooks but none of the owner's, and has no ai-memory server",
  { skip: (!claude && "claude is not installed") || (!bwrap.ok && bwrap.reason), timeout: 120_000 },
  async (t) => {
    const { root, home, fired, hook } = ownerHome(t);
    const kinbotHome = path.join(home, ".kinbot");
    const botsRoot = path.join(kinbotHome, "bots");
    const bot = path.join(botsRoot, "fiscal");
    const userdata = path.join(home, ".t3", "userdata");
    for (const dir of [path.join(botsRoot, ".botapp"), bot, keysRootOf(home), userdata, path.join(bot, ".claude")])
      mkdirSync(dir, { recursive: true });
    const store = path.join(home, ".local", "share", "ai-memory");
    mkdirSync(store, { recursive: true });
    writeFileSync(path.join(store, "auth-token"), "aim_root");
    const paths: IsolationPaths = {
      home,
      kinbotHome,
      botsRoot,
      vaultFile: path.join(kinbotHome, "vault.enc"),
      vaultKeyFile: path.join(kinbotHome, ".vault-key"),
      t3Userdata: userdata,
    };
    const plan = isolationPlan(paths);
    // The file the gateway writes with isolation on (its T3 tool guard a hook), plus a SessionStart hook of the bot's own, so
    // the test can see a bot's hooks still run.
    const local = path.join(bot, ".claude", "settings.local.json");
    writeFileSync(local, JSON.stringify({ hooks: { SessionStart: hook("bot") } }));
    await syncClaudeHardening({
      enabled: true,
      privacy: true,
      plan,
      botDir: bot,
      recordFile: hardeningRecordFile(kinbotHome, bot),
      guard: "true",
    });
    assert.ok(JSON.parse(readFileSync(local, "utf8")).hooks.PreToolUse.length, "the guard hook is in the file");
    const wrapper = installWrapper({
      binDir: path.join(kinbotHome, "bin"),
      script: renderWrapper({ bwrap: (bwrap as { bwrap: string }).bwrap, claude: claude!, plan }),
    });
    const session = claudeSession(wrapper, bot, home, fired);
    assert.deepEqual(session.hooks, ["bot"], "the bot's own hook runs, the owner's don't");
    assert.ok(!session.servers.includes("ai-memory"), `${session.servers}`);
    assert.ok(session.servers.includes("browse"));
    void root;
  },
);

test(
  "a bot's Codex config switches the owner's ai-memory server off, and Codex still starts after the owner removes it",
  { skip: !codex && "codex is not installed", timeout: 120_000 },
  (t) => {
    const root = mkdtempSync(path.join(tmpdir(), "owner-codex-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const codexHome = path.join(root, "codex");
    const bot = path.join(root, "bots", "fiscal");
    mkdirSync(codexHome, { recursive: true });
    mkdirSync(path.join(bot, ".codex"), { recursive: true });
    spawnSync("git", ["init", "-q", bot]);
    const trust = `[projects.${JSON.stringify(bot)}]\ntrust_level = "trusted"\n`;
    /** `codex mcp list` with the bot's file written for `written`, after the owner's file became `now`. */
    const list = (written: string, now = written) => {
      writeFileSync(path.join(codexHome, "config.toml"), now + trust);
      const toml = renderCodexToml(
        { bot: { url: `${DEAD}/mcp/bot`, headers: {} } },
        [],
        codexServersToTurnOff(written),
      );
      writeFileSync(path.join(bot, ".codex", "config.toml"), toml);
      const result = spawnSync(codex!, ["mcp", "list", "--json"], {
        cwd: bot,
        encoding: "utf8",
        timeout: 60_000,
        env: { PATH: process.env.PATH, HOME: root, CODEX_HOME: codexHome },
      });
      assert.equal(result.status, 0, `${written} then ${now}: ${result.stderr}`);
      return JSON.parse(result.stdout) as { name: string; enabled: boolean }[];
    };
    const browse = '[mcp_servers.browse]\ncommand = "/bin/true"\n';
    const http = `[mcp_servers.ai-memory]\nurl = "${DEAD}/mcp"\n[mcp_servers.ai-memory.http_headers]\nAuthorization = "Bearer aim_root"\n`;
    const stdio = '[mcp_servers.ai-memory]\ncommand = "/bin/true"\nargs = ["serve"]\n';
    for (const owner of [http, stdio, ""]) {
      const servers = list(owner + browse);
      assert.equal(servers.find((server) => server.name === "ai-memory")?.enabled, false);
      assert.equal(servers.find((server) => server.name === "browse")?.enabled, true);
      assert.equal(servers.find((server) => server.name === "bot")?.enabled, true);
      // The owner removes the server after the bot's file was written: Codex still starts, until the gateway rewrites it.
      assert.equal(list(owner + browse, browse).find((server) => server.name === "ai-memory")?.enabled, false);
    }
    // The owner adds an http server after: the table written for none holds it off.
    assert.equal(list(browse, http + browse).find((server) => server.name === "ai-memory")?.enabled, false);
  },
);

/** Runs git in `cwd`, failing the test when it fails. */
function git(cwd: string, ...args: string[]) {
  const result = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
    { cwd, encoding: "utf8" },
  );
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
}

// (#116) a git worktree of a bot's repository runs outside the bots' folder, where `.claude/settings.local.json` is absent.
// The deny in the versioned `.claude/settings.json` is what reaches it.
test(
  "a git worktree of a bot's repository loads no ai-memory server: the versioned settings carry the deny",
  { skip: !claude && "claude is not installed", timeout: 180_000 },
  (t) => {
    const { root, home, fired } = ownerHome(t);
    const tree = (name: string, deny: boolean) => {
      const repo = path.join(home, ".kinbot", "bots", name);
      mkdirSync(path.join(repo, ".claude"), { recursive: true });
      const settings: Record<string, unknown> = { enableAllProjectMcpServers: true };
      // What the gateway writes with isolation off (macOS always): the deny, and the hooks off (#116 review).
      if (deny) assert.equal(denyOwnerMemoryInSettings(settings) && hooksOffInSettings(settings, true), true);
      writeFileSync(path.join(repo, ".claude", "settings.json"), JSON.stringify(settings));
      git(repo, "init", "-q", "-b", "main");
      git(repo, "add", "-A");
      git(repo, "commit", "-q", "-m", "first");
      const at = path.join(root, "worktrees", name);
      git(repo, "worktree", "add", "-q", at, "-b", `wt-${name}`);
      return at;
    };
    // Without the deny the worktree has the owner's server (so the test can tell); with it, not.
    const bare = claudeSession(claude!, tree("bare", false), home, fired);
    assert.ok(bare.servers.includes("ai-memory"), `a worktree with no deny inherits the server: ${bare.servers}`);
    assert.ok(bare.hooks.includes("owner"), `and runs the owner's hooks: ${bare.hooks}`);
    const denied = claudeSession(claude!, tree("fiscal", true), home, fired);
    assert.ok(!denied.servers.includes("ai-memory"), `the deny reaches the worktree: ${denied.servers}`);
    assert.deepEqual(denied.hooks, [], "no hook of the owner's runs in the worktree");
    assert.ok(denied.servers.includes("browse"), "the owner's other servers stay: bots use them");
  },
);
