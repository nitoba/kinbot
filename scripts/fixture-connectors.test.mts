// Settings › Connectors against the real gateway and a fake Executor Cloud (issue #82, part 1): Test & save with a token,
// that the token is kept in the keys' folder and nowhere the app can read it back, that the bots' tool config follows, that
// a restart keeps the setup, that Disconnect takes Executor out of every place a bot or T3 held it, and who may call the
// routes. The fake Executor answers over https with its own certificate, and Cloud's address points at it: nothing here
// reaches the real executor.sh.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { createFixture } from "./fixture.mts";
import { EXECUTOR_FIXTURE_LONG_TOKEN, EXECUTOR_FIXTURE_TOKEN as TOKEN } from "./fixture-executor.mts";

type Json = any;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const executorFile = (root: string) => {
  const keys = path.join(root, "home", ".config", "kinbot", "keys");
  for (const install of readdirSync(keys)) {
    const file = path.join(keys, install, "executor.json");
    if (statSync(file, { throwIfNoEntry: false })) return file;
  }
  return null;
};
const readText = (file: string) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
};
const botConfig = (root: string, slug: string): Record<string, any> => {
  try {
    return JSON.parse(readText(path.join(root, "bots", slug, ".mcp.json"))).mcpServers ?? {};
  } catch {
    return {};
  }
};
/** Every place a bot's own folder holds Executor's address or token. */
const folderFiles = (root: string, slug: string) => ({
  ".mcp.json": readText(path.join(root, "bots", slug, ".mcp.json")),
  ".codex/config.toml": readText(path.join(root, "bots", slug, ".codex", "config.toml")),
  ".pi/mcp.json": readText(path.join(root, "bots", slug, ".pi", "mcp.json")),
});
/** What T3's settings hold for the bot's project: the servers T3 starts for it, with their headers. */
async function t3Servers(fixture: { t3Port?: number }, slug: string): Promise<string> {
  const inspect: Json = await (await fetch(`http://127.0.0.1:${fixture.t3Port}/fixture/interactions`)).json();
  return JSON.stringify(inspect.settings?.projectSettingsOverrides?.[`project-${slug}`]?.mcpServers ?? {});
}
async function until<T>(read: () => T | Promise<T>, done: (value: T) => boolean) {
  let value = await read();
  for (let attempt = 0; attempt < 40 && !done(value); attempt++) {
    await sleep(250);
    value = await read();
  }
  return value;
}
const SLUGS = ["alpha", "beta", "gamma"];
/** Executor as a server of the bot (the comment in Codex's file that names it is not that). */
const HOLDS_EXECUTOR = /mcp_servers\.executor|"executor"|mcp\/executor|acme-home|mcp\.executor\.sh|fixture-only/;
/** Executor's own address, organization and token: none of it is ever in a bot's folder or in T3's settings (#101). */
const EXECUTORS_OWN = /acme-home|mcp\.executor\.sh|fixture-only/;

test(
  "Test & save keeps the token private, tells the bots, survives a restart and Disconnect removes it everywhere",
  { timeout: 120000 },
  async () => {
    const fixture = await createFixture({ scenario: "connectors" });
    try {
      const nothing = (await fixture.request("/api/executor/settings")).body;
      assert.deepEqual(
        [nothing.source, nothing.configured, nothing.hasToken, nothing.tokenHint],
        ["none", false, false, null],
      );
      assert.equal((await fixture.request("/api/executor")).body.configured, false);

      // The token says its organization, so nobody has to type it.
      const detected = await fixture.request("/api/executor/settings/detect", "POST", {
        backend: "cloud",
        token: TOKEN,
      });
      assert.deepEqual(detected.body, { organization: "acme-home" });

      // A token Executor refuses: plain words, nothing saved, nothing written.
      const refused = await fixture.request("/api/executor/settings", "PUT", {
        backend: "cloud",
        token: "exe_live_not_this_one_0000",
      });
      assert.equal(refused.status, 422);
      assert.equal(refused.body.code, "invalid-token");
      assert.equal(refused.body.title, "That token didn't work");
      assert.equal(executorFile(fixture.root), null);

      const saved = await fixture.request("/api/executor/settings", "PUT", { backend: "cloud", token: TOKEN });
      assert.equal(saved.status, 200, JSON.stringify(saved.body));
      assert.deepEqual(
        [saved.body.source, saved.body.backend, saved.body.organization, saved.body.apps, saved.body.hasToken],
        ["app", "cloud", "acme-home", 5, true],
      );
      // The app reads the end of the token, never the token: this one is short, so it shows none of it.
      assert.equal(saved.body.tokenHint, "••••");
      for (const body of [
        saved.body,
        (await fixture.request("/api/executor/settings")).body,
        (await fixture.request("/api/executor")).body,
        (await fixture.request("/api/config")).body,
      ]) {
        assert.doesNotMatch(JSON.stringify(body), new RegExp(TOKEN));
      }

      // Kept in the keys' folder, private.
      const file = executorFile(fixture.root);
      assert.ok(file, "the token is in the keys' folder");
      assert.equal(JSON.parse(readFileSync(file, "utf8")).token, TOKEN);
      if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o077, 0, "mode 600");

      // The apps Executor lists, through the same configuration.
      const apps = (await fixture.request("/api/executor")).body;
      assert.equal(apps.backend, "cloud");
      assert.deepEqual(
        apps.connections.map(({ name, status }: Json) => [name, status]),
        [
          ["Gmail", "connected"],
          ["Google Calendar", "connected"],
          ["GitHub", "connected"],
          ["Notion", "needs-connection"],
          ["Slack", "needs-connection"],
        ],
      );
      assert.equal(
        apps.connections.find(({ name }: Json) => name === "Notion").requirements[0].accounts[0].signIn,
        "reconnect",
      );

      // Every bot's tool config, and T3's settings for its project, now hold Executor: they follow the save by themselves.
      const executor = await until(
        () => botConfig(fixture.root, "alpha").executor,
        (value) => Boolean(value),
      );
      // The bot's tools point at the gateway, with the bot's own token; Executor's address, organization and token stay in the gateway (#101).
      assert.equal(executor?.url, `${fixture.url}/mcp/executor`);
      assert.deepEqual(Object.keys(executor.headers), ["Authorization"]);
      assert.notEqual(executor.headers.Authorization, `Bearer ${TOKEN}`);
      for (const slug of SLUGS) {
        const files = await until(
          () => folderFiles(fixture.root, slug),
          (value) => Object.values(value).every((text) => text.includes("/mcp/executor")),
        );
        for (const [name, text] of Object.entries(files)) {
          assert.match(text, /\/mcp\/executor/, `${slug}: ${name} holds Executor's door`);
          assert.doesNotMatch(text, EXECUTORS_OWN, `${slug}: ${name} holds nothing of Executor's own`);
        }
        const t3 = await until(
          () => t3Servers(fixture, slug),
          (value) => /\/mcp\/executor/.test(value),
        );
        assert.match(t3, /\/mcp\/executor/, `${slug}: T3's settings hold Executor's door`);
        assert.doesNotMatch(t3, EXECUTORS_OWN, `${slug}: T3's settings hold nothing of Executor's own`);
        // What the fake T3 holds for the project: the gateway's address, and the bot's own token, marked
        // sensitive so a real T3 moves it to its secret store. Not measured against a real T3 (docs/design/ISOLATION.md).
        const entry = JSON.parse(t3).executor;
        assert.equal(entry.enabled, true);
        assert.equal(entry.transport.url, `${fixture.url}/mcp/executor`);
        assert.deepEqual(
          entry.transport.headers.map((header: Json) => [header.name, header.sensitive]),
          [["Authorization", true]],
        );
        assert.ok(!entry.transport.headers[0].value, "and read back redacted, as T3 answers a stored secret");
      }

      // A restart keeps it.
      await fixture.restart();
      const again = (await fixture.request("/api/executor/settings")).body;
      assert.deepEqual([again.source, again.organization, again.tokenHint], ["app", "acme-home", "••••"]);
      assert.equal((await fixture.request("/api/executor")).body.connections.length, 5);

      // Disconnect: the file is gone, the app says nothing is set up, and Executor, with its token, is gone from every
      // bot's folder (the Claude, Codex and Pi files) and from T3's settings for every bot's project.
      const gone = await fixture.request("/api/executor/settings", "DELETE");
      assert.equal(gone.status, 200);
      assert.deepEqual([gone.body.source, gone.body.configured], ["none", false]);
      assert.equal(executorFile(fixture.root), null);
      assert.equal((await fixture.request("/api/executor")).body.configured, false);
      for (const slug of SLUGS) {
        const files = await until(
          () => folderFiles(fixture.root, slug),
          (value) => !Object.values(value).some((text) => HOLDS_EXECUTOR.test(text)),
        );
        for (const [name, text] of Object.entries(files)) {
          assert.doesNotMatch(text, HOLDS_EXECUTOR, `${slug}: ${name} still holds Executor`);
        }
        assert.ok(files[".pi/mcp.json"].includes('"bot"'), `${slug}: Pi keeps its own bot server`);
        const t3 = await until(
          () => t3Servers(fixture, slug),
          (value) => !/executor/.test(value),
        );
        assert.doesNotMatch(t3, /executor/, `${slug}: T3's settings still hold Executor`);
      }
    } finally {
      await fixture.close();
    }
  },
);

test(
  "a long token shows exactly its last four characters, and no log line, response or file but the private one holds it",
  { timeout: 120000 },
  async () => {
    const fixture = await createFixture({ scenario: "connectors" });
    try {
      const token = EXECUTOR_FIXTURE_LONG_TOKEN;
      const saved = await fixture.request("/api/executor/settings", "PUT", { backend: "cloud", token });
      assert.equal(saved.status, 200, JSON.stringify(saved.body));
      assert.equal(saved.body.tokenHint, `••••${token.slice(-4)}`);
      assert.equal(saved.body.tokenHint, "••••wxyz");
      const seen = JSON.stringify([
        saved.body,
        (await fixture.request("/api/executor/settings")).body,
        (await fixture.request("/api/executor")).body,
        (await fixture.request("/api/config")).body,
        (await fixture.request("/api/bots")).body,
        (await fixture.request("/api/settings")).body,
      ]);
      assert.ok(!seen.includes(token), "no response carries the token");
      assert.ok(!seen.includes(token.slice(0, -4)), "nor all but its last four characters");
      // A refused one too: the error says nothing of what was pasted.
      const wrong = await fixture.request("/api/executor/settings", "PUT", { backend: "cloud", token: `${token}-no` });
      assert.equal(wrong.status, 422);
      assert.ok(!JSON.stringify(wrong.body).includes(token));
      await fixture.restart();
      assert.equal((await fixture.request("/api/executor/settings")).body.tokenHint, "••••wxyz");
      await sleep(500);
      assert.ok(!fixture.logs.includes(token), "the gateway's own output never holds the token");
      assert.ok(!fixture.logs.includes(token.slice(0, -4)));
      // Disk: the one private file, and no other in the install's data holds it, bots' tool config aside (they hold it by design).
      assert.equal(JSON.parse(readFileSync(executorFile(fixture.root)!, "utf8")).token, token);
      const settingsFiles: string[] = [];
      const walk = (dir: string) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          const file = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            if (!["node_modules", ".git"].includes(entry.name)) walk(file);
          } else if (/settings.*\.json$/.test(entry.name)) settingsFiles.push(file);
        }
      };
      walk(path.join(fixture.root, "bots", ".botapp"));
      for (const file of settingsFiles) assert.ok(!readText(file).includes(token), `${file} holds no token`);
    } finally {
      await fixture.close();
    }
  },
);

test(
  "the routes need the signed-in session while isolation is on, and a change from another origin is refused",
  { timeout: 120000 },
  async () => {
    const fixture = await createFixture({ scenario: "connectors" });
    try {
      // (#245) The key each session's page keeps, sent with its cookie as the page does.
      const keys = new Map<string, string>();
      const call = async (
        route: string,
        {
          method = "GET",
          body,
          cookie,
          origin,
        }: { method?: string; body?: unknown; cookie?: string; origin?: string } = {},
      ) => {
        const key = cookie && keys.get(cookie);
        const response = await fetch(fixture.url + route, {
          method,
          signal: AbortSignal.timeout(5000),
          headers: {
            "content-type": "application/json",
            ...(cookie ? { cookie } : {}),
            ...(key ? { "x-kinbot-key": key } : {}),
            ...(origin ? { origin } : {}),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        const session = response.headers.get("set-cookie")?.split(";")[0];
        const given = response.headers.get("x-kinbot-key");
        if (session && given) keys.set(session, given);
        return { status: response.status, text: await response.text(), cookie: session };
      };
      const set = await call("/api/access/password", { method: "PUT", body: { password: "fixture-password-1" } });
      assert.equal(set.status, 200, set.text);
      const cookie = set.cookie!;
      const state = path.join(fixture.root, "home", ".kinbot", "bin", "isolation-state.json");
      await mkdir(path.dirname(state), { recursive: true });
      await writeFile(state, JSON.stringify({ enabled: true }));
      await fixture.restart();
      // What a program a bot starts would send: no cookie, no Origin.
      for (const [method, body] of [
        ["GET", undefined],
        ["PUT", { backend: "cloud", token: TOKEN }],
        ["DELETE", undefined],
      ] as const) {
        assert.equal(
          (await call("/api/executor/settings", { method, body })).status,
          401,
          `${method} without a session`,
        );
      }
      assert.equal(
        (await call("/api/executor/settings/detect", { method: "POST", body: { backend: "cloud", token: TOKEN } }))
          .status,
        401,
      );
      assert.equal((await call("/api/executor/settings", { cookie })).status, 200, "with the session it reads");
      // A page of another origin, even with the session's cookie: refused, and nothing is asked of Executor or saved.
      const other = "https://evil.example";
      for (const [method, route, body] of [
        ["PUT", "/api/executor/settings", { backend: "cloud", token: TOKEN }],
        ["DELETE", "/api/executor/settings", undefined],
        ["POST", "/api/executor/settings/detect", { backend: "cloud", token: TOKEN }],
      ] as const) {
        const refused = await call(route, { method, body, cookie, origin: other });
        assert.equal(refused.status, 403, `${method} ${route} from another origin`);
      }
      assert.equal(executorFile(fixture.root), null);
      // The app's own origin saves.
      const mine = await call("/api/executor/settings", {
        method: "PUT",
        body: { backend: "cloud", token: TOKEN },
        cookie,
        origin: fixture.url,
      });
      assert.equal(mine.status, 200, mine.text);
    } finally {
      await fixture.close();
    }
  },
);

// (#101) The reviewer's probe. A bot's tool config went into its repository (the first commit, then every handoff), so
// its history held Executor's own token (before #101), and a T3 worktree checked out a `.mcp.json` that went to Executor directly.
// Now none of the tool files is versioned, and a fresh worktree gets no Executor entry and no token.
test(
  "a new bot's repository holds none of its tool config, and a fresh worktree gets no token",
  { timeout: 60_000 },
  async () => {
    const { execFileSync, spawnSync } = await import("node:child_process");
    const fixture = await createFixture({ scenario: "connectors" });
    try {
      const saved = await fixture.request("/api/executor/settings", "PUT", { backend: "cloud", token: TOKEN });
      assert.equal(saved.status, 200, JSON.stringify(saved.body));
      const created = await fixture.request("/api/bots", "POST", { name: "Leaky", shape: "sphere", color: "teal" });
      assert.equal(created.status, 200, JSON.stringify(created.body));
      // (#306) A new bot starts without Executor: the owner turns it on.
      assert.ok((await fixture.request("/api/connectors/bots")).body.executor.except.includes(created.body.slug));
      assert.equal((await fixture.request("/api/connectors/executor-bots", "PUT", { except: [] })).status, 200);
      const dir = created.body.workspaceRoot as string;
      const git = (...args: string[]) =>
        execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
          encoding: "utf8",
          env: { PATH: process.env.PATH, HOME: path.join(fixture.root, "home"), GIT_CONFIG_NOSYSTEM: "1" },
        });
      for (let tries = 0; tries < 100; tries++) {
        if (readText(path.join(dir, ".mcp.json")).includes("executor") && readText(path.join(dir, ".git", "HEAD")))
          break;
        await sleep(100);
      }
      assert.match(
        readText(path.join(dir, ".mcp.json")),
        /\/mcp\/executor/,
        "the bot has Executor, through the gateway",
      );
      assert.equal(
        git("ls-files", ".mcp.json", ".codex/config.toml", ".pi/mcp.json"),
        "",
        "none of the tool files is versioned",
      );
      assert.equal(git("log", "-p", "--all").includes(TOKEN), false, "Executor's token is nowhere in the history");
      const tree = path.join(fixture.root, "worktree");
      git("worktree", "add", "-q", tree, "-b", "wt");
      assert.equal(readText(path.join(tree, ".mcp.json")), "", "a worktree checks out no .mcp.json");
      for (const file of [".codex/config.toml", ".pi/mcp.json"])
        assert.equal(readText(path.join(tree, file)), "", file);
      const found = spawnSync("grep", ["-rl", "--exclude=.git", TOKEN, tree], { encoding: "utf8" });
      assert.equal(found.status, 1, `and no token anywhere in it: ${found.stdout}`);
    } finally {
      await fixture.close();
    }
  },
);
