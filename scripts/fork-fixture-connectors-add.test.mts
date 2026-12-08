// fork: adding connectors against the real gateway and the fake T3 (issue #82, part 2): importing from the other AI apps' config files
// (a temp home, read-only, no secret in any answer), command servers reaching Codex bots' config, and Executor per bot. The fake
// Executor answers over https with its own certificate; nothing here reaches a real MCP server or executor.sh.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { createFixture } from "./fixture.mts";
import { EXECUTOR_FIXTURE_TOKEN as EXECUTOR_TOKEN } from "./fixture-executor.mts";
import { TOOL_DB_PASSWORD, TOOL_SECRET } from "./fork-fixture-tool-homes.mts";
import { parseToml } from "../server/fork-toml-lite.mts";

type Json = any;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const text = (file: string) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
};
async function until<T>(read: () => T | Promise<T>, done: (value: T) => boolean, attempts = 60) {
  let value = await read();
  for (let attempt = 0; attempt < attempts && !done(value); attempt++) {
    await sleep(250);
    value = await read();
  }
  return value;
}
const inspect = async (fixture: { t3Port?: number }): Promise<Json> =>
  (await fetch(`http://127.0.0.1:${fixture.t3Port}/fixture/interactions`)).json();
const codexOf = (root: string, slug: string) => text(path.join(root, "bots", slug, ".codex", "config.toml"));
const toolFiles = (home: string) =>
  [".claude.json", ".codex/config.toml", ".config/Claude/claude_desktop_config.json", ".cursor/mcp.json"].map((file) =>
    path.join(home, file),
  );
const digest = (file: string) =>
  `${createHash("sha256").update(readFileSync(file)).digest("hex")}:${statSync(file).mode}`;

test(
  "Import finds the servers in the other AI apps, shows no secret, saves what was chosen and never touches their files",
  { timeout: 120000 },
  async () => {
    const fixture = await createFixture({ scenario: "connectors" });
    try {
      const home = path.join(fixture.root, "home");
      const before = toolFiles(home).map(digest);
      const found = await fixture.request("/api/mcp/import/sources");
      assert.equal(found.status, 200);
      const shown = JSON.stringify(found.body);
      for (const secret of [TOOL_SECRET, TOOL_DB_PASSWORD])
        assert.ok(!shown.includes(secret), "no secret in what the app is shown");
      const sources: Json[] = found.body.sources;
      assert.deepEqual(
        sources.map((s) => [s.id, s.found, s.servers.map((x: Json) => x.name)]),
        [
          ["claude-code", true, ["filesystem", "brave-search", "sentry", "context7"]],
          ["codex", true, ["postgres", "playwright"]],
          ["claude-desktop", true, ["memory"]],
          ["cursor", true, ["fetch"]],
        ],
      );
      const mark = (source: number, name: string) =>
        sources[source].servers.find((x: Json) => x.name === name).existing;
      assert.equal(mark(0, "context7"), "same", "already added in T3");
      assert.equal(mark(1, "playwright"), "same");
      assert.equal(mark(0, "sentry"), null);
      const brave = sources[0].servers.find((x: Json) => x.name === "brave-search");
      assert.deepEqual(brave.variables, [
        { name: "BRAVE_API_KEY", secret: true, reference: false, missing: false, value: null },
      ]);

      // Import: brave without its key, postgres with it, the others as they are.
      const done = await fixture.request("/api/mcp/import", "POST", {
        items: [
          { key: "claude-code||brave-search" },
          { key: "claude-code||sentry" },
          { key: "codex|postgres", copySecrets: true },
          { key: "claude-desktop||memory" },
          { key: "cursor||fetch" },
        ],
      });
      assert.equal(done.status, 200, JSON.stringify(done.body));
      assert.ok(
        !JSON.stringify(done.body).includes(TOOL_DB_PASSWORD),
        "not even in the answer to the import that copied it",
      );
      assert.deepEqual(
        done.body.results.map((r: Json) => [r.name, r.ok, r.leftOut]),
        [
          ["brave-search", true, ["BRAVE_API_KEY"]],
          ["sentry", true, []],
          ["postgres", true, []],
          ["memory", true, []],
          ["fetch", true, []],
        ],
      );

      const state = await inspect(fixture);
      const saved = state.settings.mcpServers;
      assert.deepEqual(Object.keys(saved).toSorted(), [
        "brave-search",
        "context7",
        "fetch",
        "github",
        "memory",
        "playwright",
        "postgres",
        "sentry",
      ]);
      assert.deepEqual(saved["brave-search"].transport.env, [], "its key was not copied");
      assert.equal(
        state.secrets["postgres/DATABASE_URI"],
        `postgresql://readonly:${TOOL_DB_PASSWORD}@localhost:5432/analytics`,
        "the one the person agreed to went to T3's secret store",
      );
      assert.deepEqual(
        saved.postgres.transport.env.map((v: Json) => [v.name, v.valueRedacted]),
        [["DATABASE_URI", true]],
        "and is redacted in T3's settings",
      );
      assert.ok(
        !Object.values(state.secrets).some((value) => value === TOOL_SECRET),
        "the key that wasn't ticked is nowhere",
      );
      // The app now lists them, and marks them as already added.
      const listed = (await fixture.request("/api/mcp")).body.servers;
      assert.ok(listed.memory && listed.sentry && listed["brave-search"]);
      const again = (await fixture.request("/api/mcp/import/sources")).body.sources;
      assert.equal(again[0].servers.find((x: Json) => x.name === "sentry").existing, "same");
      // The other apps' files are the same bytes and mode.
      assert.deepEqual(toolFiles(home).map(digest), before);
      assert.deepEqual(readdirSync(path.join(home, ".codex")).toSorted(), ["config.toml"]);
    } finally {
      await fixture.close();
    }
  },
);

test(
  "a command server reaches the bots that have it on, as Codex reads it, and one whose command isn't found is named",
  { timeout: 120000 },
  async () => {
    const fixture = await createFixture({ scenario: "connectors" });
    try {
      // A command the gateway can find from inside the fixture's sandbox (it may only look inside the fixture's folder): a script there.
      const tool = path.join(fixture.root, "bin", "mytool");
      await mkdir(path.dirname(tool), { recursive: true });
      await writeFile(tool, "#!/bin/sh\nexit 0\n");
      await chmod(tool, 0o755);
      const put = (name: string, body: unknown) => fixture.request(`/api/mcp/servers/${name}`, "PUT", body);
      assert.equal(
        (
          await put("mytool", {
            enabled: true,
            command: tool,
            args: ["--version"],
            env: { REGION: "eu", MY_API_KEY: { secret: "s3cret-value-1234" } },
          })
        ).status,
        200,
      );
      assert.equal(
        (await put("lost", { enabled: true, command: "no-such-command-xyz", args: [], env: {} })).status,
        200,
      );
      // Beta turns it off for itself: T3's per-project switch.
      assert.equal(
        (await fixture.request("/api/mcp/projects/project-beta/servers/mytool", "PUT", { enabled: false })).status,
        200,
      );

      const alpha = await until(
        () => codexOf(fixture.root, "alpha"),
        (value) => /mcp_servers\.mytool/.test(value),
      );
      const servers = parseToml(alpha).mcp_servers as Record<string, Record<string, any>>;
      assert.deepEqual(
        Object.keys(servers).toSorted(),
        ["bot", "mytool"],
        "the gateway's own, and the command server; the lost one isn't written",
      );
      assert.equal(servers.mytool.command, tool, "an absolute path, not the PATH Codex starts with");
      assert.deepEqual(servers.mytool.args, ["--version"]);
      assert.deepEqual(servers.mytool.env, { REGION: "eu" });
      assert.deepEqual(servers.mytool.env_vars, ["MY_API_KEY"], "a stored secret is a name to forward, never a value");
      assert.ok(!alpha.includes("s3cret-value-1234"));
      // Beta has its own switch off: the same list, not the same file.
      await sleep(500);
      assert.doesNotMatch(codexOf(fixture.root, "beta"), /mcp_servers\.mytool/);
      assert.match(codexOf(fixture.root, "gamma"), /mcp_servers\.mytool/);
      const compat = (await fixture.request("/api/connectors/bots")).body;
      const names = compat.codex.unresolved.map((entry: Json) => entry.name);
      assert.ok(
        names.includes("lost") && !names.includes("mytool"),
        "the one that can't start is named, the one that can isn't",
      );
      assert.deepEqual(
        compat.codex.unresolved.find((entry: Json) => entry.name === "lost"),
        { name: "lost", command: "no-such-command-xyz" },
      );
      // Turn it back on for Beta: its file follows.
      assert.equal((await fixture.request("/api/mcp/projects/project-beta/servers/mytool", "DELETE")).status, 200);
      assert.match(
        await until(
          () => codexOf(fixture.root, "beta"),
          (value) => /mcp_servers\.mytool/.test(value),
        ),
        /mcp_servers\.mytool/,
      );
    } finally {
      await fixture.close();
    }
  },
);

test("Executor goes only to the bots chosen, and a bot made later gets it", { timeout: 120000 }, async () => {
  const fixture = await createFixture({ scenario: "connectors" });
  try {
    assert.equal(
      (await fixture.request("/api/executor/settings", "PUT", { backend: "cloud", token: EXECUTOR_TOKEN })).status,
      200,
    );
    const mcpOf = (slug: string) => text(path.join(fixture.root, "bots", slug, ".mcp.json"));
    for (const slug of ["alpha", "beta", "gamma"])
      await until(
        () => mcpOf(slug),
        (value) => value.includes("acme-home"),
      );
    assert.deepEqual((await fixture.request("/api/connectors/bots")).body.executor, { except: [] });

    const changed = await fixture.request("/api/connectors/executor-bots", "PUT", { except: ["beta"] });
    assert.equal(changed.status, 200);
    assert.deepEqual(changed.body, { executor: { except: ["beta"] } });
    const files = (slug: string) => [
      mcpOf(slug),
      text(path.join(fixture.root, "bots", slug, ".codex", "config.toml")),
      text(path.join(fixture.root, "bots", slug, ".pi", "mcp.json")),
    ];
    const betaFree = await until(
      () => files("beta"),
      (value) => value.every((file) => !/acme-home/.test(file)),
    );
    for (const file of betaFree)
      assert.doesNotMatch(
        file,
        /acme-home|mcp\.executor\.sh/,
        "Beta's tool config no longer holds Executor, or its token",
      );
    assert.ok(betaFree[0].includes('"bot"'), "Beta keeps its own tools");
    for (const slug of ["alpha", "gamma"])
      for (const file of files(slug)) assert.match(file, /acme-home/, `${slug} still has it`);
    const t3 = (slug: string, state: Json) =>
      JSON.stringify(state.settings.projectSettingsOverrides?.[`project-${slug}`]?.mcpServers ?? {});
    const afterChange = await until(
      () => inspect(fixture),
      (state) => !/executor/.test(t3("beta", state)),
    );
    assert.doesNotMatch(t3("beta", afterChange), /executor/, "nor does T3's setting for Beta's project");
    assert.match(t3("alpha", afterChange), /executor/);
    // The choice is the gateway's own file, in the keys' folder, mode 600.
    const keys = path.join(fixture.root, "home", ".config", "kinbot", "keys");
    const file = readdirSync(keys)
      .map((install) => path.join(keys, install, "connectors.json"))
      .find((candidate) => statSync(candidate, { throwIfNoEntry: false }));
    assert.ok(file, "kept in the keys' folder");
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { executor: { except: ["beta"] } });
    if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o077, 0);
    await fixture.restart();
    assert.deepEqual(
      (await fixture.request("/api/connectors/bots")).body.executor,
      { except: ["beta"] },
      "kept across a restart",
    );
    // Back to everyone.
    assert.equal((await fixture.request("/api/connectors/executor-bots", "PUT", { except: [] })).status, 200);
    assert.match(
      await until(
        () => mcpOf("beta"),
        (value) => value.includes("acme-home"),
      ),
      /acme-home/,
    );
  } finally {
    await fixture.close();
  }
});
