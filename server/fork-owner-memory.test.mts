// fork (#111): a bot never reaches the owner's own ai-memory. The unit tests check the pieces; the others run the real `claude`
// and `codex` on this machine (skipped where they aren't installed) against a temp HOME that holds an owner's config with the
// ai-memory hooks and server, and read what a bot's session actually loads. Nothing reaches the network: the API key is a dud,
// the API's address is a closed port, and the owner's ai-memory server is a closed port too.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { keysRootOf } from "./fork-app-keys.mts";
import { findBinary } from "./fork-binaries.mts";
import { renderCodexToml } from "./fork-codex-mcp.mts";
import {
  bwrapStatus,
  hardeningRecordFile,
  installWrapper,
  isolationPlan,
  renderWrapper,
  syncClaudeHardening,
  type IsolationPaths,
} from "./fork-isolation.mts";
import { codexServersToTurnOff, codexUserConfig, OWNER_MEMORY_SERVERS, ownerMemoryDirs } from "./fork-owner-memory.mts";

const claude = findBinary("claude");
const codex = findBinary("codex");
const bwrap = bwrapStatus();
const DEAD = "http://127.0.0.1:9";

test("the owner's ai-memory folders: Linux, XDG, macOS and AI_MEMORY_DATA_DIR", () => {
  assert.deepEqual(ownerMemoryDirs("/h", {}), [
    "/h/.local/share/ai-memory",
    "/h/Library/Application Support/ai-memory",
  ]);
  assert.deepEqual(ownerMemoryDirs("/h", { XDG_DATA_HOME: "/x", AI_MEMORY_DATA_DIR: "/store" }).slice(2), [
    "/x/ai-memory",
    "/store",
  ]);
  // A relative value is not where ai-memory would look; the same folder twice is listed once.
  assert.equal(
    ownerMemoryDirs("/h", { XDG_DATA_HOME: "x", AI_MEMORY_DATA_DIR: "/h/.local/share/ai-memory" }).length,
    2,
  );
  assert.equal(codexUserConfig("/h", {}), "/h/.codex/config.toml");
  assert.equal(codexUserConfig("/h", { CODEX_HOME: "/c" }), "/c/config.toml");
});

test("a bot's Codex config names the owner's memory server only when the owner's Codex has one", () => {
  const owner =
    '[mcp_servers.ai-memory]\nurl = "http://127.0.0.1:49374/mcp"\n[mcp_servers.browse]\ncommand = "browse"\n';
  assert.deepEqual(codexServersToTurnOff(owner), ["ai-memory"]);
  assert.deepEqual(codexServersToTurnOff('[mcp_servers.browse]\ncommand = "browse"\n'), []);
  assert.deepEqual(codexServersToTurnOff(null), []);
  // A file the TOML reader can't read is searched for the table's header instead.
  assert.deepEqual(codexServersToTurnOff('weird = @@\n[mcp_servers."ai-memory"]\nurl = "x"\n'), ["ai-memory"]);
  assert.deepEqual(codexServersToTurnOff("weird = @@\n"), []);
  const toml = renderCodexToml(
    { bot: { url: "http://127.0.0.1:3780/mcp/bot", headers: {} } },
    [{ name: "ai-memory", command: "/usr/bin/ai-memory", args: ["serve"], env: {}, envVars: [] }],
    ["ai-memory"],
  );
  assert.match(toml, /\[mcp_servers\.ai-memory\]\nenabled = false\n/);
  assert.doesNotMatch(toml, /\/usr\/bin\/ai-memory/, "a stdio server by that name is never written for a bot");
});

/** A temp HOME holding an owner's Claude config: the ai-memory hooks and server, and a server bots rely on (`browse`). */
function ownerHome(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "fork-owner-memory-"));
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
    const botsRoot = path.join(home, ".threebot", "bots");
    const bot = path.join(botsRoot, "fiscal");
    mkdirSync(bot, { recursive: true });
    const paths: IsolationPaths = {
      home,
      threebotHome: path.join(home, ".threebot"),
      botsRoot,
      vaultFile: path.join(home, ".threebot", "vault.enc"),
      vaultKeyFile: path.join(home, ".threebot", ".vault-key"),
    };
    await syncClaudeHardening({
      enabled: false,
      privacy: true,
      plan: isolationPlan(paths),
      botDir: bot,
      recordFile: hardeningRecordFile(paths.threebotHome, bot),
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
    const threebotHome = path.join(home, ".threebot");
    const botsRoot = path.join(threebotHome, "bots");
    const bot = path.join(botsRoot, "fiscal");
    const userdata = path.join(home, ".t3", "userdata");
    for (const dir of [path.join(botsRoot, ".botapp"), bot, keysRootOf(home), userdata, path.join(bot, ".claude")])
      mkdirSync(dir, { recursive: true });
    const store = path.join(home, ".local", "share", "ai-memory");
    mkdirSync(store, { recursive: true });
    writeFileSync(path.join(store, "auth-token"), "aim_root");
    const paths: IsolationPaths = {
      home,
      threebotHome,
      botsRoot,
      vaultFile: path.join(threebotHome, "vault.enc"),
      vaultKeyFile: path.join(threebotHome, ".vault-key"),
      t3Userdata: userdata,
    };
    const plan = isolationPlan(paths);
    // A hook of the bot's own, standing for the T3 tool guard isolation puts there, and the server denied as the gateway does.
    writeFileSync(
      path.join(bot, ".claude", "settings.local.json"),
      JSON.stringify({ hooks: { SessionStart: hook("bot") }, deniedMcpServers: [{ serverName: "ai-memory" }] }),
    );
    const wrapper = installWrapper({
      binDir: path.join(threebotHome, "bin"),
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
  "a bot's Codex config switches the owner's ai-memory server off, and Codex still starts when the owner has none",
  { skip: !codex && "codex is not installed", timeout: 120_000 },
  (t) => {
    const root = mkdtempSync(path.join(tmpdir(), "fork-owner-codex-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const codexHome = path.join(root, "codex");
    const bot = path.join(root, "bots", "fiscal");
    mkdirSync(codexHome, { recursive: true });
    mkdirSync(path.join(bot, ".codex"), { recursive: true });
    spawnSync("git", ["init", "-q", bot]);
    const trust = `[projects.${JSON.stringify(bot)}]\ntrust_level = "trusted"\n`;
    const list = (owner: string) => {
      writeFileSync(path.join(codexHome, "config.toml"), owner + trust);
      const toml = renderCodexToml({ bot: { url: `${DEAD}/mcp/bot`, headers: {} } }, [], codexServersToTurnOff(owner));
      writeFileSync(path.join(bot, ".codex", "config.toml"), toml);
      const result = spawnSync(codex!, ["mcp", "list", "--json"], {
        cwd: bot,
        encoding: "utf8",
        timeout: 60_000,
        env: { PATH: process.env.PATH, HOME: root, CODEX_HOME: codexHome },
      });
      assert.equal(result.status, 0, result.stderr);
      return JSON.parse(result.stdout) as { name: string; enabled: boolean }[];
    };
    const http = `[mcp_servers.ai-memory]\nurl = "${DEAD}/mcp"\n[mcp_servers.ai-memory.http_headers]\nAuthorization = "Bearer aim_root"\n`;
    const stdio = '[mcp_servers.ai-memory]\ncommand = "/bin/true"\n';
    for (const owner of [http, stdio]) {
      const servers = list(owner + '[mcp_servers.browse]\ncommand = "/bin/true"\n');
      assert.equal(servers.find((server) => server.name === "ai-memory")?.enabled, false);
      assert.equal(servers.find((server) => server.name === "browse")?.enabled, true);
      assert.equal(servers.find((server) => server.name === "bot")?.enabled, true);
    }
    assert.equal(
      list("").find((server) => server.name === "ai-memory"),
      undefined,
    );
  },
);
