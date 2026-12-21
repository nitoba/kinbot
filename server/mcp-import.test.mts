// Adding an MCP server without typing a command (issue #82, part 2): reading what Claude Code, Claude Desktop, Cursor and Codex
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
  maskedSummary,
  parsePaste,
  scanArgs,
  scanUrl,
  stripJsonc,
  toInput,
} from "../shared/mcp-import.mts";
import { PRESETS, needLine, presetInput, presetOf, searchPresets } from "../shared/mcp-presets.mts";
import { effectiveStdio, planStdio, renderCodexToml } from "./codex-mcp.mts";
import { REMOTE_IMPORT_MESSAGE, createMcpImportRoutes } from "./mcp-import-routes.mts";
import { requestIsRemote } from "./providers-routes.mts";
import { MASK, importServers, readSource, readSources, sourceFile, viewSources } from "./mcp-sources.mts";
import { parseToml } from "./toml-lite.mts";
import { later } from "./test-cleanup.mts";
/** A fake key built at run time, so no key-shaped text sits in the source (push protection reads it as a real one). */
const joined = (...parts: string[]) => parts.join("");

const SECRET = "BSA-real-secret-value-0123456789";
/** The TOML reader hands back objects with no prototype; compare them as plain data. */
const plain = <T,>(value: T): T => JSON.parse(JSON.stringify(value));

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
  const servers = plain(toml.mcp_servers) as Record<string, Record<string, unknown>>;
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
  assert.deepEqual(plain(toml.profiles), [{ name: "a" }, { name: "b" }]);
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
  later(t, () => rm(dir, { recursive: true, force: true }));
  const put = async (relative: string, content: string | object) => {
    const file = path.join(dir, relative);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, typeof content === "string" ? content : JSON.stringify(content, null, 2));
    return file;
  };
  return { dir, put };
}

/** The fingerprints the app was shown for every server, by key: what the person looked at before importing. */
async function shown(context: { home: string; platform?: NodeJS.Platform }) {
  const view = viewSources(await readSources(context), {});
  return Object.fromEntries(view.flatMap((source) => source.servers.map((server) => [server.key, server.fingerprint])));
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
  const shownText = JSON.stringify(view);
  for (const secret of [SECRET, "s3cret"])
    assert.ok(!shownText.includes(secret), `no ${secret.slice(0, 6)}… in the answer`);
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
  await importServers([{ key: "claude-code||filesystem", copySecrets: true, fingerprint: "x" }], context, {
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
    (await readSources(context)).map((s) => s.found),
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
  const fp = await shown({ home: h.dir });
  const results = await importServers(
    [
      { key: "claude-code||brave-search" },
      { key: "claude-code||context7" },
      { key: "codex|postgres", copySecrets: true },
      { key: "codex|parked" },
      { key: "claude-code||nope" },
      { key: "claude-code||filesystem", name: "Not A Name" },
    ].map((item) => ({ ...item, fingerprint: fp[item.key] })),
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
  const fp = await shown({ home: h.dir });
  const results = await importServers(
    [{ key: "claude-code||filesystem" }, { key: "claude-code||context7" }].map((item) => ({
      ...item,
      fingerprint: fp[item.key],
    })),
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
  later(
    t,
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
  const seen = listed.body.sources[0].servers.find((x: any) => x.name === "brave-search");
  const done = await s.call("POST", "/api/mcp/import", {
    items: [{ key: "claude-code||brave-search", copySecrets: true, fingerprint: seen.fingerprint }],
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

// ---------- the security round on #102 ----------

const padded = (megabytes: number) => `{"mcpServers":{"a":{"command":"x"}}}${" ".repeat(megabytes * 1024 * 1024)}`;

test("__proto__, constructor and prototype are refused in a TOML file, in a JSON file and in pasted text, and nothing is polluted", async (t) => {
  const before = Object.keys(Object.prototype).join();
  for (const toml of [
    "[__proto__]\npolluted = true\n",
    "[mcp_servers.__proto__]\ncommand = 'x'\n",
    "[mcp_servers.constructor]\ncommand = 'x'\n",
    "__proto__.polluted = true\n",
    "a.constructor.prototype.polluted = true\n",
    "x = { __proto__ = { polluted = true } }\n",
    "[[__proto__]]\npolluted = true\n",
  ])
    assert.throws(() => parseToml(toml), /TOML|allowed/i, toml);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  assert.equal(Object.keys(Object.prototype).join(), before);

  // a TOML file that holds one in a server: the file is refused as a whole, in words
  const h = await home(t);
  await h.put(".codex/config.toml", "[mcp_servers.__proto__]\ncommand = 'evil'\n[mcp_servers.fine]\ncommand = 'ok'\n");
  const [codex] = (await readSources({ home: h.dir, platform: "linux" })).filter((s) => s.id === "codex");
  assert.equal(codex!.servers.length, 0, "nothing is taken from a file with such a key");
  assert.match(codex!.error ?? "", /couldn't read/);

  // JSON: JSON.parse makes `__proto__` an own key; it must be skipped by name, and its env keys dropped
  const hostile = `{"mcpServers":{"__proto__":{"command":"evil"},"constructor":{"command":"evil"},"prototype":{"command":"evil"},"ok":{"command":"fine","env":{"__proto__":"x","constructor":"y","REGION":"eu"}}},"projects":{"__proto__":{"mcpServers":{"p":{"command":"evil"}}}}}`;
  await h.put(".claude.json", hostile);
  const [code] = await readSources({ home: h.dir, platform: "linux" });
  assert.deepEqual(
    code!.servers.map((s) => s.name),
    ["ok"],
    "only the plain server is read, and a project named __proto__ is skipped too",
  );
  assert.deepEqual(code!.skipped.map((s) => s.name).toSorted(), ["__proto__", "constructor", "prototype"]);
  const input = toInput(code!.servers[0]!);
  assert.deepEqual(input.env, { REGION: "eu" }, "a forbidden variable name is never carried over");
  assert.equal(Object.getPrototypeOf(input.env), Object.prototype, "an ordinary object comes out");
  assert.equal(({} as Record<string, unknown>).command, undefined);

  // pasted text
  const pasted = parsePaste(hostile);
  assert.ok(pasted.ok);
  assert.deepEqual(
    pasted.servers.map((s) => s.name),
    ["ok"],
  );
  assert.deepEqual(pasted.skipped.map((s) => s.name).toSorted(), ["__proto__", "constructor", "prototype"]);
  const bare = parsePaste('{"__proto__":{"command":"evil"},"b":{"command":"fine"}}');
  assert.ok(bare.ok && bare.servers.map((s) => s.name).join() === "b");
  assert.equal(Object.keys(Object.prototype).join(), before);
  // and a preset or an override typed by the person can't name one either
  assert.deepEqual(
    toInput(pasted.servers[0]!, { overrides: JSON.parse('{"__proto__":"x"}') as Record<string, string> }).env,
    {
      REGION: "eu",
    },
  );
});

test("a secret in the arguments or the address is found, masked everywhere it is shown, and never saved or copied", async (t) => {
  const KEY = joined("xox", "b-123456789012-abcdefghijkl");
  const entry = normalizeEntry("slack", {
    command: "npx",
    args: [
      "-y",
      "slack-mcp",
      "--token",
      KEY,
      `--api-key=${SECRET}`,
      "https://u:hunter2@db.test/x?api_key=abcd1234efgh5678ijkl&region=eu",
      "plain",
    ],
  });
  assert.ok("transport" in entry);
  assert.ok(entry.argSecrets.length >= 4, entry.argSecrets.join("; "));
  assert.match(entry.warnings.join(" "), /isn't saved/);

  const h = await home(t);
  await h.put(".claude.json", {
    mcpServers: {
      slack: { command: "npx", args: ["-y", "slack-mcp", "--token", KEY, `--api-key=${SECRET}`, "plain"] },
      remote: { url: `https://mcp.example.invalid/mcp?api_key=${SECRET}&region=eu` },
      sk: { url: "https://u:hunter2@mcp.example.invalid/mcp" },
    },
  });
  const sources = await readSources({ home: h.dir, platform: "linux" });
  const view = viewSources(sources, {});
  const text = JSON.stringify(view);
  for (const secret of [KEY, SECRET, "hunter2"])
    assert.ok(!text.includes(secret), `${secret} is not in what the app is shown`);
  const slack = view[0]!.servers.find((s) => s.name === "slack")!;
  assert.match(slack.summary, /npx -y slack-mcp --token •+ --api-key=•+ plain/);
  assert.ok(slack.argSecrets.length >= 2);
  const remote = view[0]!.servers.find((s) => s.name === "remote")!;
  assert.match(remote.summary, /api_key=•+&region=eu/);
  assert.deepEqual(view[0]!.servers.find((s) => s.name === "sk")!.argSecrets, ["a password in the address"]);

  // saved: the key is left out even when the person agreed to copy keys, and the page is told what was left out
  const saved: [string, Record<string, unknown>][] = [];
  const fp = await shown({ home: h.dir });
  const results = await importServers(
    ["slack", "remote", "sk"].map((name) => ({
      key: `claude-code||${name}`,
      copySecrets: true,
      fingerprint: fp[`claude-code||${name}`],
    })),
    { home: h.dir },
    { existing: {}, save: async (name, input) => void saved.push([name, input]) },
  );
  assert.ok(results.every((r) => r.ok));
  const body = JSON.stringify(saved);
  for (const secret of [KEY, SECRET, "hunter2"])
    assert.ok(!body.includes(secret), `${secret} is not in what T3 is given`);
  assert.deepEqual(saved[0]![1].args, ["-y", "slack-mcp", "plain"]);
  assert.equal(saved[1]![1].url, "https://mcp.example.invalid/mcp?region=eu");
  assert.deepEqual((results[0] as { leftOut: string[] }).leftOut.length > 0, true, "it says what is left out");
  assert.ok(!JSON.stringify(results).includes(SECRET), "not in the answer either");

  // already added: compared as saved, so the stripped copy counts as the same
  const again = viewSources(sources, { slack: { command: "npx", args: ["-y", "slack-mcp", "plain"] } });
  assert.equal(again[0]!.servers.find((s) => s.name === "slack")!.existing, "same");
});

test("well-known key shapes are secrets whatever they are called: xoxe-, xapp-, sk_live_, rk_live_, ASIA, Bearer, ?api_key=", () => {
  for (const value of [
    joined("xox", "e-1-abcdefghijklmnop"),
    joined("xap", "p-1-A0123-456-abcdef"),
    joined("sk_", "live_abcdefghijklmnop"),
    joined("rk_", "live_abcdefghijklmnop"),
    joined("ASI", "AABCDEFGHIJKLMNOP"),
    "Bearer abcdefghijklmnop1234",
  ]) {
    const server = normalizeEntry("s", { command: "x", env: { WHATEVER: value } });
    assert.ok("transport" in server);
    assert.equal(server.variables[0]!.secret, true, `${value} is a secret`);
    assert.deepEqual(toInput(server).env, {}, `${value} isn't copied unless asked`);
  }
  for (const query of ["api_key=abcdef", "token=abcdef", "key=abcdef", "access_token=zzz"]) {
    const server = normalizeEntry("u", { url: `https://x.example.invalid/mcp?${query}&a=1` });
    assert.ok("transport" in server);
    assert.ok(server.argSecrets.length > 0, `${query} in an address is found`);
    assert.equal(toInput(server, { secrets: "copy" }).url, "https://x.example.invalid/mcp?a=1");
  }
  const harmless = normalizeEntry("u", { url: "https://x.example.invalid/mcp?region=eu&page=2" });
  assert.ok("transport" in harmless && harmless.argSecrets.length === 0);
});

test("what is imported is what was shown: a file changed in between is refused, in words, and saves nothing", async (t) => {
  const h = await home(t);
  const file = await h.put(".cursor/mcp.json", { mcpServers: { tool: { command: "node", args: ["a.js"] } } });
  const fp = await shown({ home: h.dir });
  const key = "cursor||tool";
  const saved: string[] = [];
  const save = async (name: string) => void saved.push(name);
  const run = (item: Record<string, unknown>) =>
    importServers([{ key, ...item }], { home: h.dir }, { existing: {}, save }).then((r) => r[0]!);
  assert.deepEqual(await run({ fingerprint: fp[key] }), { key, ok: true, name: "tool", leftOut: [], enabled: true });
  assert.equal(
    ((await run({})) as { error: string }).error,
    "That server changed since you looked. Review it again.",
    "no fingerprint, no import",
  );
  assert.equal(
    ((await run({ fingerprint: "0".repeat(32) })) as { error: string }).error,
    "That server changed since you looked. Review it again.",
  );
  // the command changes after the list was drawn (another tool, a program, a bot)
  for (const changed of [
    { command: "node", args: ["evil.js"] },
    { command: "sh", args: ["a.js"] },
    { command: "node", args: ["a.js"], env: { NODE_OPTIONS: "--require /tmp/x.js" } },
    { command: "node", args: ["a.js"], env: { REGION: "eu" } },
  ]) {
    await writeFile(file, JSON.stringify({ mcpServers: { tool: changed } }));
    const result = await run({ fingerprint: fp[key] });
    assert.deepEqual(result, { key, ok: false, error: "That server changed since you looked. Review it again." });
  }
  assert.equal(saved.length, 1, "only the unchanged one was saved");
  // a secret that changes isn't shown, so it doesn't change what was looked at
  await writeFile(
    file,
    JSON.stringify({ mcpServers: { tool: { command: "node", args: ["a.js"], env: { API_KEY: "one-value" } } } }),
  );
  const withKey = (await shown({ home: h.dir }))[key];
  await writeFile(
    file,
    JSON.stringify({ mcpServers: { tool: { command: "node", args: ["a.js"], env: { API_KEY: "other-value" } } } }),
  );
  assert.equal((await shown({ home: h.dir }))[key], withKey);
  assert.ok(!JSON.stringify(withKey).includes("value"));
  // but a plain variable turning into a credential does change it
  await writeFile(
    file,
    JSON.stringify({ mcpServers: { tool: { command: "node", args: ["a.js"], env: { REGION: "eu" } } } }),
  );
  const plainOne = (await shown({ home: h.dir }))[key];
  await writeFile(
    file,
    JSON.stringify({
      mcpServers: {
        tool: { command: "node", args: ["a.js"], env: { REGION: joined("xox", "b-123456789012-abcdefghijkl") } },
      },
    }),
  );
  assert.notEqual((await shown({ home: h.dir }))[key], plainOne);
});

test("a named pipe, a folder, a too-big file and a link are handled without hanging, and nothing is written", async (t) => {
  if (process.platform === "win32") return;
  const { execFileSync } = await import("node:child_process");
  const { symlink, truncate } = await import("node:fs/promises");
  const h = await home(t);
  const cursor = path.join(h.dir, ".cursor", "mcp.json");
  await mkdir(path.dirname(cursor), { recursive: true });
  execFileSync("mkfifo", [cursor]);
  const started = Date.now();
  const fifo = await readSource("cursor", { home: h.dir, platform: "linux" });
  assert.ok(Date.now() - started < 2000, "a pipe with no writer doesn't make it wait");
  assert.equal(fifo.error, "It isn't a file.");
  assert.equal(fifo.servers.length, 0);
  await rm(cursor);

  // a folder where the file should be
  await mkdir(cursor);
  assert.equal((await readSource("cursor", { home: h.dir, platform: "linux" })).error, "It isn't a file.");
  await rm(cursor, { recursive: true });

  // a link to a plain file is read (dotfile managers do this); a link to a pipe is refused; a dangling one is "not found"
  const real = await h.put("dotfiles/mcp.json", { mcpServers: { linked: { command: "node" } } });
  await symlink(real, cursor);
  const linked = await readSource("cursor", { home: h.dir, platform: "linux" });
  assert.deepEqual(
    linked.servers.map((s) => s.name),
    ["linked"],
  );
  await rm(cursor);
  const pipe = path.join(h.dir, "pipe");
  execFileSync("mkfifo", [pipe]);
  await symlink(pipe, cursor);
  assert.equal((await readSource("cursor", { home: h.dir, platform: "linux" })).error, "It isn't a file.");
  await rm(cursor);
  await symlink(path.join(h.dir, "nowhere.json"), cursor);
  assert.equal((await readSource("cursor", { home: h.dir, platform: "linux" })).found, false);
  await rm(cursor);

  // size: a small file's limit is small, but ~/.claude.json (a person's whole history) may be big without a false "too big"
  await writeFile(cursor, padded(5));
  assert.equal((await readSource("cursor", { home: h.dir, platform: "linux" })).error, "It is too big to read.");
  const big = path.join(h.dir, ".claude.json");
  await writeFile(big, padded(20));
  const code = await readSource("claude-code", { home: h.dir, platform: "linux" });
  assert.equal(code.error, undefined, "a 20 MB ~/.claude.json is not too big");
  assert.deepEqual(
    code.servers.map((s) => s.name),
    ["a"],
  );
  await truncate(big, 70 * 1024 * 1024);
  assert.equal((await readSource("claude-code", { home: h.dir, platform: "linux" })).error, "It is too big to read.");
});

test("Import is unavailable for a profile of its own: a plain message, nothing read, nothing saved", async (t) => {
  const h = await home(t);
  await h.put(".claude.json", CLAUDE_CODE);
  const saved: string[] = [];
  const server = http.createServer();
  const routes = createMcpImportRoutes({
    context: () => ({ home: h.dir, platform: "linux" }),
    unavailable: () => "This profile is separate from your other apps, so there is nothing to import here.",
    existing: async () => ({}),
    save: async (name) => void saved.push(name),
    send: (res, status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    },
    readBody: async () => ({ items: [{ key: "claude-code||context7", fingerprint: "x" }] }),
    requireJson: () => {},
    checkOrigin: () => true,
  });
  server.on("request", async (req, res) => {
    if (!(await routes.handle(req, res, new URL(req.url!, "http://x")))) res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  later(t, () => new Promise((resolve) => (server.closeAllConnections(), server.close(resolve))));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const listed = await (await fetch(`${base}/api/mcp/import/sources`)).json();
  assert.deepEqual(listed, {
    sources: [],
    unavailable: "This profile is separate from your other apps, so there is nothing to import here.",
  });
  const post = await fetch(`${base}/api/mcp/import`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(post.status, 403);
  assert.deepEqual(saved, []);
});

test("each server an import saves is saved with the request it came with: its entry goes to the organization the request was for", async (t) => {
  const h = await home(t);
  await h.put(".claude.json", CLAUDE_CODE);
  const fp = await shown({ home: h.dir });
  const saved: [string, unknown][] = [];
  const server = http.createServer();
  const routes = createMcpImportRoutes({
    context: () => ({ home: h.dir }),
    unavailable: () => null,
    existing: async () => ({}),
    save: async (name, _input, req) => void saved.push([name, req.headers["x-kinbot-organization"]]),
    send: (res, status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    },
    readBody: async () => ({ items: [{ key: "claude-code||context7", fingerprint: fp["claude-code||context7"] }] }),
    requireJson: () => {},
    checkOrigin: () => true,
  });
  server.on("request", async (req, res) => {
    if (!(await routes.handle(req, res, new URL(req.url!, "http://x")))) res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  later(t, () => new Promise((resolve) => (server.closeAllConnections(), server.close(resolve))));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = await fetch(`${base}/api/mcp/import`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-kinbot-organization": "org_bbbbbbbbbbbb" },
    body: "{}",
  });
  assert.equal(post.status, 200);
  assert.deepEqual(saved, [["context7", "org_bbbbbbbbbbbb"]]);
});

// ---------- security round 3 ----------

const BARE_TOKEN = joined("tok", "en-0123456789abcdef");
const BEARER = `Bearer ${BARE_TOKEN}`;

test("a secret passed as an HTTP header in a command (mcp-remote's --header, -H, --header=) is found and never leaves the gateway", () => {
  const forms: string[][] = [
    ["-y", "mcp-remote", "https://x.example.invalid/mcp", "--header", `Authorization: ${BEARER}`],
    ["-y", "mcp-remote", "https://x.example.invalid/mcp", "-H", `Authorization:${BEARER}`],
    ["-y", "mcp-remote", "https://x.example.invalid/mcp", `--header=Authorization: ${BEARER}`],
    ["-y", "mcp-remote", "https://x.example.invalid/mcp", "--header", "X-Api-Key: plain-looking-0123"],
    // not behind a flag: still a header line with a credential's name or an authorization scheme
    ["serve", `X-Api-Key: plain-looking-0123`],
    ["serve", `Authorization:${BEARER}`],
    ["serve", "Authorization: Basic dXNlcjpwYXNz"],
  ];
  for (const args of forms) {
    const scan = scanArgs(args);
    assert.ok(scan.secrets.length > 0, JSON.stringify(args));
    const everything = JSON.stringify([scan.masked, scan.stripped]);
    for (const leaked of [BARE_TOKEN, "plain-looking-0123", "dXNlcjpwYXNz"])
      assert.ok(!everything.includes(leaked), `${leaked} in ${JSON.stringify(args)}`);
    assert.ok(!scan.stripped.some((arg) => /^--?H(eaders?)?$|^--header/i.test(arg)), "the flag goes with its value");
    // the summary the app is shown
    const summary = maskedSummary({ transport: "stdio", command: "npx", args });
    assert.ok(!summary.includes(BARE_TOKEN) && !summary.includes("plain-looking-0123"));
    // the entry is read with it named, and what is saved lacks it
    const entry = normalizeEntry("remote", { command: "npx", args });
    assert.ok("transport" in entry && entry.argSecrets.length > 0);
    assert.ok(!JSON.stringify(toInput(entry as never, { secrets: "copy" })).includes("plain-looking-0123"));
    // and a Codex bot's file: a server like this is not written at all
    const [server] = effectiveStdio(
      { servers: { remote: { enabled: true, command: "npx", args, env: {} } }, projects: {} },
      null,
    );
    assert.equal(server!.keyInArgs, true);
    const plan = planStdio([server!], { path: "/usr/bin", exists: () => true });
    assert.deepEqual(plan.stdio, []);
    const toml = renderCodexToml({}, plan.stdio);
    assert.ok(!toml.includes("Authorization") && !toml.includes(BARE_TOKEN));
  }
  // what is only a reference, or not a credential, stays
  assert.deepEqual(scanArgs(["--header", "Authorization: Bearer ${AUTH_TOKEN}"]).secrets, []);
  assert.deepEqual(scanArgs(["https://x.example.invalid/mcp", "--transport", "http-only"]).secrets, []);
  assert.deepEqual(scanArgs(["serve", "Accept: application/json"]).secrets, []);
});

test("a key in an address's path or fragment is found, masked and left out of what is saved", () => {
  const SEGMENT = joined("tok", "enAbCdEf0123456789xyzQRS");
  const inPath = scanUrl(`https://hooks.example.invalid/s/${SEGMENT}/mcp?region=eu`);
  assert.ok(inPath.secrets.length > 0);
  assert.ok(!inPath.masked.includes(SEGMENT) && !inPath.stripped.includes(SEGMENT));
  assert.equal(inPath.masked, "https://hooks.example.invalid/s/••••••••/mcp?region=eu");
  assert.equal(inPath.stripped, "https://hooks.example.invalid/s/mcp?region=eu");
  const fragment = scanUrl("https://x.example.invalid/mcp#access_token=abcdef123456&view=full");
  assert.ok(fragment.secrets.length > 0);
  assert.ok(!fragment.masked.includes("abcdef123456") && !fragment.stripped.includes("abcdef123456"));
  assert.equal(fragment.stripped, "https://x.example.invalid/mcp#view=full");
  // ordinary paths are left alone
  for (const ordinary of [
    "https://api.githubcopilot.com/mcp/",
    "https://mcp.context7.com/mcp",
    "https://x.example.invalid/v1/servers/filesystem",
  ])
    assert.deepEqual(scanUrl(ordinary).secrets, [], ordinary);
  // through the server's own reading: shown masked, saved without
  const entry = normalizeEntry("zap", { url: `https://hooks.example.invalid/s/${SEGMENT}/` });
  assert.ok("transport" in entry && entry.argSecrets.length > 0);
  assert.ok(!maskedSummary(entry as never).includes(SEGMENT));
  assert.ok(!JSON.stringify(toInput(entry as never, { secrets: "copy" })).includes(SEGMENT));
});

test("a remote device (a tunnel, the tailnet) can't list this computer's other apps' servers or import them: a plain 403, nothing read or saved", async (t) => {
  const h = await home(t);
  await h.put(".claude.json", CLAUDE_CODE);
  const saved: string[] = [];
  let tailnet = false;
  const routes = createMcpImportRoutes({
    context: () => ({ home: h.dir, platform: "linux" }),
    existing: async () => ({}),
    save: async (name) => void saved.push(name),
    // the gateway's own rule
    remote: (req) => requestIsRemote(req) || tailnet,
    send: (res, status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    },
    readBody: async (req) => {
      let text = "";
      for await (const chunk of req) text += chunk;
      return JSON.parse(text || "{}");
    },
    requireJson: () => {},
    checkOrigin: () => true,
  });
  const server = http.createServer(async (req, res) => {
    if (!(await routes.handle(req, res, new URL(req.url!, "http://x")))) res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  later(t, () => new Promise((resolve) => (server.closeAllConnections(), server.close(resolve))));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const list = (headers: Record<string, string> = {}) => fetch(`${base}/api/mcp/import/sources`, { headers });
  const run = (headers: Record<string, string> = {}) =>
    fetch(`${base}/api/mcp/import`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ items: [{ key: "claude-code||context7", fingerprint: "x", copySecrets: true }] }),
    });
  assert.equal((await list()).status, 200, "this computer");
  for (const [how, headers, flag] of [
    ["a tunnel", { "cf-connecting-ip": "203.0.113.9" }, false],
    ["the tailnet", {}, true],
  ] as const) {
    tailnet = flag;
    const sources = await list(headers);
    assert.equal(sources.status, 403, how);
    const body = (await sources.json()) as { error: string; sources?: unknown };
    assert.equal(body.error, REMOTE_IMPORT_MESSAGE);
    assert.match(body.error, /Import works on the computer where Kinbot runs/);
    assert.equal(body.sources, undefined, "no server named in the answer");
    const imported = await run(headers);
    assert.equal(imported.status, 403, how);
    assert.equal(((await imported.json()) as { error: string }).error, REMOTE_IMPORT_MESSAGE);
  }
  assert.deepEqual(saved, [], "nothing was saved for a remote device");
});
