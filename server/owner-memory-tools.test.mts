// (#116) The owner's ai-memory stays out of OpenCode and Kiro bots, and out of a bot's git worktrees. The OpenCode test runs
// the real `opencode` (skipped where it isn't installed) in a temp HOME whose global config has an `ai-memory` server and another,
// both pointing at a local server that counts the requests it gets. Kiro asks for a login before any command, so its file is
// checked for shape only.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { commitFiles } from "./bot-git.mts";
import { findBinary } from "./binaries.mts";
import { ownerToolShapes } from "./owner-memory.mts";
import { ownerToolShapesNow, writeMemoryOffFiles } from "./owner-memory-files.mts";
import {
  kiroConfigWithMemoryOff,
  kiroTransport,
  kiroUserConfig,
  openCodeConfigWithMemoryOff,
  openCodeForm,
  openCodeUserConfigs,
} from "./owner-memory-tools.mts";
import { hardeningRecordFile, isolationPlan, syncClaudeHardening } from "./isolation.mts";
import { later } from "./test-cleanup.mts";

const opencode = findBinary("opencode");

const OFF = { type: "remote", url: "http://127.0.0.1:9/off" };

test("OpenCode's form follows the owner's file: servers by default, the flat form when that is what they have", () => {
  assert.equal(openCodeForm([null, null]), "servers");
  assert.equal(openCodeForm(['{"mcp":{"servers":{"ai-memory":{}}}}', null]), "servers");
  assert.equal(openCodeForm([null, '{\n "mcp": {\n  // a note\n  "servers": {}\n }\n}']), "servers");
  assert.equal(openCodeForm(['{"mcp":{"ai-memory":{"type":"remote"}}}', null]), "flat");
  // (#116) `servers` not first under `mcp`, or after a block comment, is still OpenCode 2's form (the reviewer's probe
  // read both as flat, and the bot got an entry OpenCode 2 ignores).
  assert.equal(
    openCodeForm(['{"mcp": {"timeout": 5, "servers": {"ai-memory": {"type":"remote","url":"x"}}}}', null]),
    "servers",
  );
  assert.equal(openCodeForm([null, '{"mcp": { /* mine */ "servers": {"ai-memory": {}}}}']), "servers");
  assert.equal(
    openCodeForm([null, '{\n  // "servers": {}\n  "mcp": {"ai-memory": {"url": "http://a//b"},},\n}']),
    "flat",
    "a comment or a // in a string is no sign",
  );
  assert.equal(
    openCodeForm(['{"mcp":{"browse":{"type":"local"}}}', null]),
    "servers",
    "no ai-memory: nothing to follow",
  );
  assert.deepEqual(openCodeUserConfigs("/h", {}), [
    path.join("/h/.config/opencode/opencode.json"),
    path.join("/h/.config/opencode/opencode.jsonc"),
  ]);
  assert.deepEqual(openCodeUserConfigs("/h", { XDG_CONFIG_HOME: "/x" })[0], path.join("/x/opencode/opencode.json"));
  assert.equal(kiroUserConfig("/h", {}), path.join("/h/.kiro/settings/mcp.json"));
  assert.equal(kiroUserConfig("/h", { KIRO_HOME: "/k" }), path.join("/k/settings/mcp.json"));
});

test("a bot's opencode.json holds the owner's memory server switched off, whatever else it has", () => {
  const servers = JSON.parse(openCodeConfigWithMemoryOff(null, "servers")!);
  assert.deepEqual(servers, { mcp: { servers: { "ai-memory": { ...OFF, disabled: true } } } });
  const flat = JSON.parse(openCodeConfigWithMemoryOff("", "flat")!);
  assert.deepEqual(flat, { mcp: { "ai-memory": { ...OFF, enabled: false } } });
  const own = JSON.stringify({ theme: "x", mcp: { servers: { bot: { type: "remote", url: "http://b/mcp" } } } });
  const merged = JSON.parse(openCodeConfigWithMemoryOff(own, "servers")!);
  assert.equal(merged.theme, "x");
  assert.equal(merged.mcp.servers.bot.url, "http://b/mcp");
  assert.equal(merged.mcp.servers["ai-memory"].disabled, true);
  const text = openCodeConfigWithMemoryOff(own, "servers")!;
  assert.equal(openCodeConfigWithMemoryOff(text, "servers"), text, "converges: the same text when nothing changes");
  // A file that isn't an object, or that has comments, is not rewritten: the caller is told.
  assert.equal(openCodeConfigWithMemoryOff("[1]", "servers"), null);
  assert.equal(openCodeConfigWithMemoryOff('{\n // a note\n "a": 1\n}', "servers"), null);
});

test("a bot's Kiro MCP file holds the owner's memory server disabled, with the owner's transport", () => {
  assert.equal(kiroTransport(null), "url");
  assert.equal(
    kiroTransport('{"mcpServers":{"ai-memory":{"url":"http://x","headers":{"Authorization":"Bearer t"}}}}'),
    "url",
  );
  assert.equal(kiroTransport('{"mcpServers":{"ai-memory":{"command":"ai-memory"}}}'), "command");
  assert.equal(kiroTransport("{not json"), "url");
  assert.deepEqual(JSON.parse(kiroConfigWithMemoryOff(null, "url")!), {
    mcpServers: { "ai-memory": { url: "http://127.0.0.1:9/off", disabled: true } },
  });
  const own = JSON.stringify({ mcpServers: { arc: { url: "http://arc" } }, other: 1 });
  const merged = JSON.parse(kiroConfigWithMemoryOff(own, "command")!);
  assert.deepEqual(merged.mcpServers["ai-memory"], { command: "/bin/false", disabled: true });
  assert.equal(merged.mcpServers.arc.url, "http://arc");
  assert.equal(merged.other, 1);
  assert.equal(kiroConfigWithMemoryOff("[]", "url"), null);
});

test("the files are written inside the bot's folder, tracked for the commit, and the owner's files are only read", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "owner-tools-"));
  later(t, () => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const bot = path.join(root, "bot");
  mkdirSync(bot, { recursive: true });
  mkdirSync(path.join(home, ".config", "opencode"), { recursive: true });
  mkdirSync(path.join(home, ".kiro", "settings"), { recursive: true });
  const ownerOpenCode = JSON.stringify({
    mcp: { servers: { "ai-memory": { type: "remote", url: "http://o/mcp", headers: { Authorization: "Bearer o" } } } },
  });
  const ownerKiro = JSON.stringify({ mcpServers: { "ai-memory": { command: "ai-memory", env: { TOKEN: "o" } } } });
  writeFileSync(path.join(home, ".config", "opencode", "opencode.json"), ownerOpenCode);
  writeFileSync(path.join(home, ".kiro", "settings", "mcp.json"), ownerKiro);
  assert.deepEqual(await ownerToolShapesNow(home, {}), { openCode: "servers", kiro: "command" });
  const first = await writeMemoryOffFiles(bot, home, {});
  assert.deepEqual(first.changed, ["opencode.json", path.join(".kiro", "settings", "mcp.json")]);
  assert.deepEqual(first.problems, []);
  const text = readFileSync(path.join(bot, ".kiro", "settings", "mcp.json"), "utf8");
  assert.doesNotMatch(text, /"TOKEN"|ai-memory"?,/, "nothing of the owner's server is copied");
  assert.doesNotMatch(readFileSync(path.join(bot, "opencode.json"), "utf8"), /Bearer|http:\/\/o\//);
  assert.deepEqual((await writeMemoryOffFiles(bot, home, {})).changed, [], "converges");
  assert.equal(readFileSync(path.join(home, ".config", "opencode", "opencode.json"), "utf8"), ownerOpenCode);
  assert.equal(readFileSync(path.join(home, ".kiro", "settings", "mcp.json"), "utf8"), ownerKiro);
  // A file with comments is the bot's own: left as it is, and said.
  writeFileSync(path.join(bot, "opencode.json"), '{\n// mine\n"a":1}');
  const again = await writeMemoryOffFiles(bot, home, {});
  assert.deepEqual(again.problems, ["opencode.json"]);
  assert.equal(readFileSync(path.join(bot, "opencode.json"), "utf8"), '{\n// mine\n"a":1}');
  // The gateway's look at the owner's files rewrites the bots' only when the form they hold is no longer the one called for.
  const tracker = ownerToolShapes;
  tracker.wrote(["servers", "command"]);
  assert.equal(tracker.changed(["servers", "command"]), false);
  assert.equal(tracker.changed(["flat", "command"]), true, "the owner's form changed: rewrite the bots' files");
});

test("commitFiles commits only the files it is given, and only when they changed", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "commit-files-"));
  later(t, () => rmSync(root, { recursive: true, force: true }));
  const run = (...args: string[]) => {
    const result = spawnSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
      { cwd: root, encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  writeFileSync(path.join(root, "a.txt"), "a");
  assert.equal(await commitFiles(root, ["a.txt"], "no repo yet"), false);
  run("init", "-q", "-b", "main");
  assert.equal(await commitFiles(root, ["a.txt"], "no commit yet"), false, "the first commit takes it with the rest");
  run("add", "-A");
  run("commit", "-q", "-m", "first");
  mkdirSync(path.join(root, ".claude"));
  writeFileSync(path.join(root, ".claude", "settings.json"), "{}");
  writeFileSync(path.join(root, "other.txt"), "staged by someone else");
  run("add", "other.txt");
  assert.equal(await commitFiles(root, [path.join(".claude", "settings.json")], "settings"), true);
  assert.equal(run("show", "--name-only", "--format=", "HEAD"), ".claude/settings.json");
  assert.match(run("status", "--porcelain"), /^A\s+other\.txt/m, "what was staged stays staged, uncommitted");
  assert.equal(await commitFiles(root, [path.join(".claude", "settings.json")], "again"), false, "nothing changed");
  writeFileSync(path.join(root, ".gitignore"), "ignored.json\n");
  writeFileSync(path.join(root, "ignored.json"), "{}");
  assert.equal(
    await commitFiles(root, ["ignored.json"], "ignored"),
    true,
    "the gateway's own file is committed even when the bot's .gitignore names it (#116 review)",
  );
});

function bot116(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "repair-"));
  later(t, () => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const paths = {
    home,
    kinbotHome: path.join(home, ".kinbot"),
    botsRoot: path.join(home, ".kinbot", "bots"),
    vaultFile: path.join(home, ".kinbot", "vault.enc"),
    vaultKeyFile: path.join(home, ".kinbot", ".vault-key"),
  };
  const bot = path.join(paths.botsRoot, "fiscal");
  mkdirSync(path.join(bot, ".claude"), { recursive: true });
  return { paths, bot, file: path.join(bot, ".claude", "settings.local.json") };
}

test("a bot's settings.local.json that isn't a JSON object is rewritten, with the old text kept beside it", async (t) => {
  const { paths, bot, file } = bot116(t);
  const sync = (options: { repair?: boolean }) =>
    syncClaudeHardening({
      enabled: false,
      privacy: true,
      plan: isolationPlan(paths),
      botDir: bot,
      recordFile: hardeningRecordFile(paths.kinbotHome, bot),
      ...options,
    });
  for (const broken of ["[1, 2]", "{ not json", '"text"', "null"]) {
    writeFileSync(file, broken);
    rmSync(`${file}.invalid`, { force: true });
    // A project's own file is left alone.
    assert.equal(await sync({}), "not an object");
    assert.equal(readFileSync(file, "utf8"), broken);
    // A bot's own is the gateway's: the deny and the hooks switch go in.
    assert.equal(await sync({ repair: true }), "repaired", broken);
    const settings = JSON.parse(readFileSync(file, "utf8"));
    assert.deepEqual(settings.deniedMcpServers, [{ serverName: "ai-memory" }]);
    assert.equal(settings.disableAllHooks, true);
    assert.equal(readFileSync(`${file}.invalid`, "utf8"), broken, "what was there is kept");
    assert.equal(await sync({ repair: true }), "done", "and the next run has nothing to repair");
  }
  assert.ok(existsSync(file));
});

/** A little MCP-looking server that counts the requests each path gets. */
async function counter() {
  const hits = new Map<string, number>();
  const server = http.createServer((req, res) => {
    hits.set(req.url ?? "", (hits.get(req.url ?? "") ?? 0) + 1);
    req.resume();
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    hits,
    port: (server.address() as AddressInfo).port,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

test(
  "a bot's OpenCode never reaches the owner's ai-memory server, and still reaches its other servers",
  { skip: !opencode && "opencode is not installed", timeout: 240_000 },
  async (t) => {
    const root = mkdtempSync(path.join(tmpdir(), "owner-opencode-"));
    later(t, () => rmSync(root, { recursive: true, force: true }));
    const home = path.join(root, "home");
    const config = path.join(home, ".config");
    mkdirSync(path.join(config, "opencode"), { recursive: true });
    const server = await counter();
    later(t, () => server.close());
    const url = (name: string) => `http://127.0.0.1:${server.port}/${name}`;
    writeFileSync(
      path.join(config, "opencode", "opencode.json"),
      JSON.stringify({
        mcp: {
          servers: {
            "ai-memory": { type: "remote", url: url("memory") },
            other: { type: "remote", url: url("other") },
          },
        },
      }),
    );
    // What a session does first: start in the folder, connect the servers it is configured with. No model is asked for one.
    let said = "";
    const session = (cwd: string) =>
      new Promise<void>((resolve) => {
        server.hits.clear();
        said = "";
        const child = spawn(opencode!, ["--standalone", "run", "-m", "nope/none", "hi"], {
          cwd,
          stdio: ["ignore", "ignore", "pipe"],
          env: {
            PATH: process.env.PATH,
            HOME: home,
            XDG_CONFIG_HOME: config,
            XDG_DATA_HOME: path.join(home, ".local", "share"),
            XDG_CACHE_HOME: path.join(home, ".cache"),
            XDG_STATE_HOME: path.join(home, ".state"),
          },
        });
        child.stderr!.on("data", (chunk) => (said += chunk));
        const stop = setTimeout(() => child.kill("SIGKILL"), 60_000);
        child.on("exit", () => (clearTimeout(stop), resolve()));
      });
    const owner = path.join(root, "owner-project");
    const bot = path.join(root, "bots", "fiscal");
    mkdirSync(owner, { recursive: true });
    mkdirSync(bot, { recursive: true });
    await session(owner);
    // An older OpenCode (2.0.x) has no `--standalone`: it starts no session here, so there is nothing to prove.
    if (/Unrecognized flag: --standalone/.test(said)) return t.skip("this OpenCode has no --standalone");
    assert.ok(server.hits.get("/memory"), `the owner's own session connects it: ${[...server.hits.keys()]}`);
    assert.ok(server.hits.get("/other"));
    const written = await writeMemoryOffFiles(bot, home, { XDG_CONFIG_HOME: config });
    assert.deepEqual(written.problems, []);
    await session(bot);
    assert.equal(server.hits.get("/memory"), undefined, `the bot never connects it: ${[...server.hits.keys()]}`);
    assert.ok(server.hits.get("/other"), "the owner's other servers stay: bots use them");
  },
);
