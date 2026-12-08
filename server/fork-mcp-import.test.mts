// fork: adding an MCP server without typing a command (issue #82, part 2): reading what Claude Code, Claude Desktop, Cursor and Codex
// already hold (from temp homes, never the real ones), reading a pasted snippet, the popular presets, and the import that saves.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import {
  freeName,
  leftOut,
  nameFor,
  normalizeEntry,
  parsePaste,
  stripJsonc,
  toInput,
} from "../shared/fork-mcp-import.mts";
import { PRESETS, needLine, presetInput, presetOf, searchPresets } from "../shared/fork-mcp-presets.mts";
import { createMcpImportRoutes } from "./fork-mcp-import-routes.mts";
import { MASK, importServers, readSource, readSources, sourceFile, viewSources } from "./fork-mcp-sources.mts";
import { parseToml } from "./fork-toml-lite.mts";

const SECRET = "BSA-real-secret-value-0123456789";

// ---------- TOML ----------

test("the TOML reader understands what a Codex config holds", () => {
  const toml = parseToml(`
# Codex
model = "gpt-5"
[mcp_servers.context7]
command = "npx"
args = ["-y", "@upstash/context7-mcp"]  # trailing comment
env_vars = [ "LOCAL_TOKEN", { name = "REMOTE", source = "remote" } ]
[mcp_servers.context7.env]
API_KEY = 'literal'
REGION = "eu"
[mcp_servers.figma]
url = "https://mcp.figma.com/mcp"
http_headers = { "X-Figma-Region" = "us-east-1", Other = "a" }
enabled = false
startup_timeout_sec = 20
[mcp_servers."odd.name"]
command = "x"
args = [
  "a",
  "b",   # comment
]
multi = """
line one
line two"""
[[profiles]]
name = "a"
[[profiles]]
name = "b"
`);
  const servers = toml.mcp_servers as Record<string, Record<string, unknown>>;
  assert.deepEqual(servers.context7, {
    command: "npx",
    args: ["-y", "@upstash/context7-mcp"],
    env_vars: ["LOCAL_TOKEN", { name: "REMOTE", source: "remote" }],
    env: { API_KEY: "literal", REGION: "eu" },
  });
  assert.deepEqual(servers.figma, {
    url: "https://mcp.figma.com/mcp",
    http_headers: { "X-Figma-Region": "us-east-1", Other: "a" },
    enabled: false,
    startup_timeout_sec: 20,
  });
  assert.deepEqual(servers["odd.name"]!.args, ["a", "b"]);
  assert.equal(servers["odd.name"]!.multi, "line one\nline two");
  assert.deepEqual(toml.profiles, [{ name: "a" }, { name: "b" }]);
  assert.equal(toml.model, "gpt-5");
  assert.throws(() => parseToml("a = "), /TOML/);
  assert.throws(() => parseToml('a = "open'), /isn't closed/);
  assert.throws(() => parseToml("[a\nb = 1"), /TOML/);
});

// ---------- names ----------

test("a server's name becomes one T3 accepts, and a taken one gets a number", () => {
  assert.equal(nameFor("Brave Search"), "brave-search");
  assert.equal(
    nameFor("postgres-analytics-readonly-replica-sandbox-with-a-very-long-name-here"),
    "postgres-analytics-readonly-replica-sandbox-with",
  );
  assert.equal(nameFor("1password"), "mcp-1password");
  assert.equal(nameFor("t3-code"), "t3-code-2");
  assert.equal(nameFor("!!!"), "server");
  assert.equal(freeName("github", new Set(["github", "github-2"])), "github-3");
  assert.equal(freeName("fresh", new Set(["github"])), "fresh");
});

// ---------- one server, in any tool's shape ----------

test("a stdio server, a URL server, and what can't run from Kinbot", () => {
  const stdio = normalizeEntry("fs", {
    command: "npx",
    args: ["-y", "pkg", "/home"],
    env: { REGION: "eu", API_KEY: SECRET },
  });
  assert.ok("transport" in stdio);
  assert.equal(stdio.transport, "stdio");
  assert.deepEqual(
    stdio.variables.map((v) => [v.name, v.secret, v.missing]),
    [
      ["REGION", false, false],
      ["API_KEY", true, false],
    ],
  );
  const remote = normalizeEntry("gh", {
    url: "https://api.githubcopilot.com/mcp/",
    type: "http",
    headers: { Authorization: "Bearer ${TOKEN}" },
  });
  assert.ok("transport" in remote);
  assert.deepEqual(
    remote.variables.map((v) => [v.secret, v.reference]),
    [[false, true]],
    "a header that names a variable holds no secret",
  );
  assert.ok("transport" in normalizeEntry("cursor", { httpUrl: "https://x.test/mcp" }));
  assert.match((normalizeEntry("w", { type: "ws", url: "ws://x" }) as { reason: string }).reason, /WebSocket/);
  assert.match((normalizeEntry("s", { type: "sdk" }) as { reason: string }).reason, /SDK/);
  assert.match((normalizeEntry("n", {}) as { reason: string }).reason, /neither a command nor a URL/);
  assert.match((normalizeEntry("b", { command: "x", url: "https://x.test" }) as { reason: string }).reason, /both/);
  assert.match((normalizeEntry("u", { url: "ftp://x" }) as { reason: string }).reason, /http/);
  assert.match((normalizeEntry("a", { command: "x", args: [{}] }) as { reason: string }).reason, /list of text/);
  const spaced = normalizeEntry("sp", { command: 'npx -y "my pkg"' });
  assert.ok("transport" in spaced);
  assert.deepEqual([spaced.command, spaced.args], ["npx", ["-y", "my pkg"]]);
  assert.match(spaced.warnings[0]!, /split/);
  const off = normalizeEntry("d", { command: "x", disabled: true });
  assert.ok("transport" in off && off.disabled);
});

test("a README's placeholder or an empty value is missing, not a value", () => {
  const server = normalizeEntry("b", {
    command: "x",
    env: { BRAVE_API_KEY: "YOUR_API_KEY_HERE", OTHER_KEY: "<your key>", EMPTY: "", FINE_TOKEN: "abc123def" },
  });
  assert.ok("transport" in server);
  assert.deepEqual(
    server.variables.map((v) => [v.name, v.missing]),
    [
      ["BRAVE_API_KEY", true],
      ["OTHER_KEY", true],
      ["EMPTY", true],
      ["FINE_TOKEN", false],
    ],
  );
  assert.deepEqual(leftOut(server, "copy"), ["BRAVE_API_KEY", "OTHER_KEY", "EMPTY"]);
  assert.deepEqual(leftOut(server, "omit"), ["BRAVE_API_KEY", "OTHER_KEY", "EMPTY", "FINE_TOKEN"]);
  assert.deepEqual(leftOut(server, "copy", { BRAVE_API_KEY: "typed" }), ["OTHER_KEY", "EMPTY"]);
});

test("the body saved carries a secret only when the person agreed, and a typed value for a missing one", () => {
  const server = normalizeEntry("b", {
    command: "npx",
    args: ["-y", "pkg"],
    env: { REGION: "eu", BRAVE_API_KEY: SECRET, MISSING_KEY: "YOUR_KEY_HERE" },
  });
  assert.ok("transport" in server);
  assert.deepEqual(
    toInput(server),
    { enabled: true, command: "npx", args: ["-y", "pkg"], env: { REGION: "eu" } },
    "no secret by default",
  );
  assert.ok(!JSON.stringify(toInput(server)).includes(SECRET));
  assert.deepEqual(toInput(server, { secrets: "copy" }).env, { REGION: "eu", BRAVE_API_KEY: { secret: SECRET } });
  assert.deepEqual(
    toInput(server, { overrides: { MISSING_KEY: "typed-1" } }).env,
    { REGION: "eu", MISSING_KEY: { secret: "typed-1" } },
    "a typed key is a secret",
  );
  const remote = normalizeEntry("h", {
    url: "https://x.test/mcp",
    headers: { "X-Team": "blue", Authorization: "Bearer abc" },
  });
  assert.ok("transport" in remote);
  assert.deepEqual(toInput(remote, { secrets: "copy", enabled: false }), {
    enabled: false,
    url: "https://x.test/mcp",
    headers: { "X-Team": "blue", Authorization: { secret: "Bearer abc" } },
  });
});

// ---------- pasted text ----------

test("comments and trailing commas are read, strings are left alone", () => {
  const text = '{ "a": "http://x // not a comment", // real\n "b": 1, /* more */ }';
  assert.deepEqual(JSON.parse(stripJsonc(text)), { a: "http://x // not a comment", b: 1 });
});

test("Claude Desktop's format, VS Code's, a bare map, one server and a README's fragment are all understood", () => {
  const readme = `{
    "mcpServers": {
      "github": { "url": "https://api.githubcopilot.com/mcp/" }, // remote
      "brave-search": { "command": "npx", "args": ["-y", "@brave/brave-search-mcp-server"], "env": { "BRAVE_API_KEY": "BSA-xxxxxxxx-1234" } }
    }
  }`;
  const parsed = parsePaste(readme);
  assert.ok(parsed.ok);
  assert.equal(parsed.shape, "mcpServers");
  assert.deepEqual(
    parsed.servers.map((s) => [s.name, s.transport]),
    [
      ["github", "http"],
      ["brave-search", "stdio"],
    ],
  );
  assert.equal(parsed.servers[1]!.variables[0]!.secret, true);
  const vscode = parsePaste('{ "servers": { "fs": { "type": "stdio", "command": "npx", "args": ["x"] } } }');
  assert.ok(vscode.ok && vscode.shape === "servers" && vscode.servers[0]!.name === "fs");
  const bare = parsePaste('{ "a": { "command": "x" }, "b": { "url": "https://b.test/mcp" } }');
  assert.ok(bare.ok && bare.shape === "map" && bare.servers.length === 2);
  const single = parsePaste('{ "command": "uvx", "args": ["mcp-server-fetch"] }');
  assert.ok(single.ok && single.shape === "single");
  assert.match(single.servers[0]!.warnings.join(" "), /pick one/);
  const fragment = parsePaste('"mcpServers": { "m": { "command": "npx", "args": ["-y", "m"] } }');
  assert.ok(fragment.ok && fragment.servers[0]!.name === "m");
  const dup = parsePaste(
    '{ "mcpServers": { "Brave Search": { "command": "x" }, "brave-search": { "command": "y" } } }',
  );
  assert.ok(dup.ok);
  assert.deepEqual(
    dup.servers.map((s) => s.name),
    ["brave-search", "brave-search-2"],
  );
});

test("what can't be understood is told in plain words, with the line", () => {
  assert.deepEqual(parsePaste("  "), { ok: false, error: "Paste the snippet first." });
  const broken = parsePaste('{\n "mcpServers": {\n  "a": { "command": "x" }\n  "b": {}\n }\n}');
  assert.ok(!broken.ok);
  assert.match(broken.error, /isn't valid JSON( \(around line \d+\))?\. Check for a missing comma/);
  assert.ok(!broken.error.includes("Unexpected"), "never the parser's own words");
  assert.match((parsePaste("[1,2]") as { error: string }).error, /JSON object/);
  assert.match((parsePaste('{ "mcpServers": [] }') as { error: string }).error, /object of servers/);
  assert.match((parsePaste('{ "hello": 1 }') as { error: string }).error, /No servers/);
  assert.match(
    (parsePaste('{ "mcpServers": { "x": { "type": "ws", "url": "ws://x" } } }') as { error: string }).error,
    /WebSocket/,
  );
  const half = parsePaste('{ "mcpServers": { "ok": { "command": "x" }, "bad": { "foo": 1 } } }');
  assert.ok(half.ok);
  assert.deepEqual(half.skipped, [{ name: "bad", reason: "It has neither a command nor a URL." }]);
});

// ---------- the popular presets ----------

test("each preset builds what it says it needs, and asks for nothing else", () => {
  assert.ok(PRESETS.length >= 8);
  assert.deepEqual(new Set(PRESETS.map((p) => p.id)).size, PRESETS.length);
  for (const preset of PRESETS) assert.match(preset.name, /^[a-z][a-z0-9_-]{0,47}$/, preset.id);
  assert.equal(needLine(presetOf("github")!.needs), "Sign in with GitHub");
  assert.equal(needLine(presetOf("playwright")!.needs), "Nothing to set up");
  assert.equal(needLine(presetOf("filesystem")!.needs), "Pick a folder");
  assert.equal(needLine(presetOf("brave-search")!.needs), "Needs an API key");
  assert.deepEqual(presetInput(presetOf("github")!, {}), {
    ok: true,
    input: { enabled: true, url: "https://api.githubcopilot.com/mcp/", headers: {} },
  });
  assert.deepEqual(presetInput(presetOf("playwright")!, {}), {
    ok: true,
    input: { enabled: true, command: "npx", args: ["@playwright/mcp@latest"], env: {} },
  });
  assert.deepEqual(presetInput(presetOf("filesystem")!, { folder: " ~/Docs " }), {
    ok: true,
    input: {
      enabled: true,
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-filesystem", "~/Docs"],
      env: {},
    },
  });
  assert.deepEqual(presetInput(presetOf("filesystem")!, {}), { ok: false, error: "Pick the folder it may use." });
  const brave = presetInput(presetOf("brave-search")!, { key: " BSA-1 " });
  assert.ok(brave.ok);
  assert.deepEqual(brave.input.env, { BRAVE_API_KEY: { secret: "BSA-1" } }, "the key is a secret, never plain text");
  assert.deepEqual(presetInput(presetOf("brave-search")!, {}), { ok: false, error: "Enter the Brave Search API key." });
  assert.deepEqual(
    searchPresets("browser").map((p) => p.id),
    ["playwright"],
  );
  assert.deepEqual(
    searchPresets("web")
      .map((p) => p.id)
      .toSorted(),
    ["brave-search", "fetch", "playwright"].toSorted(),
  );
  assert.equal(searchPresets("").length, PRESETS.length);
  assert.equal(searchPresets("nothing at all").length, 0);
});

// ---------- the other tools' files, from temp homes ----------

async function home(t: TestContext) {
  const dir = await mkdtemp(path.join(tmpdir(), "mcp-sources-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const put = async (relative: string, content: string | object) => {
    const file = path.join(dir, relative);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, typeof content === "string" ? content : JSON.stringify(content, null, 2));
    return file;
  };
  return { dir, put };
}

const CLAUDE_CODE = {
  numStartups: 3,
  mcpServers: {
    filesystem: {
      type: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-filesystem", "~/Docs"],
      env: {},
    },
    "brave-search": { command: "npx", args: ["-y", "@brave/brave-search-mcp-server"], env: { BRAVE_API_KEY: SECRET } },
    context7: { type: "http", url: "https://mcp.context7.com/mcp" },
  },
  projects: {
    "/work/app": {
      mcpServers: {
        sentry: { type: "http", url: "https://mcp.sentry.dev/mcp" },
        filesystem: {
          type: "stdio",
          command: "npx",
          args: ["-y", "@modelcontextprotocol/server-filesystem", "~/Docs"],
          env: {},
        },
      },
    },
    "/work/other": { mcpServers: { sentry: { type: "http", url: "https://mcp.sentry.dev/mcp?org=other" } } },
    "/work/empty": {},
  },
};
const CODEX = `model = "gpt-5"
[mcp_servers.postgres]
command = "uvx"
args = ["postgres-mcp", "--access-mode=restricted"]
[mcp_servers.postgres.env]
DATABASE_URI = "postgresql://u:${SECRET}@localhost/db"
[mcp_servers.figma]
url = "https://mcp.figma.com/mcp"
bearer_token_env_var = "FIGMA_TOKEN"
[mcp_servers.parked]
command = "echo"
enabled = false
`;

test("every tool's file is found at its documented path and read, with the secrets kept out of what the app is shown", async (t) => {
  const h = await home(t);
  await h.put(".claude.json", CLAUDE_CODE);
  await h.put(".codex/config.toml", CODEX);
  await h.put(".config/Claude/claude_desktop_config.json", {
    mcpServers: { memory: { command: "npx", args: ["-y", "@modelcontextprotocol/server-memory"] } },
    globalShortcut: "x",
  });
  await h.put(".cursor/mcp.json", {
    mcpServers: {
      linear: { url: "https://mcp.linear.app/mcp" },
      local: { command: "node", args: ["server.js"], env: { REGION: "eu", API_SECRET: "s3cret" } },
    },
  });
  const context = { home: h.dir, platform: "linux" as const };
  assert.equal(
    sourceFile("claude-desktop", context).file,
    path.join(h.dir, ".config", "Claude", "claude_desktop_config.json"),
  );
  assert.equal(
    sourceFile("claude-desktop", { home: h.dir, platform: "darwin" }).file,
    path.join(h.dir, "Library", "Application Support", "Claude", "claude_desktop_config.json"),
  );
  assert.equal(
    sourceFile("claude-desktop", { home: h.dir, platform: "win32", env: { APPDATA: "C:\\Users\\m\\AppData\\Roaming" } })
      .file,
    path.join("C:\\Users\\m\\AppData\\Roaming", "Claude", "claude_desktop_config.json"),
  );

  const sources = await readSources(context);
  assert.deepEqual(
    sources.map((s) => [s.id, s.found, s.servers.length]),
    [
      ["claude-code", true, 5],
      ["codex", true, 3],
      ["claude-desktop", true, 1],
      ["cursor", true, 2],
    ],
  );
  const code = sources[0]!;
  assert.deepEqual(
    code.servers.map((s) => [s.name, s.scope ?? null]),
    [
      ["filesystem", null],
      ["brave-search", null],
      ["context7", null],
      ["sentry", "/work/app"],
      ["sentry-2", "/work/other"],
    ],
    "the same server in a project and for the user is one row, and a name two servers share gets a number",
  );

  const codex = sources[1]!.servers;
  assert.deepEqual(
    codex.map((s) => [s.name, s.transport, s.disabled]),
    [
      ["postgres", "stdio", false],
      ["figma", "http", false],
      ["parked", "stdio", true],
    ],
  );
  assert.deepEqual(
    codex[1]!.variables.map((v) => [v.name, v.value, v.reference]),
    [["Authorization", "Bearer ${FIGMA_TOKEN}", true]],
  );

  // What the app is shown has no secret in it, anywhere.
  const view = viewSources(sources, {});
  const shown = JSON.stringify(view);
  for (const secret of [SECRET, "s3cret"])
    assert.ok(!shown.includes(secret), `no ${secret.slice(0, 6)}… in the answer`);
  const brave = view[0]!.servers.find((s) => s.name === "brave-search")!;
  assert.deepEqual(brave.variables, [
    { name: "BRAVE_API_KEY", secret: true, reference: false, missing: false, value: null },
  ]);
  const local = view[3]!.servers.find((s) => s.name === "local")!;
  assert.deepEqual(
    local.variables.map((v) => [v.name, v.secret, v.value]),
    [
      ["REGION", false, "eu"],
      ["API_SECRET", true, null],
    ],
  );
  assert.equal(MASK, "••••••••");
});

test("a tool that isn't installed is simply not found, and a file that can't be read says why in words", async (t) => {
  const h = await home(t);
  await h.put(".claude.json", "{ not json");
  await h.put(".codex/config.toml", "a = ");
  await h.put(".cursor/mcp.json", []);
  const sources = await readSources({ home: h.dir, platform: "linux" });
  assert.deepEqual(
    sources.map((s) => [s.id, s.found, s.error ?? null]),
    [
      ["claude-code", true, "It isn't valid JSON."],
      ["codex", true, "Kinbot couldn't read this TOML file."],
      ["claude-desktop", false, null],
      ["cursor", true, "It isn't a JSON object."],
    ],
  );
  const unreadable = await home(t);
  const file = await unreadable.put(".claude.json", "{}");
  if (process.platform !== "win32" && process.getuid?.() !== 0) {
    await chmod(file, 0o000);
    assert.equal((await readSource("claude-code", { home: unreadable.dir })).error, "Kinbot isn't allowed to read it.");
  }
});

test("reading never writes: every file is the same bytes and mode afterwards", async (t) => {
  const h = await home(t);
  const files = [
    await h.put(".claude.json", CLAUDE_CODE),
    await h.put(".codex/config.toml", CODEX),
    await h.put(".config/Claude/claude_desktop_config.json", { mcpServers: {} }),
    await h.put(".cursor/mcp.json", { mcpServers: {} }),
  ];
  const before = await Promise.all(
    files.map(
      async (file) => [await readFile(file, "utf8"), (await stat(file)).mode, (await stat(file)).mtimeMs] as const,
    ),
  );
  const context = { home: h.dir, platform: "linux" as const };
  await readSources(context);
  await importServers([{ key: "claude-code||filesystem", copySecrets: true }], context, {
    existing: {},
    save: async () => ({}),
  });
  const after = await Promise.all(
    files.map(
      async (file) => [await readFile(file, "utf8"), (await stat(file)).mode, (await stat(file)).mtimeMs] as const,
    ),
  );
  assert.deepEqual(after, before);
  // Nothing new appeared beside them either.
  assert.deepEqual(
    (await readSources({ home: h.dir })).map((s) => s.found),
    [true, true, true, true],
  );
});

test("servers already added are marked: the same command or address, or only the same name", async (t) => {
  const h = await home(t);
  await h.put(".claude.json", CLAUDE_CODE);
  const view = viewSources(await readSources({ home: h.dir }), {
    filesystem: { command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "~/Docs"] },
    "brave-search": { command: "other" },
  });
  const marks = Object.fromEntries(view[0]!.servers.map((s) => [s.name, s.existing]));
  assert.deepEqual(marks, {
    filesystem: "same",
    "brave-search": "name",
    context7: null,
    sentry: null,
    "sentry-2": null,
  });
});

// ---------- the import ----------

test("an import saves what was chosen, secrets only for the one the person agreed to, and says what a server lacks", async (t) => {
  const h = await home(t);
  await h.put(".claude.json", CLAUDE_CODE);
  await h.put(".codex/config.toml", CODEX);
  const saved: [string, Record<string, unknown>][] = [];
  const results = await importServers(
    [
      { key: "claude-code||brave-search" },
      { key: "claude-code||context7" },
      { key: "codex|postgres", copySecrets: true },
      { key: "codex|parked" },
      { key: "claude-code||nope" },
      { key: "claude-code||filesystem", name: "Not A Name" },
    ],
    { home: h.dir },
    {
      existing: { context7: { url: "https://elsewhere.test" } },
      save: async (name, input) => void saved.push([name, input]),
    },
  );
  assert.deepEqual(results, [
    { key: "claude-code||brave-search", ok: true, name: "brave-search", leftOut: ["BRAVE_API_KEY"], enabled: true },
    { key: "claude-code||context7", ok: true, name: "context7-2", leftOut: [], enabled: true },
    { key: "codex|postgres", ok: true, name: "postgres", leftOut: [], enabled: true },
    { key: "codex|parked", ok: true, name: "parked", leftOut: [], enabled: false },
    { key: "claude-code||nope", ok: false, error: "That server isn't in its file any more. Scan again." },
    {
      key: "claude-code||filesystem",
      ok: false,
      error: "Names use lowercase letters, digits, - and _, and start with a letter.",
    },
  ]);
  const byName = Object.fromEntries(saved);
  assert.deepEqual(
    byName["brave-search"],
    { enabled: true, command: "npx", args: ["-y", "@brave/brave-search-mcp-server"], env: {} },
    "its key was not copied",
  );
  assert.ok(!JSON.stringify(byName["brave-search"]).includes(SECRET));
  assert.deepEqual(
    byName.postgres!.env,
    { DATABASE_URI: { secret: "postgresql://u:" + SECRET + "@localhost/db" } },
    "a password inside a URL is a secret whatever the variable is called",
  );
  assert.deepEqual(byName["context7-2"], { enabled: true, url: "https://mcp.context7.com/mcp", headers: {} });
  assert.equal(byName.parked!.enabled, false);
});

test("a save that fails is reported for that server only, with the gateway's words", async (t) => {
  const h = await home(t);
  await h.put(".claude.json", CLAUDE_CODE);
  const results = await importServers(
    [{ key: "claude-code||filesystem" }, { key: "claude-code||context7" }],
    { home: h.dir },
    {
      existing: {},
      save: async (name) => {
        if (name === "filesystem") throw Object.assign(new Error("T3 Code didn't save the server."), { status: 502 });
      },
    },
  );
  assert.deepEqual(
    results.map((r) => r.ok),
    [false, true],
  );
  assert.equal((results[0] as { error: string }).error, "T3 Code didn't save the server.");
});

async function serve(t: TestContext, { origin = true, saved = [] as [string, unknown][] } = {}) {
  const h = await home(t);
  await h.put(".claude.json", CLAUDE_CODE);
  let changes = 0;
  const routes = createMcpImportRoutes({
    context: () => ({ home: h.dir, platform: "linux" }),
    existing: async () => ({
      filesystem: { command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "~/Docs"] },
    }),
    save: async (name, input) => void saved.push([name, input]),
    changed: () => void changes++,
    send: (res, status, body, headers) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    },
    readBody: async (req) => {
      let text = "";
      for await (const chunk of req) text += chunk;
      return JSON.parse(text || "{}");
    },
    requireJson: () => {},
    checkOrigin: () => origin,
  });
  const server = http.createServer(async (req, res) => {
    if (!(await routes.handle(req, res, new URL(req.url!, "http://x")))) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  );
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, route: string, body?: unknown) => {
    const response = await fetch(base + route, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, text, body: JSON.parse(text) as Record<string, any> };
  };
  return { call, saved, changes: () => changes };
}

test("the routes list what was found with no secret in it, and import only for the app's own origin", async (t) => {
  const s = await serve(t);
  const listed = await s.call("GET", "/api/mcp/import/sources");
  assert.equal(listed.status, 200);
  assert.ok(!listed.text.includes(SECRET));
  assert.equal(listed.body.sources[0].servers.find((x: any) => x.name === "filesystem").existing, "same");
  const done = await s.call("POST", "/api/mcp/import", {
    items: [{ key: "claude-code||brave-search", copySecrets: true }],
  });
  assert.equal(done.status, 200);
  assert.ok(!done.text.includes(SECRET), "not even in the answer to the import that copied it");
  assert.deepEqual(s.saved[0], [
    "brave-search",
    {
      enabled: true,
      command: "npx",
      args: ["-y", "@brave/brave-search-mcp-server"],
      env: { BRAVE_API_KEY: { secret: SECRET } },
    },
  ]);
  assert.equal(s.changes(), 1);
  assert.equal((await s.call("POST", "/api/mcp/import", { items: [] })).status, 400);
  assert.equal((await s.call("POST", "/api/mcp/import", { items: [{ nokey: 1 }] })).status, 400);
  const foreign = await serve(t, { origin: false });
  assert.equal(
    (await foreign.call("POST", "/api/mcp/import", { items: [{ key: "claude-code||context7" }] })).status,
    403,
  );
  assert.equal(foreign.saved.length, 0);
});
