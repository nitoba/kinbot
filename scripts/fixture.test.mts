// The fixture scenarios against the real gateway, part 1 of 3 (fixture-2 and fixture-3 are the rest): split so each file stays
// well inside the runner's per-file limit on the slowest Node CI runs.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, realpathSync } from "node:fs";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  ask,
  createFixture,
  FIXTURE_ISOLATION,
  FIXTURE_ISOLATION_NOTE,
  gatewayInvocation,
  smokeFixture,
} from "./fixture.mts";
import { startFakeT3 } from "./fixture-t3.mts";
import {
  APPROVAL_OPTIONS,
  DUMMY_SECRET,
  INITIAL_ANSWER,
  INTERACTION_IDS,
  SECRET_FIELDS,
} from "./fixture-scenarios.mts";
import { T3Client } from "../server/t3rpc.mts";
import { EXECUTOR_FIXTURE_IDS, EXECUTOR_FIXTURE_TOKEN } from "./fixture-executor.mts";
import { type Json, gitDenied, bounded, watchThread } from "./fixture-test-support.mts";

test("a request the gateway doesn't answer in time is named", async () => {
  const server = http.createServer(() => {});
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await assert.rejects(ask(url, "/api/system", "PUT", {}, 50), /didn't answer PUT \/api\/system in 0\.05 s/);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test(
  "real built frontend and gateway persist selection/settings, proxy fixture RPC, reset and clean up",
  { timeout: 30000 },
  async () => {
    const fixture = await createFixture();
    try {
      const html = await (await fetch(fixture.url)).text();
      const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^" ]+)"/g)].map((match) => match[1]);
      assert.ok(assets.some((asset) => asset.endsWith(".js")));
      assert.ok(assets.some((asset) => asset.endsWith(".css")));
      for (const asset of assets) {
        const response = await fetch(fixture.url + asset);
        assert.equal(response.status, 200);
        assert.deepEqual(
          Buffer.from(await response.arrayBuffer()),
          await readFile(new URL("../web/dist" + asset, import.meta.url)),
        );
      }
      await smokeFixture(fixture);
    } finally {
      await fixture.close();
    }
    await assert.rejects(access(fixture.root), { code: "ENOENT" });
    await assert.rejects(fetch(fixture.url, { signal: AbortSignal.timeout(1000) }));
  },
);

test("dev server discovery endpoint reports availability without caching", { timeout: 15000 }, async () => {
  const fixture = await createFixture();
  try {
    const response = await fetch(fixture.url + "/api/dev-servers");
    assert.equal(response.status, 200);
    assert.match(response.headers.get("cache-control") ?? "", /no-store/);
    const body: Json = await response.json();
    assert.ok(["available", "unavailable"].includes(body.status));
    assert.ok(Array.isArray(body.servers));
  } finally {
    await fixture.close();
  }
});

test("the landing page is served by itself and shares nothing with the app", { timeout: 15000 }, async () => {
  const fixture = await createFixture();
  try {
    for (const route of ["/welcome", "/welcome/"]) {
      const response = await fetch(fixture.url + route);
      assert.equal(response.status, 200);
      assert.match(response.headers.get("content-type")!, /text\/html/);
      const html = await response.text();
      assert.match(html, /<title>Kinbot:/); // The landing says Kinbot
      assert.doesNotMatch(html, /\/assets\//, "public page must not load the app bundle");
    }
    // The page's own pictures and font are public too; nothing else under the path is.
    const image = await fetch(fixture.url + "/welcome/img/ball.webp");
    assert.equal(image.status, 200);
    assert.equal(image.headers.get("content-type"), "image/webp");
    const font = await fetch(fixture.url + "/welcome/fonts/rubik.woff2");
    assert.equal(font.status, 200);
    assert.equal(font.headers.get("content-type"), "font/woff2");
    // Cloudflare leaves this whole path public, so nothing from the app may answer under it.
    for (const route of [
      "/welcome/img/gone.webp",
      "/welcome/fonts/gone.woff2",
      "/welcome/anything",
      "/welcome/..%2findex.html",
      "/welcome/..%2Fsw.js",
      "/welcome/..%5cindex.html",
      "/welcome/..%2fapi/bots",
      "/welcome/%2e%2e%2fassets/x.js",
      "/welcome%2f..%2findex.html",
      "/welcome/img/..%2f..%2findex.html",
      "/welcome/img/%2e%2e/index.html",
      "/welcome/img/../index.html",
      "/welcome/fonts/x/y.woff2",
    ]) {
      const response = await fetch(fixture.url + route);
      assert.equal(response.status, 404, route);
      assert.doesNotMatch(await response.text(), /\/assets\/|BOT_BUILD|caches\.open/, route);
    }
    assert.doesNotMatch(await (await fetch(fixture.url + "/")).text(), /Personal agents that are/);
    assert.doesNotMatch(await (await fetch(fixture.url + "/some-chat")).text(), /Personal agents that are/);
  } finally {
    await fixture.close();
  }
});

// Node proves this with --permission and Bun with an OS sandbox (bubblewrap on Linux, sandbox-exec on macOS; docs/design/BUN.md,
// slice 4). Under Bun with no sandbox the test fails and says why; it is skipped only on Windows, where Node's run is the proof.
test(
  "gateway permissions deny writes and reads outside fixture and deny subprocesses",
  { timeout: 15000, skip: FIXTURE_ISOLATION === "none" && process.platform === "win32" && FIXTURE_ISOLATION_NOTE },
  async () => {
    assert.notEqual(FIXTURE_ISOLATION, "none", FIXTURE_ISOLATION_NOTE);
    const outside = await mkdtemp(path.join(tmpdir(), "bot-parity-outside-"));
    const fixture = await createFixture();
    const readOnlyDir = fileURLToPath(new URL("../server/", import.meta.url)); // a folder the gateway may read but not write
    const readOnlyProbe = path.join(readOnlyDir, `.permission-probe-${process.pid}-${Date.now()}`); // Unique, so it never meets a real file
    try {
      const sentinel = path.join(outside, "sentinel.txt");
      await writeFile(sentinel, "unchanged");
      // Without the sandbox the same runtime reads the sentinel, so a denial below is the sandbox's, not a missing path.
      assert.equal(
        execFileSync(
          process.execPath,
          ["-e", "process.stdout.write(require('node:fs').readFileSync(process.argv[1], 'utf8'))", sentinel],
          { encoding: "utf8" },
        ),
        "unchanged",
      );
      const { command, args, env } = gatewayInvocation(fixture.root, 12345, 12346);
      assert.equal(env.HOME, path.join(fixture.root, "home"));
      assert.equal(env.USERPROFILE, path.join(fixture.root, "home"));
      assert.equal(env.CODEX_HOME, path.join(fixture.root, "codex"));
      assert.equal(env.HOST, "127.0.0.1");
      assert.equal(env.T3_URL, "http://127.0.0.1:12346");
      for (const key of ["NODE_OPTIONS", "CF_ACCESS_TEAM_DOMAIN", "EXECUTOR_TOKEN", "T3_CLI", "HTTPS_PROXY"])
        assert.equal((env as Record<string, string | undefined>)[key], undefined);
      const probe = `
      const assert = require('node:assert/strict');
      const fs = require('node:fs');
      const { spawn } = require('node:child_process');
      const [inside, outside, readOnly, view] = process.argv.slice(1);
      fs.writeFileSync(inside, 'allowed');
      // bubblewrap shows the gateway no path outside the fixture (ENOENT) and mounts the folders it may only read read-only (EROFS).
      const denied = (error) => ['ERR_ACCESS_DENIED', 'EPERM', 'EACCES', ...(view === 'mounts' ? ['ENOENT', 'EROFS'] : [])].includes(error.code);
      assert.throws(() => fs.writeFileSync(outside, 'forbidden'), denied);
      assert.throws(() => fs.readFileSync(outside), denied);
      assert.throws(() => fs.writeFileSync(readOnly, 'forbidden'), denied);
      assert.throws(() => spawn(process.execPath, ['-e', '']), denied);
      console.log('permissions enforced');
    `;
      const view = FIXTURE_ISOLATION === "linux-sandbox" ? "mounts" : "denials";
      const child = spawn(
        command,
        [...args.slice(0, -1), "-e", probe, path.join(fixture.root, "allowed.txt"), sentinel, readOnlyProbe, view],
        { cwd: fixture.root, env },
      );
      let output = "";
      child.stdout.on("data", (data) => {
        output += data;
      });
      child.stderr.on("data", (data) => {
        output += data;
      });
      const [code] = await once(child, "exit");
      assert.equal(code, 0, output);
      assert.match(output, /permissions enforced/);
      assert.equal(await readFile(sentinel, "utf8"), "unchanged");
      assert.equal(existsSync(readOnlyProbe), false);
      assert.equal(await readFile(path.join(fixture.root, "allowed.txt"), "utf8"), "allowed");
    } finally {
      await fixture.close();
      await rm(outside, { recursive: true, force: true });
      await rm(readOnlyProbe, { force: true });
    } // Removes only the unique probe, if the sandbox failed and it was written
  },
);

test(
  "real Vault contact and login writes are encrypted and survive gateway restart",
  {
    timeout: 30000,
    skip:
      FIXTURE_ISOLATION !== "macos-sandbox" &&
      FIXTURE_ISOLATION !== "linux-sandbox" &&
      "Node permissions forbid fsync, and Bun runs unsandboxed; the durable Vault fixture needs an OS sandbox: sandbox-exec on macOS, bubblewrap under Bun on Linux",
  },
  async () => {
    const fixture = await createFixture();
    try {
      assert.equal(fixture.isolation, FIXTURE_ISOLATION);
      const contact = await fixture.request("/api/vault", "POST", {
        type: "contact",
        title: "Generic Contact",
        name: "Generic Person",
      });
      assert.equal(contact.status, 200, JSON.stringify(contact.body));
      const password = "generic-fixture-value-not-a-real-credential";
      const login = await fixture.request("/api/vault", "POST", {
        type: "login",
        title: "Generic Login",
        website: "example.invalid",
        username: "fixture",
        password,
      });
      assert.equal(login.status, 200, JSON.stringify(login.body));
      assert.equal(login.body.hasPassword, true);
      assert.equal(login.body.password, undefined);
      const ciphertext = await readFile(path.join(fixture.root, "vault", "vault.enc"), "utf8");
      assert.equal(JSON.parse(ciphertext).cipher, "aes-256-gcm");
      assert.ok(!ciphertext.includes(password));
      assert.ok(!ciphertext.includes("Generic Person"));
      await fixture.restart();
      const list = await fixture.request("/api/vault");
      assert.equal(list.status, 200);
      assert.deepEqual(
        list.body.items.map(({ id }: Json) => id),
        [contact.body.id, login.body.id],
      );
      assert.equal(list.body.items[0].name, "Generic Person");
      assert.equal(list.body.items[1].password, undefined);
      assert.equal((await fixture.request(`/api/vault/${login.body.id}?reveal=1`)).body.password, password);
      assert.equal(
        (await fixture.request(`/api/vault/${contact.body.id}`, "PUT", { name: "Edited Generic Person" })).status,
        200,
      );
      await fixture.restart();
      assert.equal((await fixture.request(`/api/vault/${contact.body.id}`)).body.name, "Edited Generic Person");
      assert.equal((await fixture.request(`/api/vault/${login.body.id}`, "DELETE")).status, 200);
      await fixture.restart();
      assert.equal((await fixture.request(`/api/vault/${login.body.id}`)).status, 404);
      await fixture.reset();
      assert.deepEqual((await fixture.request("/api/vault")).body.items, []);
    } finally {
      await fixture.close();
    }
  },
);

test("an occupied port fails without stopping the existing server", { timeout: 15000 }, async () => {
  const server = http.createServer((_req, res) => res.end("other server stays alive"));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    await assert.rejects(createFixture({ port }), /EADDRINUSE|Gateway exited/);
    assert.equal(await (await fetch(`http://127.0.0.1:${port}`)).text(), "other server stays alive");
  } finally {
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
  }
});

test(
  "with no port asked for, the gateway takes a free one itself, its Bots use it, and a restart keeps it",
  { timeout: 30000 },
  async () => {
    const fixture = await createFixture();
    try {
      const { url } = fixture;
      assert.ok(Number(new URL(url).port) > 0);
      // The URL is the port the gateway bound and printed, not one chosen beforehand and freed.
      assert.match(fixture.logs, new RegExp(`bot gateway on ${url.replaceAll(".", "\\.")} `));
      const health = await fixture.request("/api/health");
      assert.equal(health.status, 200);
      assert.equal(health.body.runtime, process.versions.bun ? "bun" : "node"); // the move to Bun waits for the runtime to answer here
      const mcpFile = path.join(fixture.root, "bots", "alpha", ".mcp.json");
      for (let tries = 0; tries < 50 && !existsSync(mcpFile); tries++)
        await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal(JSON.parse(await readFile(mcpFile, "utf8")).mcpServers.bot.url, `${url}/mcp/bot`);
      // (#111) Isolation is off, so no sandbox; but the owner's ai-memory stays out (no file hooks, no ai-memory server).
      const local = path.join(fixture.root, "bots", "alpha", ".claude", "settings.local.json");
      for (let tries = 0; tries < 50 && !existsSync(local); tries++)
        await new Promise((resolve) => setTimeout(resolve, 100));
      const settings = JSON.parse(await readFile(local, "utf8"));
      assert.deepEqual(settings, {
        disableAllHooks: true,
        env: { CLAUDE_CODE_SUBAGENT_MODEL_FORCE: "1" }, // its helpers run on its own model
        deniedMcpServers: [{ serverName: "ai-memory" }],
        permissions: { deny: ["mcp__ai-memory", ...gitDenied(fixture.root, "alpha")] },
      });
      await fixture.restart();
      assert.equal(fixture.url, url);
      assert.equal((await fixture.request("/api/health")).status, 200);
    } finally {
      await fixture.close();
    }
  },
);

// "Isolate bots from Kinbot's secrets" (docs/design/ISOLATION.md): Claude's sandbox settings come with the switch and go with it.
test(
  "with isolation on, the gateway puts Claude's sandbox in each Bot's settings, and with it off takes exactly that out again",
  { timeout: 30000 },
  async () => {
    const fixture = await createFixture();
    try {
      const local = path.join(fixture.root, "bots", "alpha", ".claude", "settings.local.json");
      const state = path.join(fixture.root, "home", ".kinbot", "bin", "isolation-state.json");
      const until = async (done: () => boolean) => {
        for (let tries = 0; tries < 50 && !done(); tries++) await new Promise((resolve) => setTimeout(resolve, 100));
      };
      await mkdir(path.dirname(state), { recursive: true });
      await writeFile(state, JSON.stringify({ enabled: true }));
      await fixture.restart();
      await until(() => existsSync(local));
      const hardened = JSON.parse(await readFile(local, "utf8"));
      assert.equal(hardened.sandbox.enabled, true);
      assert.ok(hardened.permissions.deny.includes("Edit(/.claude/**)"));
      assert.equal(
        hardened.disableAllHooks,
        undefined,
        "the T3 tool guard is a hook: the wrapper takes the owner's hooks away instead",
      );
      assert.deepEqual(hardened.deniedMcpServers, [{ serverName: "ai-memory" }]);
      assert.ok(hardened.permissions.deny.includes("mcp__ai-memory"));
      await writeFile(state, JSON.stringify({ enabled: false }));
      await fixture.restart();
      const read = async () => JSON.parse(await readFile(local, "utf8").catch(() => "{}"));
      for (let tries = 0; tries < 50 && (await read()).sandbox; tries++)
        await new Promise((resolve) => setTimeout(resolve, 100));
      // (#111) The sandbox is gone; what keeps the owner's ai-memory out stays.
      assert.deepEqual(await read(), {
        disableAllHooks: true,
        env: { CLAUDE_CODE_SUBAGENT_MODEL_FORCE: "1" }, // its helpers run on its own model
        deniedMcpServers: [{ serverName: "ai-memory" }],
        permissions: { deny: ["mcp__ai-memory", ...gitDenied(fixture.root, "alpha")] },
      });
    } finally {
      await fixture.close();
    }
  },
);

// (#111) The owner's Codex config may hold their ai-memory server; a Codex bot's own config switches it off with a table of
// the owner's transport (another stops Codex from starting), and the gateway rewrites it when the owner's file changes. The
// connectors scenario looks at the MCP servers every half second instead of every 45.
test(
  "a Bot's Codex config switches off the owner's ai-memory server, and follows the owner's Codex config",
  { timeout: 30000 },
  async () => {
    const fixture = await createFixture({ scenario: "connectors" });
    try {
      const bot = path.join(fixture.root, "bots", "alpha", ".codex", "config.toml");
      const text = () => readFile(bot, "utf8").catch(() => "");
      const until = async (done: (toml: string) => boolean) => {
        for (let tries = 0; tries < 300 && !done(await text()); tries++)
          await new Promise((resolve) => setTimeout(resolve, 100));
        return text();
      };
      const urlOff = /\[mcp_servers\.ai-memory\]\nurl = "http:\/\/127\.0\.0\.1:9\/off"\nenabled = false\n/;
      const commandOff = /\[mcp_servers\.ai-memory\]\ncommand = "\/bin\/false"\nenabled = false\n/;
      // The owner has no such server: a table valid alone.
      assert.match(await until((toml) => urlOff.test(toml)), urlOff);
      const owner = path.join(fixture.root, "codex", "config.toml");
      await mkdir(path.dirname(owner), { recursive: true });
      const had = await readFile(owner, "utf8").catch(() => "");
      // The owner's server runs a command: the bot's table follows without a restart.
      await writeFile(
        owner,
        `${had}\n[mcp_servers.ai-memory]\ncommand = "ai-memory"\nargs = ["serve"]\n[mcp_servers.ai-memory.env]\nAI_MEMORY_AUTH_TOKEN = "owner-token"\n`,
      );
      const stdio = await until((toml) => commandOff.test(toml));
      assert.match(stdio, commandOff);
      assert.doesNotMatch(stdio, /owner-token|"serve"/, "nothing of the owner's server is copied into a bot's file");
      // The owner removes it: back to the table that is valid alone.
      await writeFile(owner, had);
      assert.match(await until((toml) => urlOff.test(toml)), urlOff);
    } finally {
      await fixture.close();
    }
  },
);

// (#116) The owner's ai-memory stays out of a Bot's OpenCode and Kiro sessions and out of a git worktree of its repository: the
// files are in the Bot's folder, and committed (a worktree starts from the last commit). OpenCode's form follows the owner's file.
test(
  "a Bot's OpenCode and Kiro files switch off the owner's ai-memory, and the versioned files reach a worktree",
  { timeout: 40000 },
  async () => {
    const fixture = await createFixture({ scenario: "connectors" });
    try {
      const bot = path.join(fixture.root, "bots", "alpha");
      const until = async (done: () => Promise<boolean> | boolean) => {
        for (let tries = 0; tries < 300 && !(await done()); tries++)
          await new Promise((resolve) => setTimeout(resolve, 100));
      };
      const json = (file: string) =>
        readFile(path.join(bot, file), "utf8").then(
          (text) => JSON.parse(text),
          () => null,
        );
      await until(
        async () =>
          (await json("opencode.json")) !== null && (await json(path.join(".kiro", "settings", "mcp.json"))) !== null,
      );
      assert.equal((await json("opencode.json")).mcp.servers["ai-memory"].disabled, true);
      assert.equal((await json(path.join(".kiro", "settings", "mcp.json"))).mcpServers["ai-memory"].disabled, true);
      const claude = await json(path.join(".claude", "settings.json"));
      assert.deepEqual(claude.deniedMcpServers, [{ serverName: "ai-memory" }]);
      assert.ok(claude.permissions.deny.includes("mcp__ai-memory"));
      assert.equal(claude.enableAllProjectMcpServers, true, "what was in the file stays");
      // A Bot made before this fix: a repository whose last commit has none of it. The gateway's next start commits just those files, so
      // `git worktree add` brings them (T3's worktree threads run outside the bots' folder).
      const identity = {
        PATH: process.env.PATH,
        HOME: path.join(fixture.root, "home"),
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_AUTHOR_NAME: "t",
        GIT_AUTHOR_EMAIL: "t@t",
        GIT_COMMITTER_NAME: "t",
        GIT_COMMITTER_EMAIL: "t@t",
      };
      const git = (...args: string[]) =>
        execFileSync("git", ["-C", bot, ...args], {
          encoding: "utf8",
          env: identity,
          stdio: ["ignore", "pipe", "ignore"],
        });
      git("init", "-q", "-b", "main");
      git("add", "-A");
      git("commit", "-q", "-m", "before");
      git("rm", "-q", "--cached", "-r", "opencode.json", ".kiro", ".claude/settings.json", ".codex/config.toml");
      git("commit", "-q", "-m", "untrack");
      await fixture.restart();
      await until(() => {
        try {
          return git("show", "HEAD:.claude/settings.json").includes("ai-memory");
        } catch {
          return false;
        }
      });
      assert.match(git("show", "HEAD:.claude/settings.json"), /ai-memory/);
      assert.match(git("show", "HEAD:opencode.json"), /ai-memory/);
      assert.match(git("show", "HEAD:.kiro/settings/mcp.json"), /ai-memory/);
      // (#101) `.codex/config.toml` holds the bot's token, so it is no longer versioned (nor `.mcp.json`, `.pi/mcp.json`).
      for (const file of [".codex/config.toml", ".mcp.json", ".pi/mcp.json"])
        assert.equal(git("ls-files", file), "", file);
      // (#116) Where T3 puts the worktree of its thread `thread-alpha-wt` (fixture-t3.mts), the record the gateway reads.
      const tree = path.join(fixture.root, "home", ".t3", "worktrees", "alpha", "wt");
      await mkdir(path.dirname(tree), { recursive: true });
      git("worktree", "add", "-q", tree, "-b", "wt");
      const versioned = JSON.parse(await readFile(path.join(tree, ".claude", "settings.json"), "utf8"));
      assert.deepEqual(versioned.deniedMcpServers, [{ serverName: "ai-memory" }]);
      assert.equal(
        versioned.disableAllHooks,
        true,
        "isolation is off: the owner's hooks are off in the worktree too (#116 review)",
      );
      // (#116) The gateway lists the worktree for the isolation wrapper, where no bot writes.
      const listed = path.join(fixture.root, "home", ".kinbot", "bin", "kinbot-bot-worktrees");
      // (#101) With the bot it belongs to, so the wrapper keeps that bot's own files and hides its siblings'.
      const line = `${realpathSync(tree)}\t${realpathSync(bot)}`;
      await until(async () => (await readFile(listed, "utf8").catch(() => "")).split("\n").includes(line));
      assert.ok((await readFile(listed, "utf8")).split("\n").includes(line), "the worktree is listed, with its bot");
      assert.equal(git("log", "-1", "--format=%s"), "Keep the owner's ai-memory out of this bot\n");
      // The owner's OpenCode file is in the older form: the Bot's follows, without a restart.
      const owner = path.join(fixture.root, "home", ".config", "opencode", "opencode.json");
      await mkdir(path.dirname(owner), { recursive: true });
      await writeFile(
        owner,
        JSON.stringify({ mcp: { "ai-memory": { type: "remote", url: "http://127.0.0.1:9/mcp" } } }),
      );
      await until(async () => (await json("opencode.json"))?.mcp?.["ai-memory"]?.enabled === false);
      assert.equal((await json("opencode.json")).mcp["ai-memory"].enabled, false);
      assert.equal(
        await readFile(owner, "utf8"),
        JSON.stringify({ mcp: { "ai-memory": { type: "remote", url: "http://127.0.0.1:9/mcp" } } }),
        "the owner's file is only read",
      );
    } finally {
      await fixture.close();
    }
  },
);

// a bot's MCP server or hook runs outside Claude's sandbox and reaches the loopback, so while bots are isolated
// Kinbot's API wants the password's session there too (docs/design/ISOLATION.md).
test(
  "with isolation on, the API on this computer needs a signed-in session, and the password stays while it is on",
  { timeout: 30000 },
  async () => {
    const fixture = await createFixture();
    try {
      // (#245) The key each session's page keeps, sent with its cookie as the page does.
      const keys = new Map<string, string>();
      const call = async (
        route: string,
        { method = "GET", body, cookie }: { method?: string; body?: unknown; cookie?: string } = {},
      ) => {
        const key = cookie && keys.get(cookie);
        const response = await fetch(fixture.url + route, {
          method,
          signal: AbortSignal.timeout(5000),
          headers: {
            "content-type": "application/json",
            ...(cookie ? { cookie } : {}),
            ...(key ? { "x-kinbot-key": key } : {}),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        const session = response.headers.get("set-cookie")?.split(";")[0];
        const given = response.headers.get("x-kinbot-key");
        if (session && given) keys.set(session, given);
        return {
          status: response.status,
          body: await response.text(),
          cookie: session,
          device: response.headers
            .getSetCookie()
            .map((line) => line.split(";")[0])
            .find((pair) => pair.startsWith("bot_device=")),
        };
      };
      // Off and no password: the open local setup, as before.
      assert.equal((await call("/api/vault/export.csv")).status, 200);
      const set = await call("/api/access/password", { method: "PUT", body: { password: "fixture-password-1" } });
      assert.equal(set.status, 200, set.body);
      const cookie = set.cookie!;
      // The browser that set the password is a known device from now on (routes/auth.mts).
      const device = set.device!;
      assert.ok(device, "setting the password hands out a device cookie with the session");
      const state = path.join(fixture.root, "home", ".kinbot", "bin", "isolation-state.json");
      await mkdir(path.dirname(state), { recursive: true });
      await writeFile(state, JSON.stringify({ enabled: true }));
      await fixture.restart();
      // What a program a bot starts would send: no cookie, no Origin.
      assert.equal((await call("/api/vault/export.csv")).status, 401);
      assert.equal((await call("/api/isolation", { method: "PUT", body: { enabled: false } })).status, 401);
      assert.equal((await call("/api/vault/export.csv", { cookie })).status, 200);
      // What the sign-in page needs still answers.
      assert.equal((await call("/api/health")).status, 200);
      assert.equal(JSON.parse((await call("/api/session")).body).authenticated, false);
      const login = await call("/api/login", { method: "POST", body: { password: "fixture-password-1" } });
      assert.equal(login.status, 200);
      assert.equal((await call("/api/vault/export.csv", { cookie: login.cookie })).status, 200);
      const removal = await call("/api/access/password", { method: "PUT", body: { password: null }, cookie });
      assert.equal(removal.status, 409);
      assert.equal(JSON.parse(removal.body).code, "isolation-on");
      assert.equal(JSON.parse((await call("/api/access", { cookie })).body).password.set, true);
      // a program on this computer spends the loopback's five tries; the known device still signs in. A new password
      // retires every device cookie minted with the old one and hands the browser that changed it a fresh one.
      for (let i = 0; i < 5; i++)
        assert.equal((await call("/api/login", { method: "POST", body: { password: "wrong" } })).status, 401);
      assert.equal(
        (await call("/api/login", { method: "POST", body: { password: "fixture-password-1" } })).status,
        429,
      );
      assert.equal(
        (await call("/api/login", { method: "POST", body: { password: "fixture-password-1" }, cookie: device })).status,
        200,
      );
      const change = await call("/api/access/password", {
        method: "PUT",
        body: { password: "fixture-password-2" },
        cookie,
      });
      assert.equal(change.status, 200, change.body);
      assert.ok(change.device, "changing the password hands out a new device cookie");
      assert.equal(
        (await call("/api/login", { method: "POST", body: { password: "fixture-password-2" } })).status,
        429,
      );
      assert.equal(
        (await call("/api/login", { method: "POST", body: { password: "fixture-password-2" }, cookie: device })).status,
        429,
      );
      assert.equal(
        (await call("/api/login", { method: "POST", body: { password: "fixture-password-2" }, cookie: change.device }))
          .status,
        200,
      );
    } finally {
      await fixture.close();
    }
  },
);

test(
  "foreground CLI restarts/resets on command and SIGTERM removes only its own fixture",
  { timeout: 20000 },
  async () => {
    const child = spawn(process.execPath, [fileURLToPath(new URL("./fixture.mts", import.meta.url))], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    let output = "";
    let fixtureRoot;
    const lineWaiters = new Set<() => void>();
    child.stdout.on("data", (data) => {
      output += data;
      for (const waiter of lineWaiters) waiter();
    });
    child.stderr.on("data", (data) => {
      output += data;
    });
    const waitFor = (pattern: RegExp) =>
      new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          lineWaiters.delete(check);
          reject(new Error(`CLI output missing ${pattern}\n${output}`));
        }, 8000);
        const check = () => {
          if (pattern.test(output)) {
            clearTimeout(timer);
            lineWaiters.delete(check);
            resolve();
          }
        };
        lineWaiters.add(check);
        check();
      });
    try {
      await waitFor(/Commands: restart/);
      fixtureRoot = /Fixture directory: (.+)/.exec(output)![1];
      const url = /Local URL: (.+)/.exec(output)![1];
      assert.equal((await fetch(url + "/api/session")).status, 200);
      child.stdin.write("restart\n");
      await waitFor(/Ready:/);
      output = "";
      child.stdin.write("reset\n");
      await waitFor(/Ready:/);
      const exited = once(child, "exit");
      child.kill("SIGTERM");
      const [code] = await exited;
      // Windows ends a child through TerminateProcess, so no SIGTERM handler runs and the fixture is
      // left behind; the restart/reset above is what this platform can prove.
      if (process.platform !== "win32") {
        assert.equal(code, 0, output);
        await assert.rejects(access(fixtureRoot), { code: "ENOENT" });
        await assert.rejects(fetch(url, { signal: AbortSignal.timeout(1000) }));
      } else {
        // TerminateProcess means no shutdown handler and no exit code, only the signal.
        assert.equal(child.signalCode, "SIGTERM");
      }
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = once(child, "exit");
        child.kill("SIGTERM");
        await exited;
      }
    }
  },
);

test(
  "activity scenario shows Bots in different activities and walks Alpha through a turn",
  { timeout: 20000 },
  async () => {
    const fake = await startFakeT3("/unused", 0, { scenario: "activity" });
    const rpc = new T3Client({ baseUrl: `http://127.0.0.1:${fake.port}`, token: "fixture-only" });
    try {
      await bounded(rpc.connect());
      const watched = watchThread(rpc, "thread-alpha");
      const first = await watched.wait();
      const shells = Object.fromEntries(
        (await bounded(rpc.call("orchestration.getThreadFamily", { threadId: "thread-delta" }))).threads.map(
          (t: Json) => [t.id, t],
        ),
      );
      assert.ok(shells["thread-delta"].pendingRuntimeRequest);
      const live = (projection: Json) =>
        projection.turnItems
          .filter((item: Json) => item.runId && item.status === "running")
          .map((item: Json) => item.type);
      assert.deepEqual(live(first), ["reasoning"]);
      const next = await watched.wait((projection) => live(projection)[0] === "web_search");
      assert.equal(next.thread.status, "running");
      watched.stream.cancel();
    } finally {
      rpc.close();
      await fake.close();
    }
  },
);

test("basic protocol remains unchanged and interaction handlers are opt-in", { timeout: 15000 }, async () => {
  await assert.rejects(startFakeT3("/unused", 0, { scenario: "unknown" }), /Scenario must be/);
  await assert.rejects(createFixture({ scenario: "unknown" }), /Scenario must be/);
  const fake = await startFakeT3("/unused");
  const rpc = new T3Client({ baseUrl: `http://127.0.0.1:${fake.port}`, token: "fixture-only" });
  try {
    await bounded(rpc.connect());
    const watched = watchThread(rpc, "thread-alpha");
    const projection = await watched.wait();
    assert.equal(projection.turnItems.length, 3);
    assert.deepEqual(projection.runtimeRequests, []);
    assert.equal(projection.thread.pendingRuntimeRequest, null);
    assert.equal(projection.turnItems[2].childThreadId, "thread-alpha-child");
    assert.equal((await fetch(`http://127.0.0.1:${fake.port}/fixture/interactions`)).status, 501);
    await assert.rejects(
      bounded(
        rpc.dispatch({
          type: "runtime-request.respond",
          threadId: "thread-alpha",
          requestId: INTERACTION_IDS.initial,
          answers: { draft: "Generic" },
        }),
      ),
      /Unavailable in local fixture/,
    );
    await assert.rejects(
      bounded(
        rpc.call("secrets.answerRequest", {
          threadId: "thread-alpha",
          turnItemId: INTERACTION_IDS.save,
          answer: { type: "decline" },
        }),
      ),
      /Unavailable in local fixture/,
    );
    watched.stream.cancel();
  } finally {
    rpc.close();
    await fake.close();
  }
  await assert.rejects(fetch(`http://127.0.0.1:${fake.port}/api/projects`, { signal: AbortSignal.timeout(1000) }));
});

test(
  "interactions use exact paired messages and runtime cards through the real gateway, with sanitized retry and terminal snapshots",
  { timeout: 45000 },
  async () => {
    const fixture = await createFixture({ scenario: "interactions" });
    let rpc!: T3Client;
    const streams: ReturnType<T3Client["stream"]>[] = [];
    const connect = async () => {
      rpc = new T3Client({ baseUrl: fixture.url + "/t3", token: "fixture-only" });
      await bounded(rpc.connect());
      const watched = Object.fromEntries(
        ["alpha", "beta", "gamma"].map((slug) => {
          const watch = watchThread(rpc, `thread-${slug}`);
          streams.push(watch.stream);
          return [slug, watch];
        }),
      );
      return watched;
    };
    const inspect = async () => {
      const response = await fixture.request("/t3/fixture/interactions");
      assert.equal(response.status, 200);
      assert.ok(!JSON.stringify(response.body).includes(DUMMY_SECRET), "inspection never includes a secret value");
      return response.body;
    };
    const metadata = async (id: string) => (await inspect()).targets.find((target: Json) => target.id === id);
    const arm = async (targetId: string) =>
      assert.equal((await fixture.request("/t3/fixture/interactions/fail-once", "POST", { targetId })).status, 200);
    const respond = (requestId: string, fields: object, threadId = "thread-alpha") =>
      bounded(rpc.dispatch({ type: "runtime-request.respond", threadId, requestId, ...fields }));
    const secret = (turnItemId: string, answer: object) =>
      bounded(rpc.call("secrets.answerRequest", { threadId: "thread-alpha", turnItemId, answer }));
    const request = (projection: Json, id: string) =>
      projection.runtimeRequests.find((request: Json) => request.id === id);
    const item = (projection: Json, id: string) =>
      projection.turnItems.find((item: Json) => item.id === id || item.requestId === id);
    const disconnect = () => {
      for (const stream of streams.splice(0)) stream.cancel();
      rpc?.close();
    };
    // A few seconds after each start the gateway keeps its bots' threads active, which T3 dates: the seed is whole only after that.
    const kept = (watch: ReturnType<typeof watchThread>) =>
      watch.wait((projection) => projection.thread.autoSettleDisabledAt !== null);
    /** The thread as the seed has it, once that one write is checked and its time (each start's own) taken out. */
    const seeded = ({ thread, ...rest }: Json) => {
      assert.equal(thread.updatedAt, thread.autoSettleDisabledAt, "nothing else was written to it");
      return { ...rest, thread: { ...thread, updatedAt: "kept active", autoSettleDisabledAt: "kept active" } };
    };
    const pid = fixture.gatewayPid;
    const t3Port = fixture.t3Port;
    try {
      const watched = await connect();
      const alpha = await kept(watched.alpha);
      const beta = await watched.beta.wait();
      const gamma = await watched.gamma.wait();
      for (const projection of [alpha, beta, gamma])
        for (const item of projection.turnItems) {
          if (item.completedAt && item.startedAt)
            assert.ok(item.completedAt >= item.startedAt, "completion cannot precede start");
        }
      assert.equal(alpha.runtimeRequests.length, INTERACTION_IDS.approvals.length + 3);
      assert.equal(alpha.thread.pendingRuntimeRequest.id, INTERACTION_IDS.initial);
      assert.ok(alpha.turnItems.some((item: Json) => /Ask @Beta and @Gamma/.test(item.text)));
      assert.ok(
        alpha.turnItems.filter((item: Json) => item.type === "assistant_message").length >= 26,
        "enough parent history for a scroll restoration check",
      );
      const draft = item(alpha, INTERACTION_IDS.initial);
      assert.equal(draft.questions[0].initialAnswer, INITIAL_ANSWER);
      assert.equal(draft.status, "waiting");
      assert.deepEqual(request(alpha, INTERACTION_IDS.initial), {
        id: INTERACTION_IDS.initial,
        nodeId: `node-${INTERACTION_IDS.initial}`,
        providerTurnId: null,
        nativeRequestRef: null,
        kind: "user_input",
        status: "pending",
        responseCapability: { type: "live", providerSessionId: "fixture-session" },
        createdAt: draft.startedAt,
        resolvedAt: null,
      });
      assert.equal(item(alpha, INTERACTION_IDS.multi).questions[0].multiSelect, true);
      assert.equal(item(alpha, INTERACTION_IDS.multi).questions[1].initialAnswer, INITIAL_ANSWER);
      for (const id of INTERACTION_IDS.approvals) assert.deepEqual(item(alpha, id).options, APPROVAL_OPTIONS);
      for (const status of ["resolved", "expired", "cancelled"])
        assert.equal(request(beta, `fixture-terminal-question-${status}`).status, status);
      for (const status of ["saved", "declined", "cancelled"])
        assert.equal(item(gamma, `fixture-secret-${status}`).secretStatus, status);
      assert.ok(
        (await inspect()).targets.every(({ attempts, accepted }: Json) => attempts === 0 && accepted === 0),
        "seed and subscriptions do not submit anything",
      );

      // Exercise the same real transcript/exchange functions used by the frontend.
      const requireWeb = createRequire(new URL("../web/package.json", import.meta.url));
      const { build } = await import(pathToFileURL(requireWeb.resolve("vite")).href);
      const bundle = await build({
        configFile: false,
        logLevel: "silent",
        build: {
          ssr: fileURLToPath(new URL("../web/src/lib/transcript.ts", import.meta.url)),
          write: false,
        },
        ssr: { noExternal: true },
      });
      const entry = bundle.output.find((output: Json) => output.type === "chunk" && output.isEntry);
      const { buildEntries } = await import(
        `data:text/javascript;base64,${Buffer.from(entry.code).toString("base64")}`
      );
      const exchangeBundle = await build({
        configFile: false,
        logLevel: "silent",
        build: {
          ssr: fileURLToPath(new URL("../web/src/lib/botMessages.ts", import.meta.url)),
          write: false,
        },
        ssr: { noExternal: true },
      });
      const exchangeEntry = exchangeBundle.output.find((output: Json) => output.type === "chunk" && output.isEntry);
      const { botExchange } = await import(
        `data:text/javascript;base64,${Buffer.from(exchangeEntry.code).toString("base64")}`
      );
      const bots = (await fixture.request("/api/bots")).body.bots;
      const ctx = {
        bot: bots.find((bot: Json) => bot.slug === "alpha"),
        botsByThread: new Map(bots.map((bot: Json) => [bot.mainThreadId, bot])),
        tasks: [],
        requests: Object.fromEntries(alpha.runtimeRequests.map((request: Json) => [request.id, request])),
      };
      const entries = buildEntries(alpha.turnItems, ctx);
      assert.deepEqual(
        entries
          .filter((entry: Json) => entry.kind === "bot-event")
          .map((entry: Json) => [entry.direction, entry.bots.map((bot: Json) => bot.name)]),
        [
          ["sent", ["Beta"]],
          ["sent", ["Gamma"]],
          ["received", ["Beta"]],
        ],
      );
      assert.deepEqual(
        entries
          .filter((entry: Json) => entry.kind === "thread-report")
          .map(({ title, summary, sender }: Json) => ({ title, summary, sender })),
        [
          {
            title: "Sample feature",
            summary: "MERGED",
            sender: { threadId: "mcp:launch:fixture-report", environmentId: null },
          },
          {
            title: "Sample review",
            summary: "Review done. Two generic findings, both fixed.",
            sender: { threadId: "mcp:launch:fixture-remote", environmentId: "fixture-laptop" },
          },
        ],
      );
      assert.equal(entries.filter((entry: Json) => entry.kind === "question").length, 3);
      assert.equal(entries.filter((entry: Json) => entry.kind === "approval").length, 5);
      assert.equal(entries.filter((entry: Json) => entry.kind === "secret").length, 3);
      assert.deepEqual(item(alpha, INTERACTION_IDS.fields).fields, SECRET_FIELDS);
      const pair = botExchange(
        [...alpha.turnItems, ...beta.turnItems, ...gamma.turnItems],
        "thread-alpha",
        "thread-beta",
      );
      assert.deepEqual(
        pair.map(({ id, senderThreadId, recipientThreadId, text }: Json) => ({
          id,
          senderThreadId,
          recipientThreadId,
          text,
        })),
        [
          {
            id: "fixture-alpha-beta",
            senderThreadId: "thread-alpha",
            recipientThreadId: "thread-beta",
            text: "Please review the generic sample.",
          },
          {
            id: "fixture-beta-alpha",
            senderThreadId: "thread-beta",
            recipientThreadId: "thread-alpha",
            text: "The generic sample is ready.",
          },
        ],
      );
      for (const message of pair) {
        const sent = [...alpha.turnItems, ...beta.turnItems].find((item) => item.output?.messageId === message.id);
        const received = [...alpha.turnItems, ...beta.turnItems].find((item) => item.messageId === message.id);
        assert.equal(sent.input.message, received.text);
        assert.equal(sent.output.threadId, received.threadId);
        assert.equal(sent.threadId, received.senderThreadId);
      }

      await assert.rejects(
        respond(INTERACTION_IDS.initial, { answers: { draft: "Generic" } }, "thread-beta"),
        /Unknown fixture interaction target/,
      );
      assert.equal((await metadata(INTERACTION_IDS.initial)).attempts, 0);
      await arm(INTERACTION_IDS.initial);
      const edited = "  Edited generic draft\n\nRetain trailing space  \n";
      await assert.rejects(respond(INTERACTION_IDS.initial, { answers: { draft: edited } }), /failed once/);
      assert.equal((await metadata(INTERACTION_IDS.initial)).status, "pending");
      const afterFailure = watchThread(rpc, "thread-alpha");
      streams.push(afterFailure.stream);
      const retained = await afterFailure.wait();
      assert.deepEqual(
        request(retained, INTERACTION_IDS.initial),
        request(alpha, INTERACTION_IDS.initial),
        "a fresh subscription confirms failure left the exact request intact",
      );
      assert.deepEqual(item(retained, INTERACTION_IDS.initial), draft);
      await respond(INTERACTION_IDS.initial, { answers: { draft: edited } });
      const answered = await watched.alpha.wait(
        (projection) => request(projection, INTERACTION_IDS.initial).status === "resolved",
      );
      assert.deepEqual(request(answered, INTERACTION_IDS.initial).answers, { draft: edited });
      assert.deepEqual(item(answered, INTERACTION_IDS.initial).questionAnswer.answers, { draft: edited });
      await assert.rejects(
        respond(INTERACTION_IDS.initial, { answers: { draft: "Conflicting duplicate" } }),
        /already answered/,
      );
      assert.deepEqual([...(await metadata(INTERACTION_IDS.initial)).answerFields], [{ id: "draft", type: "string" }]);
      const initialCounts = await metadata(INTERACTION_IDS.initial);
      assert.deepEqual(
        [initialCounts.attempts, initialCounts.accepted, initialCounts.failed, initialCounts.rejected],
        [3, 1, 1, 1],
      );
      await assert.rejects(
        respond(INTERACTION_IDS.multi, { answers: { choices: ["first-id"] } }),
        /complete valid answers/,
      );
      const multiAnswers = { choices: ["first-id", "second-id"], detail: INITIAL_ANSWER };
      const multiCommand = {
        commandId: "fixture-multi-response",
        type: "runtime-request.respond",
        threadId: "thread-alpha",
        requestId: INTERACTION_IDS.multi,
        answers: multiAnswers,
      };
      await bounded(rpc.call("orchestration.dispatchCommand", multiCommand));
      const multiAnswered = await watched.alpha.wait(
        (projection) => request(projection, INTERACTION_IDS.multi).status === "resolved",
      );
      assert.deepEqual(request(multiAnswered, INTERACTION_IDS.multi).answers, multiAnswers);
      const resumedAnswer = multiAnswered.turnItems.find(
        (item: Json) => item.messageId === `async-answer:${INTERACTION_IDS.multi}`,
      );
      assert.ok(resumedAnswer, "message-capability questions include the actual runtime continuation record");
      assert.equal(resumedAnswer.type, "user_message");
      assert.ok(
        !buildEntries(multiAnswered.turnItems, ctx).some(
          (entry: Json) => entry.kind === "user" && entry.id === resumedAnswer.id,
        ),
        "the accepted choice is displayed only in its question card",
      );
      await assert.rejects(bounded(rpc.call("orchestration.dispatchCommand", multiCommand)), /already answered/);
      assert.equal(
        (await metadata(INTERACTION_IDS.multi)).accepted,
        1,
        "identical command replay does not apply twice",
      );

      await arm(INTERACTION_IDS.approvals[0]);
      await assert.rejects(respond(INTERACTION_IDS.approvals[0], { decision: "accept" }), /failed once/);
      assert.equal((await metadata(INTERACTION_IDS.approvals[0])).status, "pending");
      await assert.rejects(
        respond(INTERACTION_IDS.approvals[0], { decision: "invented" }),
        /Unsupported fixture approval decision/,
      );
      for (const [index, option] of APPROVAL_OPTIONS.entries()) {
        const id = INTERACTION_IDS.approvals[index];
        await respond(id, { decision: option.decision });
        const projection = await watched.alpha.wait((projection) => request(projection, id).status !== "pending");
        assert.equal(request(projection, id).decision, option.decision);
        assert.equal(request(projection, id).status, "resolved");
        assert.equal(
          item(projection, id).status,
          ["decline", "cancel"].includes(option.decision) ? "cancelled" : "completed",
        );
        await assert.rejects(respond(id, { decision: option.decision }), /already answered/);
        assert.equal((await metadata(id)).accepted, 1);
      }
      for (const terminal of beta.runtimeRequests)
        await assert.rejects(
          respond(
            terminal.id,
            terminal.kind === "user_input" ? { answers: { draft: "Generic" } } : { decision: "accept" },
            "thread-beta",
          ),
          /already answered or terminal/,
        );

      await arm(INTERACTION_IDS.save);
      let invalidError: Error | undefined;
      try {
        await secret(INTERACTION_IDS.save, { type: "save", secret: "unaccepted-generic-input" });
      } catch (error) {
        invalidError = error as Error;
      }
      assert.match(invalidError?.message!, /fixed dummy fixture value/);
      assert.ok(
        !invalidError!.message.includes("unaccepted-generic-input"),
        "validation failure never echoes submitted data",
      );
      await assert.rejects(
        secret(INTERACTION_IDS.save, { type: "save", secret: DUMMY_SECRET }),
        (error: Error) => /failed once/.test(error.message) && !error.message.includes(DUMMY_SECRET),
      );
      assert.equal((await metadata(INTERACTION_IDS.save)).status, "pending");
      await secret(INTERACTION_IDS.save, { type: "save", secret: DUMMY_SECRET });
      const saved = await watched.alpha.wait(
        (projection) => item(projection, INTERACTION_IDS.save).secretStatus === "saved",
      );
      assert.equal(item(saved, INTERACTION_IDS.save).status, "completed");
      assert.ok(!JSON.stringify(saved).includes(DUMMY_SECRET), "authoritative snapshot never contains a secret value");
      await assert.rejects(secret(INTERACTION_IDS.save, { type: "decline" }), /already answered/);
      // A card with fields takes one value per field name, like T3 Code; the single-value answer and partial or extra values fail.
      const values = Object.fromEntries(SECRET_FIELDS.map(({ name }) => [name, DUMMY_SECRET]));
      await assert.rejects(
        secret(INTERACTION_IDS.fields, { type: "save", secret: DUMMY_SECRET }),
        /asks for different values/,
      );
      await assert.rejects(secret(INTERACTION_IDS.decline, { type: "save", values }), /asks for different values/);
      await assert.rejects(
        secret(INTERACTION_IDS.fields, { type: "save", values: { email: DUMMY_SECRET } }),
        /fixed dummy fixture value/,
      );
      await assert.rejects(
        secret(INTERACTION_IDS.fields, { type: "save", values: { ...values, extra: DUMMY_SECRET } }),
        /fixed dummy fixture value/,
      );
      await secret(INTERACTION_IDS.fields, { type: "save", values });
      const fieldsSaved = await watched.alpha.wait(
        (projection) => item(projection, INTERACTION_IDS.fields).secretStatus === "saved",
      );
      assert.ok(!JSON.stringify(fieldsSaved).includes(DUMMY_SECRET), "saved fields never appear in the snapshot");
      await arm(INTERACTION_IDS.decline);
      await assert.rejects(secret(INTERACTION_IDS.decline, { type: "decline" }), /failed once/);
      await secret(INTERACTION_IDS.decline, { type: "decline" });
      await watched.alpha.wait((projection) => item(projection, INTERACTION_IDS.decline).secretStatus === "declined");
      assert.equal((await metadata(INTERACTION_IDS.save)).accepted, 1);
      assert.equal((await metadata(INTERACTION_IDS.decline)).accepted, 1);
      assert.equal(
        (await fixture.request("/t3/fixture/interactions/fail-once", "POST", { targetId: INTERACTION_IDS.save }))
          .status,
        400,
      );
      const malformed = await fetch(fixture.url + "/t3/fixture/interactions/fail-once", {
        method: "POST",
        body: DUMMY_SECRET,
      });
      assert.equal(malformed.status, 400);
      assert.ok(!(await malformed.text()).includes(DUMMY_SECRET));
      const unknownTarget = await fixture.request("/t3/fixture/interactions/fail-once", "POST", {
        targetId: DUMMY_SECRET,
      });
      assert.equal(unknownTarget.status, 400);
      assert.ok(!JSON.stringify(unknownTarget.body).includes(DUMMY_SECRET));
      await assert.rejects(
        bounded(rpc.call(DUMMY_SECRET, { type: DUMMY_SECRET })),
        (error: Error) => /Unavailable in local fixture/.test(error.message) && !error.message.includes(DUMMY_SECRET),
      );
      const oversized = await fetch(fixture.url + "/t3/fixture/interactions/fail-once", {
        method: "POST",
        body: "x".repeat(1025),
      });
      assert.equal(oversized.status, 413);
      for (const [tag, payload] of [
        ["orchestration.dispatchCommand", { type: "message.dispatch", threadId: "thread-alpha", text: "Generic" }],
        ["orchestration.dispatchCommand", { type: "thread.create", threadId: "new-fixture-thread" }],
        ["projects.createNew", {}],
        ["shell.execute", { command: "ignored" }],
        ["secrets.consume", { secretRef: "ignored" }],
        ["t3_thread_send", { threadId: "thread-beta", message: "Generic" }],
      ] as [string, object][])
        await assert.rejects(bounded(rpc.call(tag, payload)), /Unavailable in local fixture/);
      assert.equal((await fixture.request("/t3/api/not-supported")).status, 501);
      assert.ok((await inspect()).targets.every(({ accepted }: Json) => accepted <= 1));
      assert.ok(!fixture.logs.includes(DUMMY_SECRET), "gateway logs never contain a secret value");

      disconnect();
      await fixture.restart();
      const restarted = await connect();
      assert.equal(item(await restarted.alpha.wait(), INTERACTION_IDS.save).secretStatus, "saved");
      assert.deepEqual(request(await restarted.alpha.wait(), INTERACTION_IDS.initial).answers, { draft: edited });
      assert.equal((await metadata(INTERACTION_IDS.initial)).attempts, 3);
      disconnect();
      await fixture.reset();
      assert.equal(fixture.t3Port, t3Port);
      const reset = await connect();
      const resetAlpha = await kept(reset.alpha);
      assert.deepEqual(
        seeded(resetAlpha),
        seeded(alpha),
        "reset restores the exact seed including timestamps and pending records",
      );
      assert.ok(
        (await inspect()).targets.every(
          ({ attempts, accepted, failOnce }: Json) => attempts === 0 && accepted === 0 && !failOnce,
        ),
      );
      await bounded(
        rpc.call("orchestration.dispatchCommand", {
          commandId: "fixture-dismiss",
          type: "thread.user-input.dismiss",
          threadId: "thread-alpha",
          requestId: INTERACTION_IDS.multi,
        }),
      );
      const dismissed = await reset.alpha.wait(
        (projection) => request(projection, INTERACTION_IDS.multi).status === "resolved",
      );
      assert.equal(item(dismissed, INTERACTION_IDS.multi).status, "cancelled");
      assert.equal(item(dismissed, INTERACTION_IDS.multi).questionAnswer, undefined);
      assert.ok(
        !dismissed.turnItems.some((item: Json) => item.messageId === `async-answer:${INTERACTION_IDS.multi}`),
        "dismissal does not send a synthetic answer",
      );
    } finally {
      disconnect();
      await fixture.close();
    }
    await assert.rejects(access(fixture.root), { code: "ENOENT" });
    assert.throws(() => process.kill(pid!, 0), { code: "ESRCH" });
    assert.throws(() => process.kill(fixture.gatewayPid!, 0), { code: "ESRCH" });
    await assert.rejects(fetch(fixture.url, { signal: AbortSignal.timeout(1000) }));
    await assert.rejects(fetch(`http://127.0.0.1:${t3Port}/api/projects`, { signal: AbortSignal.timeout(1000) }));
  },
);

test(
  "Executor scenario drives real gateway account completion, restart/reset and all-listener cleanup",
  { timeout: 30000 },
  async () => {
    const fixture = await createFixture({ scenario: "executor" });
    const executorUrl = fixture.executorUrl,
      t3Port = fixture.t3Port;
    const raw = async (route: string, method = "GET", body?: unknown) => {
      const response = await fetch(executorUrl + route, {
        method,
        signal: AbortSignal.timeout(5000),
        headers: { authorization: `Bearer ${EXECUTOR_FIXTURE_TOKEN}`, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() };
    };
    try {
      assert.equal((await fetch(executorUrl + "/api/organizations/fixture/apps")).status, 401);
      assert.equal(
        (
          await fetch(executorUrl + "/api/organizations/fixture/apps", {
            headers: { authorization: "Bearer wrong-fixture-token" },
          })
        ).status,
        401,
      );
      const initial = await fixture.request("/api/executor");
      assert.equal(initial.status, 200);
      assert.equal(initial.body.backend, "self-hosted");
      assert.deepEqual(
        initial.body.connections.map(({ id, status }: Json) => ({ id, status })),
        [
          { id: EXECUTOR_FIXTURE_IDS.service, status: "needs-connection" },
          { id: EXECUTOR_FIXTURE_IDS.single, status: "needs-connection" },
          { id: EXECUTOR_FIXTURE_IDS.ready, status: "ready" },
        ],
      );
      assert.doesNotMatch(JSON.stringify(initial.body), /fixture-only|credentialsFingerprint|access_token/);
      const catalog = await fixture.request("/api/executor/catalog?search=generic");
      assert.deepEqual(
        catalog.body.entries.map(({ id }: Json) => id),
        [EXECUTOR_FIXTURE_IDS.catalog],
      );
      const input = { entry: EXECUTOR_FIXTURE_IDS.catalog, name: "Installed sample" };
      await raw("/fixture/executor/fail-once", "POST", { operation: "install" });
      assert.equal((await fixture.request("/api/executor/install", "POST", input)).status, 502);
      const installed = await fixture.request("/api/executor/install", "POST", input);
      assert.equal(installed.status, 200);
      assert.equal(installed.body.app.name, "Installed sample");
      assert.equal(installed.body.app.status, "needs-connection");
      assert.equal((await raw("/fixture/executor")).body.installs, 1);

      const app = EXECUTOR_FIXTURE_IDS.service;
      const launch = await fixture.request(`/api/executor/apps/${app}/connections`, "POST", {
        scope: "user",
        requirement: "service",
      });
      assert.equal(launch.status, 200);
      assert.equal(launch.body.status, "pending");
      const connection = launch.body;
      assert.equal(connection.backend, "self-hosted");
      assert.equal((await fetch(connection.url)).status, 200);
      assert.match(await (await fetch(connection.url)).text(), /Finish sample sign-in/);
      assert.equal(
        (await fixture.request(`/api/executor/connections/${connection.id}?backend=self-hosted`)).body.status,
        "pending",
        "opening the page does not connect",
      );
      const resolved = await fixture.request("/api/executor/resolve-link", "POST", { url: connection.url });
      assert.equal(resolved.body.kind, "connection");
      assert.equal(resolved.body.connection.id, connection.id);
      assert.equal(
        (await fixture.request("/api/executor/resolve-link", "POST", { url: `${executorUrl}/org/fixture/apps/${app}` }))
          .body.app.id,
        app,
      );
      const complete = await fetch(connection.url + "/complete", { method: "POST", redirect: "manual" });
      assert.equal(complete.status, 303);
      assert.equal(
        (await fixture.request(`/api/executor/connections/${connection.id}?backend=self-hosted`)).body.status,
        "completed",
      );
      const connected = (await fixture.request(`/api/executor/apps/${app}`)).body.app;
      assert.equal(connected.status, "connected");
      assert.deepEqual(
        connected.requirements[0].accounts.map(({ linked, signIn }: Json) => ({ linked, signIn })),
        [{ linked: true, signIn: "saved" }],
      );
      const accountId = connected.requirements[0].accounts[0].id;
      const unlinked = await fixture.request(`/api/executor/apps/${app}/accounts`, "POST", {
        scope: "user",
        requirement: "service",
        account: accountId,
        linked: false,
      });
      assert.equal(unlinked.body.app.status, "needs-connection");
      assert.equal(unlinked.body.app.requirements[0].accounts[0].linked, false);
      assert.equal(
        (
          await fixture.request(`/api/executor/apps/${app}/accounts`, "POST", {
            scope: "user",
            requirement: "service",
            account: accountId,
            linked: true,
          })
        ).body.app.status,
        "connected",
      );
      const one = EXECUTOR_FIXTURE_IDS.single;
      for (const account of ["acct_single_personal", "acct_single_work"])
        assert.equal(
          (
            await fixture.request(`/api/executor/apps/${one}/accounts`, "POST", {
              scope: "app",
              requirement: "service",
              account,
              linked: true,
            })
          ).status,
          200,
        );
      assert.deepEqual(
        (await fixture.request(`/api/executor/apps/${one}`)).body.app.requirements[0].accounts.map(
          ({ id, linked }: Json) => ({ id, linked }),
        ),
        [
          { id: "acct_single_personal", linked: false },
          { id: "acct_single_work", linked: true },
        ],
      );
      for (const [action, status] of [
        ["cancel", "cancelled"],
        ["expire", "expired"],
      ]) {
        const sample = (
          await fixture.request(`/api/executor/apps/${app}/connections`, "POST", {
            scope: "user",
            requirement: "service",
          })
        ).body;
        assert.equal((await fetch(sample.url + "/" + action, { method: "POST", redirect: "manual" })).status, 303);
        assert.equal((await fixture.request(`/api/executor/connections/${sample.id}`)).body.status, status);
        assert.equal(
          (await fixture.request(`/api/executor/apps/${app}`)).body.app.status,
          "connected",
          "a cancelled new connection must preserve the saved account",
        );
      }
      const rpc = new T3Client({ baseUrl: fixture.url + "/t3", token: "fixture-only" });
      try {
        await bounded(rpc.connect());
        const watched = watchThread(rpc, "thread-alpha");
        const projection = await watched.wait();
        assert.match(projection.turnItems.at(-1).text, /Connect Generic Service/);
        assert.ok(projection.turnItems.at(-1).text.includes(`${executorUrl}/org/fixture/connections/con_fixture_seed`));
        watched.stream.cancel();
      } finally {
        rpc.close();
      }
      const previousPid = fixture.gatewayPid;
      await fixture.restart();
      assert.notEqual(fixture.gatewayPid, previousPid);
      assert.equal(fixture.executorUrl, executorUrl);
      assert.equal((await fixture.request(`/api/executor/apps/${app}`)).body.app.status, "connected");
      assert.equal((await fixture.request("/api/executor")).body.connections.length, 4);
      await fixture.reset();
      assert.equal(fixture.executorUrl, executorUrl);
      assert.equal(fixture.t3Port, t3Port);
      assert.equal((await fixture.request(`/api/executor/apps/${app}`)).body.app.status, "needs-connection");
      assert.equal((await fixture.request("/api/executor")).body.connections.length, 3);
      assert.equal((await fixture.request(`/api/executor/connections/${connection.id}`)).status, 404);
      assert.deepEqual((await raw("/fixture/executor")).body, {
        fixtureOnly: true,
        installs: 0,
        links: 0,
        launches: 0,
        completions: 0,
        apps: 4,
        accounts: 2,
        connections: [{ id: "con_fixture_seed", status: "pending" }],
      });
    } finally {
      await fixture.close();
    }
    await assert.rejects(access(fixture.root), { code: "ENOENT" });
    await assert.rejects(fetch(fixture.url, { signal: AbortSignal.timeout(1000) }));
    await assert.rejects(fetch(executorUrl!, { signal: AbortSignal.timeout(1000) }));
    await assert.rejects(fetch(`http://127.0.0.1:${t3Port}/api/projects`, { signal: AbortSignal.timeout(1000) }));
  },
);

test(
  "Executor CLI startup failure closes its fake listeners and preserves occupied-port owner",
  { timeout: 15000 },
  async () => {
    const server = http.createServer((_req, res) => res.end("existing owner"));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const child = spawn(
        process.execPath,
        [
          fileURLToPath(new URL("./fixture.mts", import.meta.url)),
          "--scenario",
          "executor",
          "--port",
          String((server.address() as AddressInfo).port),
        ],
        { stdio: ["ignore", "pipe", "pipe"] },
      );
      let output = "";
      child.stdout.on("data", (chunk) => {
        output += chunk;
      });
      child.stderr.on("data", (chunk) => {
        output += chunk;
      });
      const timer = setTimeout(() => child.kill("SIGKILL"), 10000);
      try {
        const [code, signal] = await once(child, "exit");
        assert.equal(code, 1, output);
        assert.equal(signal, null);
      } finally {
        clearTimeout(timer);
      }
      assert.match(output, /EADDRINUSE|Gateway exited/);
      assert.equal(await (await fetch(url)).text(), "existing owner");
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  },
);

test(
  "inbox lifecycle reconciles across socket reloads and never changes Bot visibility",
  { timeout: 30000 },
  async () => {
    const fixture = await createFixture();
    let rpc: T3Client | undefined;
    const connect = async () => {
      const c = new T3Client({ baseUrl: fixture.url + "/t3", token: "fixture-only" });
      await bounded(c.connect());
      return c;
    };
    try {
      rpc = await connect();
      const id = "thread-beta";
      await bounded(rpc.dispatch({ type: "thread.settle", threadId: id }));
      rpc.close();
      rpc = await connect();
      const read = async () => (await bounded(rpc!.call("orchestration.getThreadProjection", { threadId: id }))).thread;
      assert.equal((await read()).settledOverride, "settled");
      await bounded(rpc.dispatch({ type: "thread.unsettle", threadId: id, reason: "user" }));
      assert.equal((await read()).settledOverride, "active");
      const snoozedUntil = new Date(Date.now() + 3600000).toISOString();
      await bounded(rpc.dispatch({ type: "thread.snooze", threadId: id, snoozedUntil }));
      assert.equal((await read()).snoozedUntil, snoozedUntil);
      await bounded(rpc.dispatch({ type: "thread.unsnooze", threadId: id, reason: "user" }));
      await bounded(rpc.dispatch({ type: "thread.auto-settle.set", threadId: id, enabled: false }));
      assert.ok((await read()).autoSettleDisabledAt);
      await bounded(rpc.dispatch({ type: "thread.archive", threadId: id }));
      assert.equal((await bounded(rpc.call("orchestration.getArchivedShellSnapshot"))).threads[0].id, id);
      assert.equal(
        (await fixture.request("/api/bots")).body.bots.find((bot: Json) => bot.slug === "beta").hidden,
        false,
      );
      await bounded(rpc.dispatch({ type: "thread.unarchive", threadId: id }));
      assert.equal((await read()).archivedAt, null);
      await assert.rejects(
        bounded(rpc.dispatch({ type: "message.dispatch", threadId: id, text: "Must never run" })),
        /Unavailable in local fixture/,
      );
    } finally {
      rpc?.close();
      await fixture.close();
    }
  },
);

test(
  "scoped gateway HTTP, RPC and assets use only the requested machine; missing scope fails closed",
  { timeout: 30000 },
  async () => {
    const fixture = await createFixture();
    let peer, remote;
    try {
      peer = await startFakeT3(fixture.root, 0, { environmentId: "fixture-peer" });
      await writeFile(path.join(fixture.root, "peer-token"), "peer-only", { mode: 0o600 });
      await writeFile(
        path.join(fixture.root, "environments.json"),
        JSON.stringify({
          "fixture-peer": {
            baseUrl: `http://127.0.0.1:${peer.port}`,
            tokenFile: path.join(fixture.root, "peer-token"),
          },
        }),
        { mode: 0o600 },
      );
      await fixture.restart();
      const prefix = fixture.url + "/t3/environments/fixture-peer";
      const discovery = await (await fetch(prefix + "/.well-known/t3/environment")).json();
      assert.equal(discovery.environmentId, "fixture-peer");
      const denied = await fetch(fixture.url + "/t3/environments/not-authorized/.well-known/t3/environment");
      assert.equal(denied.status, 403);
      assert.match((await denied.json()).error, /scoped gateway access/);
      remote = new T3Client({ baseUrl: prefix, token: "fixture-only" });
      await bounded(remote.connect());
      await bounded(remote.dispatch({ type: "thread.settle", threadId: "thread-beta" }));
      assert.equal(
        (await bounded(remote.call("orchestration.getThreadProjection", { threadId: "thread-beta" }))).thread
          .settledOverride,
        "settled",
      );
      const local = new T3Client({ baseUrl: fixture.url + "/t3", token: "fixture-only" });
      try {
        await bounded(local.connect());
        assert.equal(
          (await bounded(local.call("orchestration.getThreadProjection", { threadId: "thread-beta" }))).thread
            .settledOverride,
          null,
        );
      } finally {
        local.close();
      }
      const asset = await bounded(
        remote.call("assets.createUrl", { resource: { _tag: "attachment", attachmentId: "sample-file" } }),
      );
      const response = await fetch(prefix + asset.relativeUrl);
      assert.equal(response.status, 200);
      assert.match(await response.text(), /Generic attachment/);
      const link = await fetch(fixture.url + "/api/thread-link?environmentId=fixture-peer&threadId=thread-beta", {
        redirect: "manual",
      });
      assert.equal(link.headers.get("location"), "/?environment=fixture-peer&thread=thread-beta");
    } finally {
      remote?.close();
      await peer?.close();
      await fixture.close();
    }
  },
);

test("scripted message receipts stay idempotent and running work requires Stop", { timeout: 15000 }, async () => {
  const fixture = await createFixture();
  let rpc: T3Client | undefined;
  try {
    rpc = new T3Client({ baseUrl: fixture.url + "/t3", token: "fixture-only" });
    await rpc.connect();
    const command = {
      commandId: "fixture-message-command",
      type: "message.dispatch",
      threadId: "thread-beta",
      messageId: "fixture-message",
      text: "Generic scripted running work",
      attachments: [],
    };
    const receipt = await rpc.dispatch(command);
    assert.deepEqual(await rpc.dispatch(command), receipt);
    const read = () => rpc!.call("orchestration.getThreadProjection", { threadId: "thread-beta" });
    const running = await read();
    assert.equal(running.runs.length, 1);
    assert.equal(running.runs[0].status, "running");
    assert.equal(running.turnItems.filter((item: Json) => item.messageId === "fixture-message").length, 1);
    await rpc.dispatch({
      type: "thread.stop",
      commandId: "fixture-stop-command",
      threadId: "thread-beta",
      stopDelegatedTasks: true,
    });
    const stopped = await read();
    assert.equal(stopped.thread.activeRunId, null);
    assert.equal(stopped.runs[0].status, "interrupted");
  } finally {
    rpc?.close();
    await fixture.close();
  }
});

test(
  "Library fixture supplies real signed resources and rejects missing files and unknown owners",
  { timeout: 30000 },
  async () => {
    const fixture = await createFixture({ scenario: "library" });
    const rpc = new T3Client({ baseUrl: `${fixture.url}/t3`, token: "fixture-only" });
    try {
      await bounded(rpc.connect());
      const bots = (await fixture.request("/api/bots")).body.bots;
      const bot = bots.find((bot: Json) => bot.slug === "beta");
      const listing = await bounded(
        rpc.call("projects.listEntries", { cwd: bot.workspaceRoot, directoryPath: "library" }),
      );
      assert.deepEqual(
        listing.entries.map((entry: Json) => entry.path),
        [
          "library/counter.html",
          "library/sample.csv",
          "library/photo.svg",
          "library/bars.svg",
          "library/notes.txt",
          "library/report.pdf",
          "library/budget.xlsx",
          "library/memo.docx",
          "library/audio.wav",
        ],
      );
      const signed = await bounded(
        rpc.call("assets.createUrl", {
          resource: { _tag: "workspace-file", threadId: bot.mainThreadId, path: "library/counter.html" },
        }),
      );
      const response = await fetch(fixture.url + "/t3" + signed.relativeUrl);
      assert.equal(response.status, 200);
      assert.match(await response.text(), /window.count=0/);
      for (const [name, mime] of [
        ["notes.txt", "text/plain"],
        ["audio.wav", "audio/wav"],
        ["sample.csv", "text/csv"],
      ]) {
        const resource = { threadId: bot.mainThreadId, path: "library/" + name };
        await assert.rejects(
          bounded(rpc.call("assets.createUrl", { resource: { ...resource, _tag: "workspace-file" } })),
          /Only browser documents and images/,
        );
        const download = name !== "audio.wav";
        const signed = await bounded(
          rpc.call("assets.createUrl", {
            resource: { ...resource, _tag: "media-file", ...(download ? { disposition: "attachment" } : {}) },
          }),
        );
        const url = fixture.url + "/t3" + signed.relativeUrl;
        const opened = await fetch(url);
        assert.equal(opened.status, 200);
        assert.equal(opened.headers.get("content-type"), mime);
        const bytes = Buffer.from(await opened.arrayBuffer());
        if (name === "audio.wav") {
          assert.equal(bytes.toString("ascii", 0, 4), "RIFF");
          const range = await fetch(url, { headers: { Range: "bytes=0-43" } });
          assert.equal(range.status, 206);
          assert.equal((await range.arrayBuffer()).byteLength, 44);
        } else assert.match(bytes.toString(), name === "notes.txt" ? /Generic/ : /name,value/);
        assert.equal((await fetch(url.replace("fixture%2Bread%2F", "wrong"))).status, 403);
      }
      // The PDF sample the file viewer draws with pdf.js.
      const pdf = await bounded(
        rpc.call("assets.createUrl", {
          resource: { _tag: "workspace-file", threadId: bot.mainThreadId, path: "library/report.pdf" },
        }),
      );
      const pdfResponse = await fetch(fixture.url + "/t3" + pdf.relativeUrl);
      assert.equal(pdfResponse.headers.get("content-type"), "application/pdf");
      assert.match(
        Buffer.from(await pdfResponse.arrayBuffer()).toString("latin1"),
        /^%PDF-1\.4[\s\S]*\/Count 2[\s\S]*%%EOF\n$/,
      );
      // The Office samples: T3 only signs them for download, which is the route the viewer reads them through.
      for (const [name, mime, part] of [
        ["budget.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "xl/workbook.xml"],
        ["memo.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "word/document.xml"],
      ]) {
        const resource = { threadId: bot.mainThreadId, path: "library/" + name };
        await assert.rejects(
          bounded(rpc.call("assets.createUrl", { resource: { ...resource, _tag: "workspace-file" } })),
          /Only browser documents and images/,
        );
        const office = await bounded(
          rpc.call("assets.createUrl", { resource: { ...resource, _tag: "media-file", disposition: "attachment" } }),
        );
        const opened = await fetch(fixture.url + "/t3" + office.relativeUrl);
        assert.equal(opened.headers.get("content-type"), mime);
        const bytes = Buffer.from(await opened.arrayBuffer());
        assert.equal(bytes.toString("latin1", 0, 4), "PK\x03\x04");
        for (const entry of ["[Content_Types].xml", "_rels/.rels", part]) assert.ok(bytes.includes(entry), entry);
      }
      // The chat image sample: a Bot-posted workspace image the image viewer opens.
      const bars = await bounded(
        rpc.call("assets.createUrl", {
          resource: { _tag: "workspace-file", threadId: bot.mainThreadId, path: "library/bars.svg" },
        }),
      );
      assert.equal((await fetch(fixture.url + "/t3" + bars.relativeUrl)).headers.get("content-type"), "image/svg+xml");
      assert.equal((await fetch(fixture.url + "/t3/fixture/library/missing.html")).status, 404);
      await assert.rejects(
        bounded(
          rpc.call("assets.createUrl", {
            resource: { _tag: "workspace-file", threadId: "unknown", path: "library/counter.html" },
          }),
        ),
        /Unknown fixture thread/,
      );
      assert.deepEqual(
        (await bounded(rpc.call("projects.listEntries", { cwd: "/unknown", directoryPath: "library" }))).entries,
        [],
      );
    } finally {
      rpc.close();
      await fixture.close();
    }
  },
);

test(
  "repeatable Vault values survive real gateway restart and invalid arrays do not overwrite them",
  { timeout: 30000, skip: process.platform !== "darwin" },
  async () => {
    const fixture = await createFixture();
    try {
      const login = await fixture.request("/api/vault", "POST", {
        type: "login",
        websites: ["first.invalid", "second.invalid"],
        username: "generic",
        password: "fixture-only-value",
      });
      assert.equal(login.status, 200);
      assert.deepEqual(login.body.websites, ["https://first.invalid", "https://second.invalid"]);
      const contact = await fixture.request("/api/vault", "POST", {
        type: "contact",
        emails: ["first@example.invalid", "second@example.invalid"],
        phones: ["111", "222"],
      });
      assert.equal(contact.status, 200);
      await fixture.restart();
      assert.deepEqual((await fixture.request("/api/vault/" + login.body.id)).body.websites, login.body.websites);
      const changed = await fixture.request("/api/vault/" + contact.body.id, "PUT", {
        emails: ["second@example.invalid", "first@example.invalid"],
        phones: ["222"],
      });
      assert.equal(changed.status, 200);
      assert.equal(changed.body.email, "second@example.invalid");
      assert.equal((await fixture.request("/api/vault/" + login.body.id, "PUT", { websites: [null] })).status, 400);
      assert.deepEqual((await fixture.request("/api/vault/" + login.body.id)).body.websites, login.body.websites);
      const raw = await readFile(path.join(fixture.root, "vault", "vault.enc"), "utf8");
      for (const value of ["fixture-only-value", "first@example.invalid", "second.invalid"])
        assert.equal(raw.includes(value), false);
      await fixture.restart();
      assert.deepEqual((await fixture.request("/api/vault/" + contact.body.id)).body.emails, [
        "second@example.invalid",
        "first@example.invalid",
      ]);
    } finally {
      await fixture.close();
    }
  },
);
