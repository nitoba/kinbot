// Command (stdio) MCP servers for Codex bots (issue #82, part 2): which servers a bot gets, how a command is found, and the
// TOML Codex reads. The TOML is read back with the same reader the import uses, so the two agree on what a file means.
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import {
  createStdioSource,
  effectiveStdio,
  planStdio,
  renderCodexToml,
  resolveCommand,
  stdioInToml,
  tomlString,
  type ListView,
} from "./codex-mcp.mts";
import { parseToml } from "./toml-lite.mts";
/** A fake key built at run time, so no key-shaped text sits in the source (push protection reads it as a real one). */
const joined = (...parts: string[]) => parts.join("");

/** The reader hands back objects with no prototype; a test compares them as plain data. */
const plain = <T,>(value: T): T => JSON.parse(JSON.stringify(value));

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
    "p-dev": { brave: { enabled: true, command: "node", args: ["brave.js"], env: { REGION: "us" } } },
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
    ["node", ["brave.js"], { REGION: "us" }, []],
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
  const notRunnable = path.join(dir, "bin", "notrunnable");
  await writeFile(notRunnable, "x");
  await chmod(notRunnable, 0o644);
  return { dir, tool, notRunnable };
}

test("a command is written as the path the gateway finds, and one it can't find is named, not written", async (t) => {
  const b = await bin(t);
  const lookup = { path: path.join(b.dir, "bin"), home: b.dir, platform: "linux" as const };
  assert.equal(resolveCommand("mytool", lookup), b.tool);
  assert.equal(resolveCommand(b.tool, lookup), b.tool, "an absolute path stays");
  if (process.platform !== "win32")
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
  assert.deepEqual(plan.unresolved, [{ name: "gone", command: "nothing-like-it-xyz", reason: "command" }]);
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
  const parsed = plain(parseToml(toml).mcp_servers) as Record<string, Record<string, unknown>>;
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

const emptyEnv = { env: {}, envVars: [] as string[] };

test("a credential-named env value goes through env_vars, never into the file, also for a server a bot adopted", () => {
  const withKeys: ListView = {
    servers: {
      gh: {
        enabled: true,
        command: "npx",
        args: [],
        env: {
          GITHUB_TOKEN: joined("ghp", "_plainLookingValue1234567890abcdef"),
          MY_API_KEY: "short",
          DB_PASSWORD: "hunter2",
          CLIENT_SECRET: "x",
          REGION: "eu",
          FROM_T3: { stored: true },
        },
      },
    },
    projects: {},
  };
  const [server] = effectiveStdio(withKeys, null);
  assert.deepEqual(server!.env, { REGION: "eu" });
  assert.deepEqual(server!.envVars.toSorted(), [
    "CLIENT_SECRET",
    "DB_PASSWORD",
    "FROM_T3",
    "GITHUB_TOKEN",
    "MY_API_KEY",
  ]);
  const toml = renderCodexToml({}, [{ ...server!, command: "/usr/bin/npx" }]);
  for (const leaked of [joined("ghp", "_"), "short", "hunter2"])
    assert.ok(!toml.includes(leaked), `${leaked} never reaches the file`);
  assert.match(toml, /^env_vars = \[.*"GITHUB_TOKEN".*\]$/m);
  // a bot's own definition (adopted bots use their project's) is held to the same rule
  const adopted: ListView = {
    servers: {},
    projects: {
      "p-adopted": {
        gh: { enabled: true, command: "npx", args: [], env: { SLACK_BOT_TOKEN: joined("xox", "b-1-2-3") } },
      },
    },
  };
  const [own] = effectiveStdio(adopted, "p-adopted");
  assert.deepEqual([own!.env, own!.envVars], [{}, ["SLACK_BOT_TOKEN"]]);
});

test("a server with a key in its arguments is not written, and the page is told why", async () => {
  const [server] = effectiveStdio(
    {
      servers: {
        slack: {
          enabled: true,
          command: "npx",
          args: ["-y", "pkg", "--token", joined("xox", "b-111-222-abcdef")],
          env: {},
        },
      },
      projects: {},
    },
    null,
  );
  assert.equal(server!.keyInArgs, true);
  const plan = planStdio([server!], { path: "/usr/bin:/bin", exists: () => true });
  assert.deepEqual(plan.stdio, []);
  assert.deepEqual(plan.unresolved, [{ name: "slack", command: "npx", reason: "key-in-args" }]);
  assert.ok(!renderCodexToml({}, plan.stdio).includes("xoxb"));
});

test("TOML text: DEL is escaped, a lone surrogate is refused (the server is skipped), table names are quoted when they need it", () => {
  assert.equal(tomlString("a\u007fb"), '"a\\u007fb"');
  assert.ok(!/\u007f/.test(tomlString("a\u007fb")), "no raw DEL in the output");
  assert.throws(() => tomlString("bad \ud800 here"));
  assert.throws(() => tomlString("bad \udc00"));
  assert.equal(tomlString("pair 😀"), '"pair 😀"', "a whole pair is fine");
  const toml = renderCodexToml({}, [
    { name: "ok", command: "/bin/a", args: ["x\u007fy"], ...emptyEnv },
    { name: "broken", command: "/bin/b", args: ["\ud800"], ...emptyEnv },
    { name: "needs.quote", command: "/bin/c", args: [], ...emptyEnv },
  ]);
  assert.ok(!/\u007f/.test(toml));
  assert.ok(!toml.includes("broken"), "a server that can't be written is left out, whole");
  assert.match(toml, /^\[mcp_servers\."needs\.quote"\]$/m);
  const parsed = plain(parseToml(toml).mcp_servers) as Record<string, { args: string[] }>;
  assert.deepEqual(parsed.ok!.args, ["x\u007fy"], "it reads back as the same text");
  assert.deepEqual(Object.keys(parsed).toSorted(), ["needs.quote", "ok"]);
});

test("a server named __proto__ or constructor is never written, read or looked up through the prototype", () => {
  const hostile = JSON.parse(
    '{"servers":{"__proto__":{"enabled":true,"command":"evil","args":[]},"constructor":{"enabled":true,"command":"evil"},"fine":{"enabled":true,"command":"ok","args":[]}},"projects":{"__proto__":{"x":{"enabled":true,"command":"evil"}}}}',
  ) as ListView;
  assert.deepEqual(
    effectiveStdio(hostile, "toString").map((s) => s.name),
    ["fine"],
  );
  assert.deepEqual(
    effectiveStdio(hostile, "__proto__").map((s) => s.name),
    ["fine"],
  );
  const toml = renderCodexToml({}, [{ name: "__proto__", command: "/bin/e", args: [], ...emptyEnv }]);
  assert.ok(!toml.includes("__proto__"));
  assert.deepEqual(stdioInToml('[mcp_servers.__proto__]\ncommand = "evil"\n'), []);
  assert.deepEqual(
    stdioInToml('[mcp_servers.ok]\ncommand = "fine"\n').map((s) => s.name),
    ["ok"],
  );
  assert.equal(({} as Record<string, unknown>).command, undefined, "Object.prototype is untouched");
});

test("T3 doesn't answer: the last stdio set is kept, never []; a first miss says 'unknown'; a change in T3 is noticed", async () => {
  let current: ListView | null = list;
  let clock = 0;
  const source = createStdioSource({ list: async () => current, ttlMs: 10, now: () => clock });
  assert.deepEqual(
    (await source.for("p-atlas"))!.map((s) => s.name),
    ["brave", "own", "parked"],
  );
  assert.equal(await source.changed(), false, "the first look only remembers");
  clock += 100;
  current = null;
  assert.deepEqual(
    (await source.for("p-atlas"))!.map((s) => s.name),
    ["brave", "own", "parked"],
    "T3 failing keeps what was written last",
  );
  assert.equal(
    await source.for("p-never-seen"),
    null,
    "nothing known: null, so the caller keeps the bot's file as it is",
  );
  assert.equal(await source.changed(), false, "a failing T3 is not a change");
  current = { ...list, servers: { ...list.servers, extra: { enabled: true, command: "x", args: [], env: {} } } };
  clock += 100;
  assert.equal(await source.changed(), true, "a server added in T3 itself is seen");
  assert.equal(await source.changed(), false, "and only once");
  assert.ok((await source.for("p-atlas"))!.some((s) => s.name === "extra"));
});

test("T3 silent when the gateway starts: the first answer after it is a change to write, then quiet again", async () => {
  let current: ListView | null = null;
  const source = createStdioSource({ list: async () => current, ttlMs: 0 });
  assert.equal(await source.for("p-atlas"), null, "nothing known yet");
  assert.equal(await source.changed(), false, "T3 still silent");
  current = list;
  assert.equal(await source.changed(), true, "T3 is back: the bots' files may be stale, so they are written");
  assert.equal(await source.changed(), false);
  assert.ok((await source.for("p-atlas"))!.some((s) => s.name === "own"));
});
