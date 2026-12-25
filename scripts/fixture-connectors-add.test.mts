// Adding connectors against the real gateway and the fake T3 (issue #82, part 2): importing from the other AI apps' config files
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
import { claudeDesktopFile, TOOL_DB_PASSWORD, TOOL_SECRET } from "./fixture-tool-homes.mts";
import { parseToml } from "../server/toml-lite.mts";
import { startFakeOAuthMcp } from "../server/fake-oauth-mcp.mts";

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
/** A command server as T3 holds it. */
const stdio = (command: string) => ({ enabled: true, transport: { type: "stdio", command, args: [], env: [] } });
const toolFiles = (home: string) => [
  ...[".claude.json", ".codex/config.toml", ".cursor/mcp.json"].map((file) => path.join(home, file)),
  claudeDesktopFile(home),
];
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
      const fingerprints = Object.fromEntries(
        sources.flatMap((source) => source.servers.map((server: Json) => [server.key, server.fingerprint])),
      );
      // Without the fingerprint of what was shown, nothing is imported.
      const unseen = await fixture.request("/api/mcp/import", "POST", { items: [{ key: "claude-code||sentry" }] });
      assert.deepEqual(unseen.body.results, [
        { key: "claude-code||sentry", ok: false, error: "That server changed since you looked. Review it again." },
      ]);
      const done = await fixture.request("/api/mcp/import", "POST", {
        items: [
          { key: "claude-code||brave-search" },
          { key: "claude-code||sentry" },
          { key: "codex|postgres", copySecrets: true },
          { key: "claude-desktop||memory" },
          { key: "cursor||fetch" },
        ].map((item) => ({ ...item, fingerprint: fingerprints[item.key] })),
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
      // (#225) The scenario's `playwright` runs `npx`, which the gateway finds only where this machine has one (the sandbox shows
      // the host's /usr): off for Alpha, so its file is the same everywhere.
      assert.equal(
        (await fixture.request("/api/mcp/projects/project-alpha/servers/playwright", "PUT", { enabled: false })).status,
        200,
      );
      assert.equal(
        (
          await put("mytool", {
            enabled: true,
            command: tool,
            args: ["--version"],
            env: { REGION: "eu", MY_API_KEY: { secret: "s3cret-value-1234" }, GH_TOKEN: "plain-looking-token-5678" },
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
      const servers = JSON.parse(JSON.stringify(parseToml(alpha).mcp_servers)) as Record<string, Record<string, any>>;
      assert.deepEqual(
        Object.keys(servers).toSorted(),
        ["ai-memory", "bot", "mytool"],
        "the gateway's own, and the command server; the lost one isn't written",
      );
      // #111: the owner's ai-memory server, switched off in every bot.
      assert.equal(servers["ai-memory"].enabled, false);
      assert.equal(servers.mytool.command, tool, "an absolute path, not the PATH Codex starts with");
      assert.deepEqual(servers.mytool.args, ["--version"]);
      assert.deepEqual(servers.mytool.env, { REGION: "eu" });
      assert.deepEqual(
        servers.mytool.env_vars.toSorted(),
        ["GH_TOKEN", "MY_API_KEY"],
        "a stored secret, and a value called a token even when T3 doesn't hold it as a secret, are names to forward, never values",
      );
      assert.ok(!alpha.includes("s3cret-value-1234"));
      assert.ok(!alpha.includes("plain-looking-token-5678"), "a credential-named value never reaches a bot's file");
      const gamma = await until(
        () => codexOf(fixture.root, "gamma"),
        (value) => /mcp_servers\.mytool/.test(value),
      );
      assert.match(gamma, /mcp_servers\.mytool/);
      // Beta has its own switch off: the same list, not the same file. Looked at once the last bot has it, or it may only be late.
      await sleep(500);
      assert.doesNotMatch(codexOf(fixture.root, "beta"), /mcp_servers\.mytool/);
      const compat = (await fixture.request("/api/connectors/bots")).body;
      const names = compat.codex.unresolved.map((entry: Json) => entry.name);
      assert.ok(
        names.includes("lost") && !names.includes("mytool"),
        "the one that can't start is named, the one that can isn't",
      );
      assert.deepEqual(
        compat.codex.unresolved.find((entry: Json) => entry.name === "lost"),
        { name: "lost", command: "no-such-command-xyz", reason: "command" },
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

test("Executor goes only to the bots chosen, and the choice is kept", { timeout: 120000 }, async () => {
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
        (value) => value.includes("/mcp/executor"),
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
      (value) => value.every((file) => !/\/mcp\/executor/.test(file)),
    );
    for (const file of betaFree)
      assert.doesNotMatch(
        file,
        /\/mcp\/executor|acme-home|mcp\.executor\.sh/,
        "Beta's tool config no longer holds Executor, or its token",
      );
    assert.ok(betaFree[0].includes('"bot"'), "Beta keeps its own tools");
    for (const slug of ["alpha", "gamma"])
      for (const file of files(slug)) assert.match(file, /\/mcp\/executor/, `${slug} still has it`);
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
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), {
      executor: { except: ["beta"] },
      mcp: { startOff: [] },
    });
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
        (value) => value.includes("/mcp/executor"),
      ),
      /\/mcp\/executor/,
    );
  } finally {
    await fixture.close();
  }
});

test(
  "a bot made from a project is held to the same list: left out, Executor leaves its files and T3's setting, put back it returns",
  {
    timeout: 120000,
  },
  async () => {
    const fixture = await createFixture({ scenario: "connectors" });
    try {
      assert.equal(
        (await fixture.request("/api/executor/settings", "PUT", { backend: "cloud", token: EXECUTOR_TOKEN })).status,
        200,
      );
      const adopted = await fixture.request("/api/bots/adopt", "POST", {
        projectId: "project-app",
        threadId: "thread-app-1",
        name: "App Keeper",
        shape: "sphere",
        color: "teal",
      });
      assert.equal(adopted.status, 200, JSON.stringify(adopted.body));
      const repo = adopted.body.workspaceRoot as string;
      const files = () => [
        text(path.join(repo, ".mcp.json")),
        text(path.join(repo, ".pi", "mcp.json")),
        text(path.join(repo, ".codex", "config.toml")),
      ];
      const t3 = (state: Json) =>
        JSON.stringify(state.settings.projectSettingsOverrides?.["project-app"]?.mcpServers ?? {});
      // (#306) Made now, it starts without Executor; the owner turns it on.
      assert.ok((await fixture.request("/api/connectors/bots")).body.executor.except.includes("app-keeper"));
      for (const file of files())
        assert.doesNotMatch(file, /\/mcp\/executor/, "the adopted bot starts without Executor");
      assert.equal((await fixture.request("/api/connectors/executor-bots", "PUT", { except: [] })).status, 200);
      await until(files, (value) => value.every((file) => /\/mcp\/executor/.test(file)));
      for (const file of files()) assert.match(file, /\/mcp\/executor/, "the adopted bot has Executor once allowed");
      await until(
        () => inspect(fixture),
        (state) => /executor/.test(t3(state)),
      );

      assert.equal(
        (await fixture.request("/api/connectors/executor-bots", "PUT", { except: ["app-keeper"] })).status,
        200,
      );
      const left = await until(files, (value) =>
        value.every((file) => !/\/mcp\/executor|acme-home|mcp\.executor\.sh/.test(file)),
      );
      for (const file of left)
        assert.doesNotMatch(file, /\/mcp\/executor|acme-home|mcp\.executor\.sh/, "no Executor, no token");
      assert.match(left[0], /"bot"/, "its own tools stay");
      assert.doesNotMatch(
        t3(
          await until(
            () => inspect(fixture),
            (state) => !/executor/.test(t3(state)),
          ),
        ),
        /executor/,
        "nor does T3's setting for its project",
      );
      // The bridge config the adopted bot keeps for Antigravity holds no Executor either.
      assert.doesNotMatch(text(path.join(repo, ".bot", "mcp.json")), /mcp\/executor|acme-home|executor/);

      // After a restart the list still holds, and putting the bot back restores it.
      await fixture.restart();
      assert.deepEqual((await fixture.request("/api/connectors/bots")).body.executor, { except: ["app-keeper"] });
      for (const file of files()) assert.doesNotMatch(file, /\/mcp\/executor/);
      assert.equal((await fixture.request("/api/connectors/executor-bots", "PUT", { except: [] })).status, 200);
      const back = await until(files, (value) => value.every((file) => /\/mcp\/executor/.test(file)));
      for (const file of back) assert.match(file, /\/mcp\/executor/);
    } finally {
      await fixture.close();
    }
  },
);

test(
  "a refused connectors.json (mode 644) gives Executor to no bot, and the page is told, instead of giving it to all",
  {
    timeout: 120000,
  },
  async () => {
    if (process.platform === "win32") return;
    const fixture = await createFixture({ scenario: "connectors" });
    try {
      assert.equal(
        (await fixture.request("/api/executor/settings", "PUT", { backend: "cloud", token: EXECUTOR_TOKEN })).status,
        200,
      );
      const mcpOf = (slug: string) => text(path.join(fixture.root, "bots", slug, ".mcp.json"));
      assert.equal((await fixture.request("/api/connectors/executor-bots", "PUT", { except: ["beta"] })).status, 200);
      await until(
        () => mcpOf("beta"),
        (value) => !value.includes("/mcp/executor"),
      );
      const keys = path.join(fixture.root, "home", ".config", "kinbot", "keys");
      const file = readdirSync(keys)
        .map((install) => path.join(keys, install, "connectors.json"))
        .find((candidate) => statSync(candidate, { throwIfNoEntry: false }))!;
      await chmod(file, 0o644);
      // A new process has no earlier list to keep: nobody gets Executor until the file is fixed, and the page says so.
      await fixture.restart();
      const answer = await fixture.request("/api/connectors/bots");
      assert.equal(answer.body.denied, true);
      for (const slug of ["alpha", "beta", "gamma"])
        assert.doesNotMatch(
          await until(
            () => mcpOf(slug),
            (value) => !value.includes("/mcp/executor"),
          ),
          /\/mcp\/executor/,
          `${slug} is not handed Executor on a guess`,
        );
      assert.match(fixture.logs, /per-bot choice file is not a private file/);
      // Saving a choice repairs it.
      assert.equal((await fixture.request("/api/connectors/executor-bots", "PUT", { except: ["beta"] })).status, 200);
      assert.equal((await fixture.request("/api/connectors/bots")).body.denied, false);
      assert.match(
        await until(
          () => mcpOf("alpha"),
          (value) => value.includes("/mcp/executor"),
        ),
        /\/mcp\/executor/,
      );
    } finally {
      await fixture.close();
    }
  },
);

test(
  "T3's MCP list changed outside the gateway reaches Codex bots; when T3 doesn't answer the last servers stay, never an empty list",
  {
    timeout: 120000,
  },
  async () => {
    const fixture = await createFixture({ scenario: "connectors" });
    try {
      const tool = path.join(fixture.root, "bin", "mytool");
      await mkdir(path.dirname(tool), { recursive: true });
      await writeFile(tool, "#!/bin/sh\nexit 0\n");
      await chmod(tool, 0o755);
      const t3 = (body: unknown) =>
        fetch(`http://127.0.0.1:${fixture.t3Port}/fixture/mcp-settings`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
      assert.equal(
        (await fixture.request("/api/mcp/servers/mytool", "PUT", { enabled: true, command: tool, args: [], env: {} }))
          .status,
        200,
      );
      await until(
        () => codexOf(fixture.root, "alpha"),
        (value) => /mcp_servers\.mytool/.test(value),
      );
      // A server added in T3's own screen: no gateway route was called.
      await t3({ patch: { mcpServers: { outside: stdio(tool) } } });
      const withOutside = await until(
        () => codexOf(fixture.root, "alpha"),
        (value) => /mcp_servers\.outside/.test(value),
        40,
      );
      assert.match(withOutside, /mcp_servers\.outside/, "the next look at T3's list picked it up");
      assert.match(
        await until(
          () => codexOf(fixture.root, "gamma"),
          (value) => /mcp_servers\.outside/.test(value),
        ),
        /mcp_servers\.outside/,
        "every bot follows",
      );

      // T3 stops answering: a rewrite of the bots' files keeps what was written, it doesn't write no servers.
      await t3({ down: true });
      await fixture.request("/api/connectors/executor-bots", "PUT", { except: [] }); // rewrites every bot's tool config
      await sleep(1500);
      const kept = codexOf(fixture.root, "alpha");
      assert.match(kept, /mcp_servers\.mytool/);
      assert.match(kept, /mcp_servers\.outside/);
      // Even a gateway that starts while T3 is silent keeps what its bots' files hold.
      await fixture.restart();
      await sleep(1500);
      assert.match(codexOf(fixture.root, "alpha"), /mcp_servers\.mytool/);
      // T3 back, and a server taken away there goes from the files.
      await t3({ down: false, patch: { mcpServers: { outside: null } } });
      const gone = await until(
        () => codexOf(fixture.root, "alpha"),
        (value) => !/mcp_servers\.outside/.test(value),
        40,
      );
      assert.doesNotMatch(gone, /mcp_servers\.outside/);
      assert.match(gone, /mcp_servers\.mytool/);
    } finally {
      await fixture.close();
    }
  },
);

test(
  "Connect, through the real gateway and a fake T3: the address is asked about, the server is added, T3's gateway signs it in, and what T3 lacks is told",
  {
    timeout: 120000,
  },
  async () => {
    const oauth = await startFakeOAuthMcp({ registration: "dynamic" });
    const manual = await startFakeOAuthMcp({ registration: "manual" });
    const open = await startFakeOAuthMcp({ mode: "open" });
    const fixture = await createFixture({ scenario: "connectors" });
    try {
      const t3 = (body: unknown) =>
        fetch(`http://127.0.0.1:${fixture.t3Port}/fixture/mcp-settings`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
      // Detection, by the gateway, with nothing sent but the unauthenticated request.
      const probe = (url: string) => fixture.request("/api/mcp/probe", "POST", { url });
      assert.deepEqual((await probe(oauth.url)).body, {
        status: "oauth",
        registration: "dynamic",
        authorizationServer: oauth.origin,
        scopes: ["read", "write"],
      });
      assert.equal((await probe(manual.url)).body.registration, "manual");
      assert.deepEqual((await probe(open.url)).body, { status: "open" });
      assert.equal((await probe("http://127.0.0.1:9/mcp")).body.status, "unreachable");
      for (const request of oauth.requests) assert.equal(request.headers.authorization, undefined);
      assert.equal((await probe(oauth.url)).status, 200);

      // T3 here has no gateway: the list says so, and the sign-in route has nothing to call.
      assert.equal((await fixture.request("/api/mcp")).body.gateway, undefined);
      assert.equal(
        (await fixture.request("/api/mcp/servers/eleven", "PUT", { enabled: true, url: oauth.url, headers: {} }))
          .status,
        200,
      );
      assert.notEqual((await fixture.request("/api/mcp/gateway/start", "POST", { name: "eleven" })).status, 200);

      // T3 with its Labs gateway: the server is there, signed out, and the sign-in finishes.
      await t3({ gateway: true });
      const listed = (await fixture.request("/api/mcp")).body;
      assert.equal(listed.gateway.supported, true);
      assert.deepEqual(
        listed.gateway.servers.find((entry: Json) => entry.name === "eleven"),
        { name: "eleven", signIn: "signed-out" },
      );
      const started = await fixture.request("/api/mcp/gateway/start", "POST", { name: "eleven" });
      assert.equal(started.status, 200);
      assert.match(started.body.authorizationUrl, /^https:\/\/auth\.example\.invalid\/authorize\?server=eleven$/);
      const refused = await fixture.request("/api/mcp/gateway/complete", "POST", {
        name: "eleven",
        callbackUrl: "http://localhost:1/callback?error=access_denied",
      });
      assert.notEqual(refused.status, 200, "a sign-in that wasn't approved is not signed in");
      const still = (await fixture.request("/api/mcp/gateway")).body.servers.find(
        (entry: Json) => entry.name === "eleven",
      );
      assert.equal(still.signIn, "signed-out");
      const done = await fixture.request("/api/mcp/gateway/complete", "POST", {
        name: "eleven",
        callbackUrl: "http://localhost:1/callback?code=abc&state=xyz",
      });
      assert.equal(done.status, 200, JSON.stringify(done.body));
      const after = (await fixture.request("/api/mcp/gateway")).body.servers.find(
        (entry: Json) => entry.name === "eleven",
      );
      assert.equal(after.signIn, "signed-in");
      // A client registered by hand is stored with the server, its secret in T3's secret store.
      assert.equal(
        (
          await fixture.request("/api/mcp/servers/manual", "PUT", {
            enabled: true,
            url: manual.url,
            headers: {},
            oauth: { clientId: "my-client", clientSecret: { secret: "my-client-secret" } },
          })
        ).status,
        200,
      );
      const state = await inspect(fixture);
      assert.equal(state.settings.mcpServers.manual.transport.oauth.clientId, "my-client");
      assert.equal(state.settings.mcpServers.manual.transport.oauth.clientSecret.valueRedacted, true);
      assert.ok(Object.values(state.secrets).includes("my-client-secret"));
    } finally {
      await fixture.close();
      await Promise.all([oauth.close(), manual.close(), open.close()]);
    }
  },
);
