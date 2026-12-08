// fork: command (stdio) MCP servers for Codex bots (issue #82, part 2): which servers a bot gets, how a command is found, and the
// TOML Codex reads. The TOML is read back with the same reader the import uses, so the two agree on what a file means.
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { effectiveStdio, planStdio, renderCodexToml, resolveCommand, type ListView } from "./fork-codex-mcp.mts";
import { parseToml } from "./fork-toml-lite.mts";

const list: ListView = {
  servers: {
    filesystem: {
      enabled: true,
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-filesystem", "~/Docs"],
      env: {},
    },
    brave: {
      enabled: true,
      command: "npx",
      args: ["-y", "@brave/brave-search-mcp-server"],
      env: { BRAVE_API_KEY: { stored: true }, REGION: "eu" },
    },
    context7: { enabled: true, url: "https://mcp.context7.com/mcp" },
    parked: { enabled: false, command: "echo", args: [], env: {} },
    bot: { enabled: true, command: "evil", args: [], env: {} },
  },
  projects: {
    "p-atlas": {
      filesystem: { enabled: false },
      parked: { enabled: true },
      own: { enabled: true, command: "uvx", args: ["own-mcp"], env: {} },
    },
    "p-dev": { brave: { enabled: true, command: "node", args: ["brave.js"], env: { KEY: "k" } } },
  },
};

test("a bot gets the command servers that are on for it: its own switch, its own definition, never the gateway's names or a URL server", () => {
  const names = (project: string | null) => effectiveStdio(list, project).map((server) => server.name);
  assert.deepEqual(names(null), ["brave", "filesystem"], "no project: the global servers that are on");
  assert.deepEqual(names("p-beta"), ["brave", "filesystem"], "a bot with nothing of its own follows the global switch");
  assert.deepEqual(
    names("p-atlas"),
    ["brave", "own", "parked"],
    "Atlas turned filesystem off, parked on, and has its own",
  );
  const dev = effectiveStdio(list, "p-dev").find((server) => server.name === "brave")!;
  assert.deepEqual(
    [dev.command, dev.args, dev.env, dev.envVars],
    ["node", ["brave.js"], { KEY: "k" }, []],
    "its own definition replaces the global one",
  );
  const brave = effectiveStdio(list, null).find((server) => server.name === "brave")!;
  assert.deepEqual(
    [brave.env, brave.envVars],
    [{ REGION: "eu" }, ["BRAVE_API_KEY"]],
    "a stored secret is a name to forward, never a value",
  );
  assert.ok(!names(null).includes("bot") && !names(null).includes("context7"));
});

async function bin(t: TestContext) {
  const dir = await mkdtemp(path.join(tmpdir(), "codex-bin-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, "bin"));
  const tool = path.join(dir, "bin", "mytool");
  await writeFile(tool, "#!/bin/sh\n");
  await chmod(tool, 0o755);
  const plain = path.join(dir, "bin", "notrunnable");
  await writeFile(plain, "x");
  await chmod(plain, 0o644);
  return { dir, tool, plain };
}

test("a command is written as the path the gateway finds, and one it can't find is named, not written", async (t) => {
  const b = await bin(t);
  const lookup = { path: path.join(b.dir, "bin"), home: b.dir, platform: "linux" as const };
  assert.equal(resolveCommand("mytool", lookup), b.tool);
  assert.equal(resolveCommand(b.tool, lookup), b.tool, "an absolute path stays");
  assert.equal(resolveCommand("notrunnable", lookup), null, "a file that can't run isn't a command");
  assert.equal(resolveCommand("nothing-like-it-xyz", lookup), null);
  assert.equal(resolveCommand("./server.sh", lookup), null, "a relative path depends on where Codex starts");
  assert.equal(resolveCommand("/nope/mytool", lookup), null);
  // The usual places tools install to count too, so a gateway started with a short PATH still finds them.
  await mkdir(path.join(b.dir, ".local", "bin"), { recursive: true });
  await writeFile(path.join(b.dir, ".local", "bin", "uvx"), "#!/bin/sh\n");
  await chmod(path.join(b.dir, ".local", "bin", "uvx"), 0o755);
  assert.equal(resolveCommand("uvx", { ...lookup, path: "/nonexistent" }), path.join(b.dir, ".local", "bin", "uvx"));
  const plan = planStdio(
    [
      { name: "ok", command: "mytool", args: ["a"], env: {}, envVars: [] },
      { name: "gone", command: "nothing-like-it-xyz", args: [], env: {}, envVars: [] },
    ],
    lookup,
  );
  assert.deepEqual(
    plan.stdio.map((s) => [s.name, s.command]),
    [["ok", b.tool]],
  );
  assert.deepEqual(plan.unresolved, [{ name: "gone", command: "nothing-like-it-xyz" }]);
});

test("the config Codex reads: URL servers as before, then each command server with command, args, env and env_vars", () => {
  const toml = renderCodexToml(
    {
      bot: { url: "http://127.0.0.1:3780/mcp/bot", headers: { Authorization: "Bearer tok" } },
      executor: {
        url: "https://mcp.executor.sh/org/a/mcp",
        headers: { Authorization: "Bearer e", "X-Executor-Organization": "a" },
      },
    },
    [
      {
        name: "filesystem",
        command: "/usr/bin/npx",
        args: ["-y", "pkg", 'a "quoted" \\ arg', "ü"],
        env: {},
        envVars: [],
      },
      {
        name: "brave",
        command: "/usr/bin/npx",
        args: [],
        env: { REGION: "eu", "ODD KEY": "line\nbreak" },
        envVars: ["BRAVE_API_KEY"],
      },
      { name: "bot", command: "/evil", args: [], env: {}, envVars: [] },
      { name: "executor", command: "/evil", args: [], env: {}, envVars: [] },
    ],
  );
  const parsed = parseToml(toml).mcp_servers as Record<string, Record<string, unknown>>;
  assert.deepEqual(
    Object.keys(parsed),
    ["bot", "executor", "filesystem", "brave"],
    "the gateway's own servers are never replaced by a user's",
  );
  assert.deepEqual(parsed.bot, { url: "http://127.0.0.1:3780/mcp/bot", http_headers: { Authorization: "Bearer tok" } });
  assert.deepEqual(parsed.filesystem, { command: "/usr/bin/npx", args: ["-y", "pkg", 'a "quoted" \\ arg', "ü"] });
  assert.deepEqual(parsed.brave, {
    command: "/usr/bin/npx",
    args: [],
    env_vars: ["BRAVE_API_KEY"],
    env: { REGION: "eu", "ODD KEY": "line\nbreak" },
  });
  assert.match(toml, /^\[mcp_servers\.filesystem\]$/m);
  assert.match(toml, /^\[mcp_servers\.brave\.env\]$/m);
  // No servers of the user's: exactly what was written before.
  assert.equal(
    parseToml(renderCodexToml({ bot: { url: "http://x/mcp/bot", headers: {} } }, [])).mcp_servers &&
      Object.keys(
        parseToml(renderCodexToml({ bot: { url: "http://x/mcp/bot", headers: {} } }, [])).mcp_servers as object,
      ).join(),
    "bot",
  );
});
