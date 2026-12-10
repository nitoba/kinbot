import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, realpathSync } from "node:fs";
import { access, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  ADOPT_REPO,
  createFixture,
  FIXTURE_ISOLATION,
  FIXTURE_ISOLATION_NOTE,
  gatewayInvocation,
  macSandboxProfile,
  smokeFixture,
} from "./fixture.mts";
import { FIXTURE_PAIRING_CODE, startFakeT3, type FixtureLink } from "./fixture-t3.mts";
import { BOT_MAP_LAST_DAY, BOT_MAP_SECTIONS } from "./fixture-bot-map.mts";
import { whatsNewVersions, writeWhatsNewVariant } from "./fixture-whats-new.mts"; // (#200)
import {
  APPROVAL_OPTIONS,
  DUMMY_SECRET,
  INITIAL_ANSWER,
  INTERACTION_IDS,
  MCP_DUMMY_SECRET,
  MCP_SIGN_IN_URL,
  SECRET_FIELDS,
  fixtureReleases,
} from "./fixture-scenarios.mts";
import { appKeysDir } from "../server/app-keys.mts";
import { T3Client } from "../server/t3rpc.mts";
import { EXECUTOR_FIXTURE_IDS, EXECUTOR_FIXTURE_TOKEN } from "./fixture-executor.mts";

// Projections, inspection bodies, bundles and RPC results are untyped JSON from the fixture
// servers and the real gateway; the assertions below check their shape.
type Json = any;

// (#116) a bot's Edit rules keep the Write and Edit tools out of its own and the other bots' `.git` (the gateway runs git there).
// (#101) And the Read tool out of the bots' tool config and history, which hold their bearers.
const gitDenied = (root: string, slug: string) => [
  `Edit(/${path.join(root, "bots", slug, ".git")}/**)`,
  `Edit(/${path.join(root, "bots")}/*/.git/**)`,
  ...[".mcp.json", ".codex/config.toml", ".pi/mcp.json"].map((name) => `Read(/${path.join(root, "bots")}/*/${name})`),
  `Read(/${path.join(root, "bots")}/*/.git/**)`,
  // (#116) And a T3 worktree's `.git`, which a bot could rewrite to claim another worktree.
  `Edit(/${path.join(root, "home", ".t3", "worktrees")}/**/.git)`,
  `Edit(/${path.join(root, "home", ".t3", "worktrees")}/**/.git/**)`,
];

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
      const call = async (
        route: string,
        { method = "GET", body, cookie }: { method?: string; body?: unknown; cookie?: string } = {},
      ) => {
        const response = await fetch(fixture.url + route, {
          method,
          signal: AbortSignal.timeout(5000),
          headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        return {
          status: response.status,
          body: await response.text(),
          cookie: response.headers.get("set-cookie")?.split(";")[0],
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

const bounded = <T,>(promise: Promise<T>) =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Fixture test RPC timed out")), 5000);
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });

function watchThread(rpc: T3Client, threadId: string) {
  let latest: Json;
  const waiting = new Set<() => void>();
  const stream = rpc.stream("orchestration.subscribeThread", { threadId }, (event) => {
    assert.equal(event.kind, "snapshot");
    latest = event.projection;
    for (const check of waiting) check();
  });
  return {
    stream,
    wait(predicate: (projection: Json) => boolean = () => true) {
      return new Promise<Json>((resolve, reject) => {
        const timer = setTimeout(() => {
          waiting.delete(check);
          reject(new Error("Fixture snapshot timed out"));
        }, 5000);
        const check = () => {
          if (latest && predicate(latest)) {
            clearTimeout(timer);
            waiting.delete(check);
            resolve(latest);
          }
        };
        waiting.add(check);
        check();
      });
    },
  };
}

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
    const pid = fixture.gatewayPid;
    const t3Port = fixture.t3Port;
    try {
      const watched = await connect();
      const alpha = await watched.alpha.wait();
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
      const resetAlpha = await reset.alpha.wait();
      assert.deepEqual(resetAlpha, alpha, "reset restores the exact seed including timestamps and pending records");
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

test("latest-t3 scenario serves T3 0.1.6–0.1.10 shapes through the real gateway", { timeout: 30000 }, async () => {
  const fixture = await createFixture({ scenario: "latest-t3" });
  const rpc = new T3Client({ baseUrl: fixture.url + "/t3", token: "fixture-only" });
  const first = (tag: string, payload: unknown) =>
    new Promise<Json>((resolve) => {
      const handle = rpc.stream(tag, payload, (value) => {
        handle.cancel();
        resolve(value);
      });
    });
  try {
    await rpc.connect();
    const { capabilities } = (await rpc.call("server.getConfig")).environment;
    assert.equal(capabilities.threadForceStop, true);
    assert.equal(capabilities.freshContext, true);
    assert.equal(capabilities.scheduledTaskThreadModes, true);
    const { tasks, timeZone } = await first("scheduledTasks.subscribe", {});
    assert.equal(timeZone, Intl.DateTimeFormat().resolvedOptions().timeZone, "the zone its fixed-time routines run on");
    assert.deepEqual(
      tasks.map((task: Json) => task.threadMode),
      ["continue", "continue"],
    );
    assert.deepEqual(
      tasks.map((task: Json) => task.schedule.type),
      ["once", "fixed_time"],
    );
    assert.match(tasks[1].blockedByPolicy, /Example Org/);
    const shell = (await first("orchestration.subscribeShell", {})).snapshot;
    assert.ok(shell.projects.find((p: Json) => p.id === "project-gamma").archivedAt);
    const signIn = (await rpc.call("orchestration.getThreadProjection", { threadId: "thread-alpha" })).turnItems.find(
      (item: Json) => item.id === "fixture-secret-signin",
    );
    assert.deepEqual(
      [signIn.type, signIn.secretStatus, signIn.url],
      ["secret_request", "pending", "https://example.com/settings/tokens"],
    );
    assert.equal(shell.threads.find((t: Json) => t.id === "thread-alpha-child").pendingRuntimeRequest.kind, "command");
    await assert.rejects(
      rpc.dispatch({
        type: "runtime-request.respond",
        threadId: "thread-alpha",
        requestId: "fixture-child-approval",
        decision: "accept",
      }),
      /child thread/,
    );
    await rpc.dispatch({
      type: "runtime-request.respond",
      threadId: "thread-alpha-child",
      requestId: "fixture-child-approval",
      decision: "accept",
    });
    assert.deepEqual(
      await rpc.call("orchestration.forceStopThread", { threadId: "thread-beta", runId: "fixture-run-stuck" }),
      { outcome: "killed", sharedWithThreadIds: [] },
    );
    assert.deepEqual(
      shell.threads.find((t: Json) => t.id === "thread-alpha").pullRequests.map((pr: Json) => pr.number),
      [2, 10, 11, 21, 22, 23, 24],
    );
    const pr = (number: number) => ({
      projectId: "project-alpha",
      host: "github.com",
      repository: "example/generic",
      number,
    });
    assert.equal(
      (await rpc.call("pullRequests.detail", pr(2))).state,
      "merged",
      "stale open snapshot, merged upstream",
    );
    assert.equal((await rpc.call("pullRequests.detail", pr(22))).isDraft, true);
    assert.deepEqual(
      (await rpc.call("pullRequests.checks", pr(23))).checks.map((c: Json) => c.status),
      ["success", "failure"],
    );
    assert.equal((await rpc.call("pullRequests.detail", pr(24))).state, "open");
    assert.equal((await rpc.call("pullRequests.detail", pr(24))).state, "merged", "#24 merges after its first read");
    await rpc.call("projects.mutate", {
      type: "project.update",
      commandId: "unarchive",
      projectId: "project-gamma",
      archived: false,
    });
    const once = tasks[0];
    await rpc.call("scheduledTasks.upsert", {
      ...once,
      requireExisting: true,
      commandId: "fresh-routine",
      threadMode: "fresh_session",
    });
    await rpc.call("scheduledTasks.upsert", {
      ...once,
      threadMode: undefined,
      requireExisting: true,
      commandId: "keep-mode",
    });
    await rpc.dispatch({
      type: "message.dispatch",
      commandId: "fresh-send",
      threadId: "thread-alpha",
      messageId: "fresh-send",
      text: "Start over",
      attachments: [],
      freshContext: true,
    });
    const sent = (await rpc.call("orchestration.getThreadProjection", { threadId: "thread-alpha" })).turnItems
      .filter((item: Json) => item.freshContext === true)
      .map((item: Json) => item.messageId);
    assert.deepEqual(sent, ["fixture-fresh-routine-run", "fresh-send"]);
    const inspect = await (await fetch(`http://127.0.0.1:${fixture.t3Port}/fixture/interactions`)).json();
    assert.equal(inspect.tasks[0].threadMode, "fresh_session");
    assert.equal(inspect.request, "resolved");
    assert.equal(inspect.decision, "accept");
    assert.equal(inspect.run, "interrupted");
    assert.equal(inspect.gammaArchived, false);
  } finally {
    rpc.close();
    await fixture.close();
  }
});

test(
  "avatars scenario draws in side chats of an empty, archived job and never touches the main thread",
  { timeout: 60000 },
  async () => {
    const fixture = await createFixture({ scenario: "avatars" });
    const rpc = new T3Client({ baseUrl: fixture.url + "/t3", token: "fixture-only" });
    const actor = { createdBy: "user", creationSource: "web" };
    const replies = async (threadId: string, count: number) => {
      for (let i = 0; i < 60; i++) {
        const found = (await rpc.call("orchestration.getThreadProjection", { threadId })).turnItems.filter(
          (item: Json) => item.type === "assistant_message",
        );
        if (found.length >= count) return found;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      throw new Error(`no reply ${count} in ${threadId}`);
    };
    try {
      await rpc.connect();
      const config = await rpc.call("server.getConfig");
      assert.equal(config.environment.capabilities.sideChats, true);
      assert.ok(
        config.providers.some(
          (provider: Json) =>
            provider.driver === "codex" && provider.models.some((model: Json) => model.slug === "gpt-6-luna"),
        ),
        "a fast model to draw with",
      );
      const bots = (await (await fetch(fixture.url + "/api/bots")).json()).bots;
      assert.ok(bots.filter((bot: Json) => bot.shape.startsWith("object:")).length >= 12);
      assert.equal(bots.find((bot: Json) => bot.slug === "bean").avatarDefinition.name, "Bean");
      assert.deepEqual(
        ["ink", "paper", "neon", "plum"].map((slug) => bots.find((bot: Json) => bot.slug === slug).color),
        ["#15131c", "#fbf9f2", "#39ff14", "#5b2a86"],
        "custom colours come back as stored",
      );
      const main = (await rpc.call("orchestration.getThreadProjection", { threadId: "thread-cat" })).turnItems.length;
      const fast = { instanceId: "codex", model: "gpt-6-luna", options: [{ id: "serviceTier", value: "priority" }] };
      await rpc.dispatch({
        type: "thread.create",
        ...actor,
        threadId: "job",
        projectId: "project-cat",
        title: "Avatar drawing job",
        modelSelection: fast,
        runtimeMode: "auto",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      await rpc.dispatch({ type: "thread.archive", threadId: "job" });
      let shell: Json;
      const stream = rpc.stream("orchestration.subscribeShell", {}, (item: Json) => {
        if (item.kind === "snapshot") shell = item.snapshot;
      });
      await new Promise((resolve) => setTimeout(resolve, 200));
      stream.cancel();
      assert.equal(
        shell.threads.some((thread: Json) => thread.id === "job"),
        false,
        "the job is archived, out of every list",
      );
      await rpc.dispatch({
        type: "thread.fork",
        ...actor,
        sourceThreadId: "job",
        targetThreadId: "drawing",
        sourcePoint: { type: "latest_stable" },
        sideChat: true,
        title: "Avatar drawing: a broken acorn",
      });
      assert.equal(
        (await rpc.call("orchestration.getThreadProjection", { threadId: "drawing" })).turnItems.length,
        0,
        "none of the Bot conversation",
      );
      await rpc.dispatch({
        type: "message.dispatch",
        threadId: "drawing",
        messageId: "drawing-1",
        text: "Draw one object avatar: a broken acorn.",
        ...actor,
      });
      const [first] = await replies("drawing", 1);
      assert.match(first.text, /"path":""/, "a broken drawing first");
      await rpc.dispatch({
        type: "message.dispatch",
        threadId: "drawing",
        messageId: "drawing-2",
        text: "That avatar didn't validate: body.path: path is empty",
        ...actor,
      });
      const [, fixed] = await replies("drawing", 2);
      assert.match(fixed.text, /"name": "Acorn"/, "and a valid one once asked to fix it");
      const inspect = await (await fetch(`http://127.0.0.1:${fixture.t3Port}/fixture/interactions`)).json();
      assert.deepEqual(
        inspect.calls.find((call: Json) => call.type === "message.dispatch").model,
        fast,
        "the option runs on the job model",
      );
      assert.equal(
        (await rpc.call("orchestration.getThreadProjection", { threadId: "thread-cat" })).turnItems.length,
        main,
      );
      await rpc.dispatch({ type: "thread.delete", threadId: "job" });
      await assert.rejects(
        rpc.call("orchestration.getThreadProjection", { threadId: "drawing" }),
        /Unknown fixture thread/,
        "deleting the job takes its options",
      );
    } finally {
      rpc.close();
      await fixture.close();
    }
  },
);

test("latest-t3 transcribes dictation audio carried by the real gateway", { timeout: 30000 }, async () => {
  const fixture = await createFixture({ scenario: "latest-t3" });
  const rpc = new T3Client({ baseUrl: fixture.url + "/t3", token: "fixture-only" });
  try {
    await rpc.connect();
    assert.equal((await rpc.call("server.getConfig")).environment.capabilities.voiceTranscription, true);
    const voice = (path: string, init: RequestInit = {}) =>
      fetch(fixture.url + "/t3/api/voice/" + path, {
        ...init,
        headers: {
          origin: fixture.url,
          "content-type": "application/octet-stream",
          ...(init.headers as Record<string, string>),
        },
      });
    const status = await (await voice("status")).json();
    assert.equal(status.supported, true);
    assert.equal(status.state, "ready");
    assert.deepEqual(status.languages, ["en", "es"]);
    // Two minutes of audio, larger than any JSON body the gateway itself accepts.
    const options = Buffer.from(
      JSON.stringify({
        speechLanguage: "es",
        speechTranslateToEnglish: false,
        speechCustomWords: [],
        speechRemoveFillerWords: true,
        speechSilenceFiltering: true,
      }),
    );
    const pcm = Buffer.from(new Float32Array(16000 * 120).fill(0.1).buffer);
    const head = Buffer.alloc(4);
    head.writeUInt32LE(options.length);
    const res = await voice("transcribe", { method: "POST", body: Buffer.concat([head, options, pcm]) });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { text: "Fixture transcript: 120.0 seconds in es" });
    const bad = await voice("transcribe", { method: "POST", body: Buffer.concat([head, options, pcm.subarray(0, 6)]) });
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).reason, "invalid_audio");
  } finally {
    rpc.close();
    await fixture.close();
  }
});

test(
  "usage stats: off and unasked by default, with an exact preview from the real gateway",
  { timeout: 30000 },
  async () => {
    const fixture = await createFixture();
    try {
      const status = (await fixture.request("/api/telemetry")).body;
      assert.deepEqual(
        {
          enabled: status.enabled,
          asked: status.asked,
          choice: status.choice,
          blockedBy: status.blockedBy,
          lastSentAt: status.lastSentAt,
        },
        { enabled: false, asked: false, choice: null, blockedBy: null, lastSentAt: null },
      );
      const preview = (await fixture.request("/api/telemetry/preview")).body;
      assert.equal(preview.installId, status.installId);
      // The basic fixture's fake T3 reports no version and no provider turns, like T3 Code before 0.1.5: no token section.
      assert.deepEqual(
        { ...preview, installId: "x", kinbot: "x", node: "x", os: "x", arch: "x" },
        {
          schema: 1,
          installId: "x",
          kinbot: "x",
          t3code: null,
          node: "x",
          os: "x",
          arch: "x",
          bots: "2-5",
          routines: "0",
          features: { projects: false, autoUpdate: false, freshSessionRoutines: false },
        },
      );
      assert.equal((await fixture.request("/api/telemetry", "PUT", { enabled: "yes" })).status, 400);
      assert.equal((await fixture.request("/api/telemetry", "PUT", { enabled: true })).body.enabled, true);
      const reset = (await fixture.request("/api/telemetry/reset-id", "POST", {})).body;
      assert.notEqual(reset.installId, status.installId);
      // Saved across restarts.
      await fixture.restart();
      assert.deepEqual(
        [
          (await fixture.request("/api/telemetry")).body.enabled,
          (await fixture.request("/api/telemetry")).body.installId,
        ],
        [true, reset.installId],
      );
    } finally {
      await fixture.close();
    }
  },
);

test("usage stats count Bot token usage per model from T3 provider turns (latest-t3)", { timeout: 30000 }, async () => {
  const fixture = await createFixture({ scenario: "latest-t3" });
  try {
    const preview = (await fixture.request("/api/telemetry/preview")).body;
    assert.equal(preview.t3code, "0.1.8-nightly.20261106.4275");
    assert.equal(preview.routines, "2-5");
    assert.deepEqual(preview.tokens, {
      // Two turns in Alpha's main thread and one in its child, with the models T3 reported.
      "fixture-opus": {
        turns: 3,
        inputTokens: 15400,
        cachedInputTokens: 11500,
        cacheCreationTokens: 500,
        outputTokens: 1040,
      },
      // Beta's turn names no model, so its run's selected model is used.
      "fixture-idle": { turns: 1, inputTokens: 500, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 50 },
    });
    assert.doesNotMatch(JSON.stringify(preview), /Alpha|Beta|Gamma|Generic|thread-|project-|\/bots\//);
  } finally {
    await fixture.close();
  }
});

test(
  "Settings › Usage routes count Bot turns into a 0600 ledger of numbers, and never send transcript paths (latest-t3)",
  { timeout: 30000 },
  async () => {
    const fixture = await createFixture({ scenario: "latest-t3" });
    try {
      // Both routes take GET only and only 7 or 30 days. (The login gate in front of every /api route is
      // covered where a password is set; this fixture runs the open dev setup.)
      for (const route of ["/api/usage/bots?days=7", "/api/usage/accounts?days=7"])
        assert.equal((await fixture.request(route, "POST", {})).status, 405, `${route} POST`);
      assert.equal((await fixture.request("/api/usage/bots?days=9")).status, 400);
      assert.equal((await fetch(fixture.url + "/api/usage/bots?days=7")).headers.get("cache-control"), "no-store");
      const bots = await fixture.request("/api/usage/bots?days=7");
      assert.equal(bots.status, 200);
      assert.equal(bots.body.days.length, 7);
      const byBot = (slug: string) => bots.body.rows.filter((row: Json) => row.bot === slug);
      // Alpha's main thread (two turns) and its child (one) count for Alpha; Beta's turn uses its run's model.
      assert.deepEqual(
        byBot("alpha").map((row: Json) => [row.model, row.turns, row.input, row.cached, row.cacheWrite, row.output]),
        [["fixture-opus", 3, 3400, 11500, 500, 1040]],
      );
      assert.deepEqual(
        byBot("beta").map((row: Json) => [row.model, row.turns, row.output]),
        [["fixture-idle", 1, 50]],
      );
      // Read again: the same turns replace their entries rather than counting twice.
      assert.deepEqual(
        (await fixture.request("/api/usage/bots?days=30")).body.rows
          .filter((row: Json) => row.bot === "alpha")
          .map((row: Json) => row.turns),
        [3],
      );
      const ledgerFile = path.join(fixture.root, "bots", ".botapp", "usage", "ledger.json");
      const ledger = await readFile(ledgerFile, "utf8");
      if (process.platform !== "win32") assert.equal((await stat(ledgerFile)).mode & 0o777, 0o600);
      assert.deepEqual(Object.keys(JSON.parse(ledger)).sort(), ["entries", "since", "version"]);
      assert.doesNotMatch(ledger, /Generic|Alpha|Beta|prompt|text|\/bots\//, "counts only, no messages or paths");
      const accounts = await fixture.request("/api/usage/accounts?days=30");
      assert.equal(accounts.status, 200);
      assert.deepEqual(
        accounts.body.accounts.map((a: Json) => [
          a.account,
          a.input + a.cached + a.cacheWrite + a.output,
          a.unpricedRecords,
        ]),
        [
          ["Claude", 1360000, 0],
          ["Claude (work)", 328000, 2],
          ["codex", 6000, 0],
        ],
      );
      assert.doesNotMatch(JSON.stringify(accounts.body), /sourcePath|projects|sessions|fixture-user|elsewhere/);
      const asked = (await fixture.request("/t3/fixture/interactions")).body.calls.filter(
        (call: Json) => call.tag === "server.getUsageSummary",
      );
      assert.equal(asked.length, 1);
      assert.match(asked[0].sinceDay, /^\d{4}-\d{2}-\d{2}$/);
    } finally {
      await fixture.close();
    }
  },
);

test(
  "a T3 project in a git repo becomes a Bot in place, keeps git status clean, and turns back without losing anything",
  { timeout: 60000 },
  async () => {
    const fixture = await createFixture({ scenario: "adopt" });
    try {
      const repo = path.join(fixture.root, ADOPT_REPO);
      const gitEnv = {
        PATH: process.env.PATH,
        HOME: path.join(fixture.root, "home"),
        GIT_CONFIG_NOSYSTEM: "1",
        XDG_CONFIG_HOME: path.join(fixture.root, "home", ".config"),
      };
      const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", env: gitEnv });
      const status = () => git("status", "--porcelain", "--untracked-files=all");
      const read = (file: string) => readFile(path.join(repo, file), "utf8");
      const before = {
        status: status(),
        head: git("rev-parse", "HEAD"),
        exclude: await read(".git/info/exclude"),
        claude: await read("CLAUDE.md"),
        agents: await read("AGENTS.md"),
        gitignore: await read(".gitignore"),
      };
      assert.equal(before.status, "");

      const listed = await fixture.request("/api/adoptable-projects");
      assert.equal(listed.status, 200);
      assert.deepEqual(
        listed.body.projects.map((p: Json) => [p.id, p.workspaceRoot, p.git, p.environmentId]),
        [["project-app", repo, true, "local"]],
        "only the plain project, not the Bots",
      );

      const worktree = await fixture.request("/api/bots/adopt", "POST", {
        projectId: "project-app",
        threadId: "thread-app-wt",
        name: "App Keeper",
      });
      assert.equal(worktree.status, 400, "a thread in another worktree would never read the Bot's files");
      assert.match(worktree.body.error, /separate worktree/);
      assert.equal(status(), "", "a refused adoption leaves nothing behind");
      const adopted = await fixture.request("/api/bots/adopt", "POST", {
        projectId: "project-app",
        threadId: "thread-app-1",
        name: "App Keeper",
        shape: "sphere",
        color: "teal",
      });
      assert.equal(adopted.status, 200, JSON.stringify(adopted.body));
      assert.equal(adopted.body.slug, "app-keeper");
      assert.equal(adopted.body.adopted, true);
      assert.equal(adopted.body.workspaceRoot, repo);
      assert.equal(adopted.body.projectId, "project-app");
      assert.equal(
        adopted.body.mainThreadId,
        "thread-app-1",
        "the picked thread, history included, is the main conversation",
      );
      assert.equal(adopted.body.environmentId, "local");

      // Instructions in the files each provider reads, the repo's own files untouched, git clean.
      const claudeLocal = await read("CLAUDE.local.md");
      assert.match(claudeLocal, /You are \*\*App Keeper\*\*/);
      assert.match(claudeLocal, /`\.bot\/memory\/MEMORY\.md`/);
      const override = await read("AGENTS.override.md");
      assert.match(override, /You are \*\*App Keeper\*\*/);
      assert.match(override, /Run the sample tests before pushing\./, "Codex's override carries the repo's AGENTS.md");
      assert.equal(JSON.parse(await read(".bot/bot.json")).name, "App Keeper");
      assert.match(await read(".bot/memory/MEMORY.md"), /App Keeper memory/);
      assert.ok(JSON.parse(await read(".mcp.json")).mcpServers.bot.url.endsWith("/mcp/bot"));
      const bridgeConfig = JSON.parse(await read(".bot/mcp.json"));
      assert.equal(
        bridgeConfig.mcpServers.bot.headers.Authorization,
        JSON.parse(await read(".mcp.json")).mcpServers.bot.headers.Authorization,
        "the Antigravity bridge's copy has the Bot's own servers",
      );
      assert.equal(JSON.parse(await read(".claude/settings.local.json")).enableAllProjectMcpServers, true);
      assert.equal(JSON.parse(await read(".claude/settings.local.json")).sandbox, undefined); // Isolation is off, so no sandbox settings
      // (#111) The owner's own sessions in their project read this file too, so their ai-memory is left as it is.
      assert.equal(JSON.parse(await read(".claude/settings.local.json")).disableAllHooks, undefined);
      assert.equal(JSON.parse(await read(".claude/settings.local.json")).deniedMcpServers, undefined);
      assert.match(await read(".codex/config.toml"), /\[mcp_servers\.bot\]/);
      assert.match(
        await read(".git/info/exclude"),
        /# kinbot:app-keeper:start[^\n]*\n\/\.bot\/\n\/CLAUDE\.local\.md\n\/AGENTS\.override\.md\n/,
      );
      assert.equal(await read("CLAUDE.md"), before.claude);
      assert.equal(await read("AGENTS.md"), before.agents);
      assert.equal(await read(".gitignore"), before.gitignore);
      assert.equal(status(), "", "git status stays clean");
      assert.equal(git("rev-parse", "HEAD"), before.head);
      const registry = JSON.parse(await readFile(path.join(fixture.root, "bots", ".botapp", "adopted.json"), "utf8"));
      assert.deepEqual(
        registry.bots.map((b: Json) => [b.slug, b.path, b.environmentId, b.projectId]),
        [["app-keeper", repo, "local", "project-app"]],
      );

      // Discovery, memory and the T3 project, which keeps its own name.
      const bot = (await fixture.request("/api/bots")).body.bots.find((b: Json) => b.slug === "app-keeper");
      assert.equal(bot.workspaceRoot, repo);
      const memory = await fixture.request("/api/memory?slug=app-keeper");
      assert.equal(memory.body.bot.path, ".bot/memory/MEMORY.md");
      assert.match(memory.body.bot.text, /App Keeper memory/);
      const saved = await fixture.request("/api/memory", "PUT", {
        slug: "app-keeper",
        scope: "bot",
        text: "# App Keeper memory\n\n- The sample app ships on Fridays.\n",
        expectedRevision: memory.body.bot.revision,
      });
      assert.equal(saved.status, 200);
      for (let i = 0; i < 50 && !(await read("CLAUDE.local.md")).includes("ships on Fridays"); i++)
        await new Promise((r) => setTimeout(r, 200));
      assert.match(await read("CLAUDE.local.md"), /ships on Fridays/, "memory reaches the instructions");
      assert.match(await read("AGENTS.override.md"), /ships on Fridays/);
      // Standing instructions: kept in .bot/, copied into both managed blocks right away, repo untouched.
      const instructions = await fixture.request("/api/instructions?slug=app-keeper");
      assert.equal(instructions.status, 200, JSON.stringify(instructions.body));
      assert.equal(instructions.body.path, ".bot/INSTRUCTIONS.md");
      assert.equal(instructions.body.text, "");
      const savedInstructions = await fixture.request("/api/instructions", "PUT", {
        slug: "app-keeper",
        text: "## What this Bot does\n- Keep the sample app green.\n",
        expectedRevision: instructions.body.revision,
      });
      assert.equal(savedInstructions.status, 200, JSON.stringify(savedInstructions.body));
      assert.equal(await read(".bot/INSTRUCTIONS.md"), "## What this Bot does\n- Keep the sample app green.\n");
      for (const file of ["CLAUDE.local.md", "AGENTS.override.md"]) {
        assert.match(
          await read(file),
          /## Standing instructions[\s\S]*Keep the sample app green\.\n[\s\S]*<!-- bot:managed:end -->/,
          file,
        );
      }
      assert.equal(
        (
          await fixture.request("/api/instructions", "PUT", {
            slug: "app-keeper",
            text: "stale",
            expectedRevision: instructions.body.revision,
          })
        ).status,
        409,
      );
      assert.equal(await read("AGENTS.md"), before.agents);
      assert.equal(status(), "", "git status stays clean");
      const t3projects = (await fixture.request("/t3/api/projects")).body.projects;
      assert.equal(t3projects.find((p: Json) => p.id === "project-app").title, "Sample App");
      assert.equal(status(), "");
      assert.deepEqual((await fixture.request("/api/adoptable-projects")).body.projects, []);
      assert.equal(
        (await fixture.request("/api/bots/adopt", "POST", { projectId: "project-app", name: "Again" })).status,
        409,
      );
      assert.equal(
        (await fixture.request("/api/bots/app-keeper", "DELETE")).status,
        409,
        "deleting never trashes the project",
      );

      // Turn back into a plain project.
      const released = await fixture.request("/api/bots/app-keeper/release", "POST", {});
      assert.equal(released.status, 200, JSON.stringify(released.body));
      assert.ok(!released.body.bots.some((b: Json) => b.slug === "app-keeper"));
      for (const gone of [".bot", "CLAUDE.local.md", "AGENTS.override.md", ".mcp.json", ".claude", ".codex", ".pi"])
        assert.equal(existsSync(path.join(repo, gone)), false, gone);
      assert.equal(await read(".git/info/exclude"), before.exclude);
      assert.equal(status(), "");
      assert.equal(git("rev-parse", "HEAD"), before.head);
      assert.equal(await read("CLAUDE.md"), before.claude);
      assert.equal(await read("AGENTS.md"), before.agents);
      const archive = released.body.archive;
      assert.ok(archive.startsWith(path.join(fixture.root, "bots", ".botapp", "adopted-archive", "app-keeper-")));
      assert.match(await readFile(path.join(archive, "memory", "MEMORY.md"), "utf8"), /ships on Fridays/);
      assert.ok(existsSync(path.join(archive, "library")));
      assert.equal(existsSync(path.join(archive, "mcp.json")), false, "the archive keeps no bearer");
      assert.deepEqual(
        JSON.parse(await readFile(path.join(fixture.root, "bots", ".botapp", "adopted.json"), "utf8")).bots,
        [],
      );
      const projectsAfter = (await fixture.request("/t3/api/projects")).body.projects;
      assert.equal(projectsAfter.find((p: Json) => p.id === "project-app").title, "Sample App", "the T3 project stays");
      assert.ok(
        !(await readFile(path.join(fixture.root, "codex", "config.toml"), "utf8").catch(() => "")).includes(repo),
        "Codex trust adoption added is taken back",
      );

      // Again, with a new main conversation instead of an existing thread.
      const fresh = await fixture.request("/api/bots/adopt", "POST", {
        projectId: "project-app",
        threadId: null,
        name: "App Keeper",
        shape: "sphere",
        color: "teal",
      });
      assert.equal(fresh.status, 200, JSON.stringify(fresh.body));
      assert.ok(
        fresh.body.mainThreadId && !["thread-app-1", "thread-app-2"].includes(fresh.body.mainThreadId),
        "a new main thread",
      );
      assert.equal(status(), "");
      assert.equal((await fixture.request(`/api/bots/${fresh.body.slug}/release`, "POST", {})).status, 200);
      assert.equal(status(), "");
      assert.equal(await read(".git/info/exclude"), before.exclude);
    } finally {
      await fixture.close();
    }
  },
);

test(
  "linked machines: discovered from T3, remote threads read and messaged in the app, one offline alert per outage, pairing for a direct route",
  { timeout: 60000 },
  async () => {
    const scratch = await mkdtemp(path.join(tmpdir(), "bot-peer-"));
    const peer = await startFakeT3(scratch, 0, { environmentId: "fixture-peer" });
    const links: FixtureLink[] = [
      {
        environmentId: "fixture-peer",
        label: "Fixture laptop",
        urls: [`http://127.0.0.1:${peer.port}`],
        status: "reachable",
        threads: [
          {
            threadId: "remote-1",
            title: "Remote sample work",
            status: "running",
            messages: [
              { type: "user_message", text: "Fix the generic sample" },
              { type: "assistant_message", text: "Working on the **generic sample**." },
            ],
          },
          {
            threadId: "remote-long",
            title: "Long sample work",
            status: "idle",
            messages: Array.from({ length: 8 }, (_, i) => ({
              type: i % 2 ? ("assistant_message" as const) : ("user_message" as const),
              text: `Step ${i + 1}`,
            })),
          },
        ],
        tasks: [{ parentThreadId: "thread-alpha", threadId: "remote-1", title: "Remote sample work" }],
      },
    ];
    const fixture = await createFixture({ links });
    let rpc: T3Client | undefined;
    const until = async (what: string, check: () => Promise<boolean>, ms = 15000) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        if (await check()) return;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      assert.fail(`timed out waiting for ${what}\n${fixture.logs}`);
    };
    const alphaMessages = async () =>
      (await bounded(rpc!.call("orchestration.getThreadProjection", { threadId: "thread-alpha" }))).turnItems
        .filter((item: Json) => item.type === "user_message" && item.text.startsWith("From Kinbot:"))
        .map((item: Json) => item.text);
    try {
      rpc = new T3Client({ baseUrl: `http://127.0.0.1:${fixture.t3Port}`, token: "fixture-only" });
      await bounded(rpc.connect());
      // Discovery through the local T3, no routes file: this machine first, the linked one with its versions.
      const { machines, linksSupported } = (await fixture.request("/api/machines?fresh=1")).body;
      assert.equal(linksSupported, true);
      assert.deepEqual(
        machines.map((m: Json) => [m.environmentId, m.local, m.status, m.route]),
        [
          ["fixture-only", true, "online", "local"],
          ["fixture-peer", false, "online", "linked"],
        ],
      );
      assert.equal(machines[1].t3Version, "fixture");
      assert.equal(machines[1].laptop, true);
      // Remote threads open inside the app, and read and send through T3's forwarded tools.
      const link = await fetch(fixture.url + "/api/thread-link?environmentId=fixture-peer&threadId=remote-1", {
        redirect: "manual",
      });
      assert.equal(link.headers.get("location"), "/?environment=fixture-peer&thread=remote-1");
      const read = (await fixture.request("/api/machines/fixture-peer/threads/remote-1")).body.read;
      assert.equal(read.thread.title, "Remote sample work");
      assert.deepEqual(
        read.items.map((item: Json) => item.text),
        ["Fix the generic sample", "Working on the **generic sample**."],
      );
      // A thread opens at its newest messages: newer T3 reads backward within its size budget; older ones (lenient or strict) read forward.
      const longRead = async () =>
        (await fixture.request("/api/machines/fixture-peer/threads/remote-long")).body.read.items.map(
          (item: Json) => item.text,
        );
      const allSteps = Array.from({ length: 8 }, (_, i) => `Step ${i + 1}`);
      assert.deepEqual(await longRead(), allSteps);
      links[0].readBudget = 3;
      assert.deepEqual(await longRead(), ["Step 6", "Step 7", "Step 8"]);
      assert.deepEqual(
        (await fixture.request("/api/machines/fixture-peer/threads/remote-long?after=5")).body.read.items.map(
          (item: Json) => item.text,
        ),
        ["Step 7", "Step 8"],
      );
      delete links[0].readBudget;
      links[0].strictArgs = true;
      assert.deepEqual(await longRead(), allSteps);
      delete links[0].strictArgs;
      assert.equal(
        (
          await fixture.request("/api/machines/fixture-peer/threads/remote-1/messages", "POST", {
            text: "A generic follow-up",
          })
        ).status,
        200,
      );
      assert.equal(links[0].threads[0].messages.at(-1)!.text, "A generic follow-up");
      assert.equal((await fixture.request("/api/machines/elsewhere/threads/remote-1")).status, 404);
      // The machine goes quiet with the Bot's task running there: one message to Alpha, then one when it's back.
      links[0].status = "unreachable";
      await until("the offline alert", async () => (await alphaMessages()).length === 1);
      const [alert] = await alphaMessages();
      assert.match(
        alert,
        /^From Kinbot: Fixture laptop went to sleep with this thread running:\n- \[Remote sample work\]\(t3-thread:\/\/v2\/fixture-peer\/remote-1\)/,
      );
      const away = await fixture.request("/api/machines/fixture-peer/threads/remote-1");
      assert.equal(away.status, 503);
      assert.match(away.body.error, /Fixture laptop isn't reachable right now \(it's asleep\)/);
      await new Promise((resolve) => setTimeout(resolve, 3000));
      assert.equal((await alphaMessages()).length, 1, "no repeat while it stays away");
      links[0].status = "reachable";
      await until("the back-online message", async () => (await alphaMessages()).length === 2);
      assert.match((await alphaMessages())[1], /^From Kinbot: Fixture laptop is back online/);
      // Pairing swaps a code for a direct route: live T3 traffic and files then go straight to that machine.
      assert.equal((await fixture.request("/api/machines/fixture-peer/pair", "POST", { code: "WRONG" })).status, 502);
      assert.equal(
        (await fixture.request("/api/machines/fixture-peer/pair", "POST", { code: FIXTURE_PAIRING_CODE })).status,
        200,
      );
      assert.equal((await fixture.request("/api/machines?fresh=1")).body.machines[1].route, "direct");
      assert.equal(
        (await (await fetch(fixture.url + "/t3/environments/fixture-peer/.well-known/t3/environment")).json())
          .environmentId,
        "fixture-peer",
      );
      const asset = await fetch(fixture.url + "/t3/environments/fixture-peer/fixture/attachments/sample-image");
      assert.equal(asset.headers.get("content-type"), "image/svg+xml");
      // Where coding work runs reaches every Bot's instructions.
      assert.equal(
        (
          await fixture.request("/api/settings", "PUT", {
            codingWork: {
              preferred: { environmentId: "fixture-peer", label: "Fixture laptop" },
              fallback: { environmentId: "local", label: "This machine" },
            },
          })
        ).status,
        200,
      );
      const agents = await readFile(path.join(fixture.root, "bots/alpha/AGENTS.md"), "utf8");
      assert.match(
        agents,
        /## Where coding work runs\n- Coding work .* runs on \*\*Fixture laptop\*\* \(environmentId `fixture-peer`\)/,
      );
      assert.equal(
        (await fixture.request("/api/settings", "PUT", { codingWork: { preferred: { environmentId: "../x" } } }))
          .status,
        400,
      );
    } finally {
      rpc?.close();
      await fixture.close();
      await peer.close();
      await rm(scratch, { recursive: true, force: true });
    }
  },
);

test(
  "release-notes scenario: the real gateway passes on the offered and the running release notes, and the update notice",
  { timeout: 30000 },
  async () => {
    const fixture = await createFixture({ scenario: "release-notes" });
    try {
      const { status, body } = await fixture.request("/api/system");
      assert.equal(status, 200);
      const { next } = fixtureReleases(body.version);
      assert.equal(body.updateAvailable, true);
      assert.equal(body.latest.version, next);
      assert.match(
        body.latest.notes,
        new RegExp(`^\\*\\*v${next.replace(/\./g, "\\.")}\\*\\* · 9 changes from 4 contributors`),
      );
      assert.match(body.latest.notes, /<summary>Full changelog<\/summary>/);
      assert.equal(body.current.version, body.version);
      assert.match(body.current.notes, /^## What's Changed\n\* Landing: show the GitHub star count by @RokaSwK/);
      assert.deepEqual([body.notice.kind, body.notice.version], ["updated", body.version]);
      assert.equal(body.runtime, process.versions.bun ? "bun" : "node");
      assert.equal(body.runtimeNote, null);
    } finally {
      await fixture.close();
    }
  },
);

// What's new after an update (issue #200) on the real gateway: the baseline a first start sets, the versions since the one seen
// (files, a release body, English only), the rules of the saved "seen" version, and a file that changes between two requests.
test(
  "whats-new scenario: the real gateway lists the versions since the one seen and keeps the seen version forward only",
  { timeout: 40000 },
  async () => {
    const fixture = await createFixture({ scenario: "whats-new" });
    try {
      const system = (await fixture.request("/api/system")).body;
      const v = whatsNewVersions(system.version);
      const settings = (await fixture.request("/api/settings")).body;
      assert.equal(settings.whatsNewSeen, v.seen, "the scenario starts a few versions behind");

      const all = (await fixture.request(`/api/whats-new?since=${v.seen}`)).body;
      assert.equal(all.current, system.version);
      assert.deepEqual(
        all.versions.map((x: any) => [x.version, x.important, x.file !== null, x.notes !== null]),
        [
          [system.version, true, true, false],
          [v.previous, false, false, true],
          [v.fixes, false, true, false],
          [v.english, false, true, false],
        ],
        "a file, GitHub's release body, a file of only fixes, a file in English only",
      );
      assert.equal(all.versions[0].file.items.length, 5);
      assert.equal(all.versions[0].file.moreFixes, 12);
      assert.match(all.versions[1].notes, /^## What's Changed\n\* Landing: show the GitHub star count/);
      assert.equal(all.more, false);
      assert.deepEqual(
        (await fixture.request("/api/whats-new")).body.versions.map((x: any) => x.version),
        [system.version],
        "without ?since only the running one",
      );

      // The seen version: forward only, never newer than the running Kinbot, and it is the same on every device (it is in the settings).
      assert.equal(
        (await fixture.request("/api/settings", "PUT", { whatsNewSeen: system.version })).body.whatsNewSeen,
        system.version,
      );
      assert.equal(
        (await fixture.request("/api/settings", "PUT", { whatsNewSeen: v.seen })).body.whatsNewSeen,
        system.version,
        "never back",
      );
      assert.equal((await fixture.request("/api/settings", "PUT", { whatsNewSeen: "99.0.0" })).status, 400);
      assert.equal((await fixture.request("/api/settings", "PUT", { whatsNewSeen: "soon" })).status, 400);
      assert.equal((await fixture.request("/api/settings")).body.whatsNewSeen, system.version);

      // Every state of the boards is a file away: the next request sees it.
      await writeWhatsNewVariant(fixture.root, system.version, "fixes-only");
      const fixesOnly = (await fixture.request(`/api/whats-new?since=${v.seen}`)).body.versions[0];
      assert.deepEqual(
        [fixesOnly.important, fixesOnly.file.items.length, fixesOnly.file.fixes.length > 0],
        [false, 0, true],
      );
      await writeWhatsNewVariant(fixture.root, system.version, "no-notes");
      const none = (await fixture.request(`/api/whats-new?since=${v.seen}`)).body.versions[0];
      assert.deepEqual([none.file, none.notes, none.important], [null, null, false]);
      await assert.rejects(writeWhatsNewVariant(fixture.root, system.version, "nope"), /Variant must be one of/);
    } finally {
      await fixture.close();
    }
  },
);

test("a settings.json that can't be read shows the notes instead of hiding them", { timeout: 30000 }, async () => {
  const fixture = await createFixture({ scenario: "basic" });
  try {
    const file = path.join(fixture.root, "bots", ".botapp", "settings.json");
    await writeFile(file, "{ broken");
    assert.match((await fixture.request("/api/settings")).body.whatsNewSeen, /^\d+\.\d+\.\d+$/);
    assert.equal(await readFile(file, "utf8"), "{ broken", "and the file is left alone");
  } finally {
    await fixture.close();
  }
});

test(
  "a first start sets the What's new baseline and shows nothing: the running version is already seen",
  { timeout: 30000 },
  async () => {
    const fixture = await createFixture({ scenario: "basic" });
    try {
      const running = (await fixture.request("/api/system")).body.version;
      assert.equal((await fixture.request("/api/settings")).body.whatsNewSeen, running);
      assert.deepEqual(
        (await fixture.request(`/api/whats-new?since=${running}`)).body.versions.map((x: any) => x.version),
        [running],
      );
    } finally {
      await fixture.close();
    }
  },
);

// The guarded update's two faces on the real gateway: what it keeps saying about the last update, and the deep health check it answers.
test(
  "update-undone scenario: the real gateway says why the last update was undone, and answers /api/health/ready on this device only",
  { timeout: 30000 },
  async () => {
    const fixture = await createFixture({ scenario: "update-undone" });
    try {
      const { status, body } = await fixture.request("/api/system");
      assert.equal(status, 200);
      assert.deepEqual(
        [body.lastUpdate.phase, body.lastUpdate.from, body.lastUpdate.restored],
        ["rolledBack", body.version, true],
      );
      assert.match(body.lastUpdate.reason, /^v\d+\.\d+\.\d+ started, but it can't reach T3 Code/);
      assert.deepEqual(
        [body.notice.kind, body.notice.from, body.notice.reason],
        ["rolledBack", body.version, body.lastUpdate.reason],
      );

      const ready = await fetch(`${fixture.url}/api/health/ready`);
      assert.equal(ready.status, 200);
      const check = await ready.json();
      assert.equal(check.ok, true, JSON.stringify(check));
      assert.equal(check.version, body.version);
      assert.equal(check.t3.connected, true);
      assert.ok(check.bots.total >= 1 && check.bots.checked, "a Bot listed its threads");
      assert.deepEqual(check.problems, []);
      // Through a proxy (a tunnel, Tailscale Serve) it is refused: the answer names T3's version and the Bots.
      assert.equal(
        (await fetch(`${fixture.url}/api/health/ready`, { headers: { "x-forwarded-for": "203.0.113.7" } })).status,
        403,
      );
      assert.equal((await fetch(`${fixture.url}/api/health/ready`, { headers: { "cf-ray": "abc" } })).status, 403);
    } finally {
      await fixture.close();
    }
  },
);

test(
  "a helper Bot written by another Bot gets its standing instructions before its first session",
  { timeout: 30000 },
  async () => {
    const fixture = await createFixture();
    try {
      const dir = path.join(fixture.root, "bots", "helper");
      await mkdir(path.join(dir, ".bot"), { recursive: true });
      await writeFile(
        path.join(dir, ".bot", "bot.json"),
        JSON.stringify({
          name: "Helper",
          label: "Docs",
          shape: "sphere",
          color: "teal",
          createdBy: "Alpha",
          instructions: "## What this Bot does\n- Keep the docs true.\n",
          brief: "Read the docs folder.",
        }),
      );
      let agents = "";
      for (let i = 0; i < 75 && !agents.includes("Keep the docs true"); i++) {
        await new Promise((r) => setTimeout(r, 200));
        agents = await readFile(path.join(dir, "AGENTS.md"), "utf8").catch(() => "");
      }
      assert.match(agents, /<!-- bot:managed:end -->\n\n## What this Bot does\n- Keep the docs true\.\n$/);
      let meta: Json = {};
      for (let i = 0; i < 50; i++) {
        meta = JSON.parse(await readFile(path.join(dir, ".bot", "bot.json"), "utf8"));
        if (meta.instructions == null) break;
        await new Promise((r) => setTimeout(r, 200));
      }
      assert.equal(meta.instructions ?? null, null, "the seed is cleared once written");
      assert.doesNotMatch(agents, /Read the docs folder/, "the brief is a first message, not a standing instruction");
    } finally {
      await fixture.close();
    }
  },
);

test(
  "a room launches one idle thread per member in its own project, with the Bot's own runtime mode",
  { timeout: 60000 },
  async () => {
    const fixture = await createFixture({ scenario: "rooms" });
    let rpc: T3Client | undefined;
    try {
      const created = await fixture.request("/api/rooms", "POST", {
        name: "Design review",
        members: ["alpha", "beta"],
        settings: { runtimeMode: "full-access" },
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const room = created.body.room;
      assert.deepEqual(
        room.members.map((member: Json) => [member.slug, member.status, typeof member.threadId]),
        [
          ["alpha", "ready", "string"],
          ["beta", "ready", "string"],
        ],
      );
      assert.ok(
        room.members.every((member: Json) => member.runtimeMode !== "full-access"),
        "a room never raises a Bot's runtime mode",
      );
      const listed = await fixture.request("/api/rooms");
      assert.deepEqual(
        listed.body.rooms.map((entry: Json) => entry.name),
        ["Design review"],
      );
      const sent = await fixture.request(`/api/rooms/${room.id}/messages`, "POST", {
        text: "@Beta what do you think?",
      });
      assert.equal(sent.status, 202, JSON.stringify(sent.body));
      let turn: Json = null;
      for (let i = 0; i < 100 && turn?.status !== "done"; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        turn = (await fixture.request(`/api/rooms/${room.id}`)).body.room.turns[0];
      }
      assert.equal(turn.status, "done", "the addressed Bot answered");
      assert.deepEqual(
        turn.runs.map((run: Json) => [run.slug, run.status]),
        [["beta", "replied"]],
        "only the Bot that was named answers",
      );
      // Start over keeps the threads and the next message to each member opens a fresh session.
      rpc = new T3Client({ baseUrl: fixture.url + "/t3", token: "fixture-only" });
      await bounded(rpc.connect());
      const reset = await fixture.request(`/api/rooms/${room.id}/reset`, "POST", {});
      assert.equal(reset.status, 200, JSON.stringify(reset.body));
      assert.deepEqual(reset.body.room.turns, []);
      assert.deepEqual(
        reset.body.room.members.map((member: Json) => member.threadId),
        room.members.map((member: Json) => member.threadId),
        "the threads stay",
      );
      const upload = (await bounded(
        rpc.call("attachments.createUploadUrl", {
          type: "file",
          name: "notes.txt",
          mimeType: "text/plain",
          sizeBytes: 5,
        }),
      )) as Json;
      const file = { type: "file", id: upload.attachmentId, name: "notes.txt", mimeType: "text/plain", sizeBytes: 5 };
      const filesOnly = await fixture.request(`/api/rooms/${room.id}/messages`, "POST", {
        text: "",
        mentions: ["beta"],
        attachments: [file],
      });
      assert.equal(filesOnly.status, 202, JSON.stringify(filesOnly.body));
      let sentItem: Json = null;
      for (let i = 0; i < 100 && !sentItem; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        const projection = (await bounded(
          rpc.call("orchestration.getThreadProjection", { threadId: room.members[1].threadId }),
        )) as Json;
        sentItem = projection.turnItems.filter((item: Json) => item.type === "user_message").at(-1);
        if (sentItem?.text?.includes("what do you think")) sentItem = null;
      }
      assert.ok(sentItem, "the file reached the addressed Bot");
      assert.equal(sentItem.freshContext, true, "the first message after Start over opens a fresh session");
      assert.deepEqual(
        sentItem.attachments.map((attachment: Json) => attachment.name),
        ["notes.txt"],
      );
      assert.match(sentItem.text, /The user sent these files without a message/);
      const removed = await fixture.request(`/api/rooms/${room.id}`, "DELETE", {});
      assert.equal(removed.status, 200);
      assert.deepEqual((await fixture.request("/api/rooms")).body.rooms, []);
      assert.deepEqual(removed.body.threads, { deleted: 2, failed: [] }, "deleting a room deletes its member threads");
    } finally {
      rpc?.close();
      await fixture.close();
    }
  },
);

test(
  "a room follows a member run that delegated, and the line is the run its child woke",
  { timeout: 60000 },
  async () => {
    const fixture = await createFixture({ scenario: "rooms" });
    try {
      const created = await fixture.request("/api/rooms", "POST", {
        name: "Delegated review",
        members: ["alpha", "beta"],
        settings: {},
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const room = created.body.room;
      const sent = await fixture.request(`/api/rooms/${room.id}/messages`, "POST", {
        text: "@Beta delegate two checks",
      });
      assert.equal(sent.status, 202, JSON.stringify(sent.body));
      let turn: Json = null;
      for (let i = 0; i < 150 && turn?.status !== "done"; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        turn = (await fixture.request(`/api/rooms/${room.id}`)).body.room.turns[0];
      }
      assert.equal(
        turn.status,
        "done",
        `the turn closes after the wake-up run, got ${JSON.stringify(turn)}\n${fixture.logs}`,
      );
      assert.match(
        turn.runs[0].replyRunId,
        /fixture-wake-/,
        "the line is the run the delegated child woke, not the progress note",
      );
      assert.equal(turn.runs[0].status, "replied");
    } finally {
      await fixture.close();
    }
  },
);

// Rooms with discussions, end to end through the real gateway: a Bot hands a long job to a discussion
// with its own MCP bearer, the user works in it, and a Bot @mentioned from outside joins (and is taken back).
test(
  "room-discussions scenario: a Bot opens a discussion with its tools, the user follows and resolves it, an outside Bot joins with Undo, and deleting the room deletes it all",
  { timeout: 120000 },
  async () => {
    const fixture = await createFixture({ scenario: "room-discussions" });
    let rpc: T3Client | undefined;
    const until = async <T,>(
      label: string,
      read: () => Promise<T | null | undefined | false>,
      tries = 150,
    ): Promise<T> => {
      for (let i = 0; i < tries; i += 1) {
        const value = await read();
        if (value) return value;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error(`Timed out waiting for ${label}\n${fixture.logs}`);
    };
    const room = async (id: string): Promise<Json> => (await fixture.request(`/api/rooms/${id}`)).body.room;
    const channels = async (): Promise<Json[]> => (await fixture.request("/api/rooms")).body.rooms;
    const bearerOf = async (slug: string) => {
      const file = path.join(fixture.root, "bots", slug, ".mcp.json");
      await until(`${slug}'s .mcp.json`, async () => existsSync(file));
      return JSON.parse(await readFile(file, "utf8")).mcpServers.bot.headers.Authorization as string;
    };
    const tool = async (authorization: string, name: string, args: Json) => {
      const response = await fetch(fixture.url + "/mcp/bot", {
        method: "POST",
        headers: { authorization, "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      });
      assert.equal(response.status, 200);
      const { result } = (await response.json()) as Json;
      return { isError: result.isError === true, text: result.content[0].text as string };
    };
    /** The Bot is answering: its run is recorded and has no outcome yet. */
    const answering = (turns: Json[], slug: string) =>
      turns.find(
        (turn) => turn.status === "running" && turn.runs.some((run: Json) => run.slug === slug && !run.status),
      );
    try {
      rpc = new T3Client({ baseUrl: fixture.url + "/t3", token: "fixture-only" });
      await bounded(rpc.connect());
      const alpha = await bearerOf("alpha");
      const created = await fixture.request("/api/rooms", "POST", {
        name: "Design review",
        members: ["alpha", "beta"],
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const channel = created.body.room;
      assert.deepEqual(
        channel.members.map((member: Json) => member.runtimeMode),
        ["approval-required", "full-access"],
        "each member thread is at its Bot's level",
      );

      // The user sends a long job to Alpha; while Alpha answers, it hands the job to a discussion.
      assert.equal(
        (
          await fixture.request(`/api/rooms/${channel.id}/messages`, "POST", {
            text: "@Alpha long job",
            mentions: ["alpha"],
          })
        ).status,
        202,
      );
      const turn = await until("Alpha's run", async () => answering((await room(channel.id)).turns, "alpha"));
      const unknown = await fetch(fixture.url + "/mcp/bot", {
        method: "POST",
        headers: { authorization: "Bearer not-a-bearer", "content-type": "application/json" },
        body: "{}",
      });
      assert.equal(unknown.status, 401, "a bearer the gateway does not know is refused");
      const shared = await tool(
        "Bearer fixture-only" /* BOT_MCP_TOKEN, the legacy shared bearer */,
        "room_discussion_open",
        { room: "Design review", title: "Anonymous" },
      );
      assert.equal(shared.isError, true);
      assert.match(shared.text, /own workspace credentials/, "the shared bearer cannot say which Bot is asking");
      const refused = await tool(alpha, "room_discussion_open", { room: "Design review", title: "x".repeat(61) });
      assert.equal(refused.isError, true);
      assert.match(refused.text, /longer than 60/);
      const beta = await tool(await bearerOf("beta"), "room_discussion_open", {
        room: "Design review",
        title: "Not mine",
      });
      assert.match(beta.text, /not answering a message in a room/, "Beta was not addressed, so it cannot open one");
      const opened = await tool(alpha, "room_discussion_open", {
        room: "Design review",
        title: "Server update",
        with: ["Beta"],
        plan: "Upgrade, then reboot.",
      });
      assert.equal(opened.isError, false, opened.text);
      const discussionId: string = JSON.parse(opened.text).id;

      // The channel list nests it; its anchor is the reply Alpha was giving.
      let listed = await channels();
      assert.deepEqual(
        listed.map((entry) => entry.name),
        ["Design review"],
        "a discussion's room is not listed beside its channel",
      );
      const [summary] = listed[0].discussions;
      assert.deepEqual(
        [summary.id, summary.title, summary.state.state, summary.follow],
        [discussionId, "Server update", "active", "following"],
      );
      assert.deepEqual(summary.anchor, { turnId: turn.id, slug: "alpha" });
      assert.deepEqual(
        summary.members.map((member: Json) => member.slug),
        ["alpha", "beta"],
      );

      // Its threads are launched like a room's, named after it, at each Bot's own level, and it starts from what the user said.
      const child = await room(discussionId);
      assert.equal(child.name, "Design review › Server update");
      assert.equal(child.parentId, channel.id);
      assert.match(child.guidance, /Opened by Alpha from #Design review\. Plan: Upgrade, then reboot\./);
      const threadOf = async (threadId: string) =>
        ((await bounded(rpc!.call("orchestration.getThreadProjection", { threadId }))) as Json).thread;
      const alphaThread = await threadOf(child.members[0].threadId);
      assert.equal(alphaThread.title, "#Design review › Server update");
      assert.equal(alphaThread.runtimeMode, "approval-required", "Alpha's discussion thread has Alpha's level");
      assert.equal((await threadOf(child.members[1].threadId)).runtimeMode, "full-access", "and Beta's has Beta's");
      const first = await until("the discussion's first turn", async () =>
        (await room(discussionId)).turns.find((entry: Json) => entry.status === "done"),
      );
      assert.equal(first.text, "@Alpha long job", "the discussion starts with the user's own message");
      assert.deepEqual(
        first.runs.map((run: Json) => [run.slug, run.status]),
        [["alpha", "replied"]],
        "the lead answers",
      );

      // The user replies in the discussion; the channel's own turn is a separate slot.
      assert.equal(
        (
          await fixture.request(`/api/rooms/${discussionId}/messages`, "POST", {
            text: "Thanks, go on",
            mentions: ["alpha"],
          })
        ).status,
        202,
      );
      await until("the reply turn", async () =>
        (await room(discussionId)).turns.find(
          (entry: Json) => entry.text === "Thanks, go on" && entry.status === "done",
        ),
      );
      assert.equal(listed[0].discussions[0].replies, 0, "the earlier list was a snapshot");
      listed = await channels();
      assert.equal(listed[0].discussions[0].replies, 2, "two replies by the Bots in the discussion");

      // The user resolves, reopens and mutes it, through the routes.
      const patch = (body: Json) =>
        fixture.request(`/api/rooms/${channel.id}/discussions/${discussionId}`, "PATCH", body);
      const resolved = await patch({ state: "resolved", summary: "Upgrade done" });
      assert.equal(resolved.status, 200, JSON.stringify(resolved.body));
      assert.deepEqual(
        [
          resolved.body.discussion.state.state,
          resolved.body.discussion.state.by,
          resolved.body.discussion.state.summary,
        ],
        ["resolved", { kind: "user" }, "Upgrade done"],
      );
      assert.equal((await patch({ state: "active" })).body.discussion.state.state, "active");
      assert.equal((await patch({ follow: "muted" })).body.discussion.follow, "muted");
      assert.equal((await channels())[0].discussions[0].follow, "muted");
      // Alpha resolves it too, from inside its own run, with its own tool.
      assert.equal(
        (await fixture.request(`/api/rooms/${discussionId}/messages`, "POST", { text: "Wrap up", mentions: ["alpha"] }))
          .status,
        202,
      );
      await until("Alpha's run in the discussion", async () => answering((await room(discussionId)).turns, "alpha"));
      const byBot = await tool(alpha, "room_discussion_resolve", { summary: "Rebooted and checked." });
      assert.equal(byBot.isError, false, byBot.text);
      const botResolved = (await channels())[0].discussions[0].state;
      assert.deepEqual(
        [botResolved.state, botResolved.by, botResolved.summary],
        ["resolved", { kind: "bot", slug: "alpha" }, "Rebooted and checked."],
      );
      assert.equal((await patch({ state: "active" })).body.discussion.state.state, "active", "the user can reopen it");

      // Gamma, who is not in the room, is @mentioned after Alpha's long job ends: it joins, and the join can be undone.
      await until("the channel's turn", async () => (await room(channel.id)).turns[0].status === "done");
      const mention = await fixture.request(`/api/rooms/${channel.id}/messages`, "POST", {
        text: "@Gamma can you check this too?",
        mentions: ["gamma"],
      });
      assert.equal(mention.status, 202, JSON.stringify(mention.body));
      const joined = await room(channel.id);
      assert.deepEqual(
        joined.members.map((member: Json) => member.slug),
        ["alpha", "beta", "gamma"],
      );
      assert.equal(typeof joined.members[2].threadId, "string", "Gamma has a thread of its own");
      const [join] = (await channels())[0].joins;
      assert.deepEqual([join.slug, join.turnId, join.canUndo], ["gamma", mention.body.turn.id, true]);
      await until("Gamma's run", async () => answering((await room(channel.id)).turns, "gamma"));
      const undone = await fixture.request(`/api/rooms/${channel.id}/joins/${join.id}/undo`, "POST", {});
      assert.equal(undone.status, 200, JSON.stringify(undone.body));
      const after = await room(channel.id);
      assert.deepEqual(
        after.members.map((member: Json) => member.slug),
        ["alpha", "beta"],
      );
      assert.deepEqual(
        after.formerMembers.map((member: Json) => member.slug),
        ["gamma"],
      );
      const gammaRuns = (
        (await bounded(rpc.call("orchestration.getThreadProjection", { threadId: joined.members[2].threadId }))) as Json
      ).runs;
      assert.equal(gammaRuns.at(-1).status, "interrupted", "Undo stopped Gamma's run");
      assert.equal((await channels())[0].joins[0].canUndo, false);
      assert.equal(
        (await fixture.request(`/api/rooms/${channel.id}/joins/${join.id}/undo`, "POST", {})).status,
        200,
        "asking twice is the same answer",
      );

      // Deleting the channel deletes the discussion: its threads, its room and its record.
      const threadIds = [...after.members, ...after.formerMembers, ...child.members].map(
        (member: Json) => member.threadId as string,
      );
      assert.equal(new Set(threadIds).size, 5);
      const removed = await fixture.request(`/api/rooms/${channel.id}`, "DELETE", {});
      assert.equal(removed.status, 200, JSON.stringify(removed.body));
      assert.deepEqual(removed.body.threads, { deleted: 3, failed: [] });
      assert.deepEqual(await channels(), []);
      assert.equal((await fixture.request(`/api/rooms/${discussionId}`)).status, 404);
      for (const threadId of threadIds)
        await assert.rejects(
          bounded(rpc.call("orchestration.getThreadProjection", { threadId })),
          /Unknown fixture thread/,
          `thread ${threadId} is gone`,
        );
      const file = JSON.parse(
        await readFile(path.join(fixture.root, "bots", ".botapp", "room-discussions.json"), "utf8"),
      );
      assert.deepEqual([Object.keys(file.discussions), file.joins], [[], []]);
    } finally {
      rpc?.close();
      await fixture.close();
    }
  },
);

test("the gateway turns T3 auto-settle off for Bot main threads soon after it starts", { timeout: 30000 }, async () => {
  const fixture = await createFixture();
  let rpc: T3Client | undefined;
  try {
    rpc = new T3Client({ baseUrl: fixture.url + "/t3", token: "fixture-only" });
    await bounded(rpc.connect());
    const bots = (await fixture.request("/api/bots")).body.bots as Json[];
    const ids = bots.map((bot) => bot.mainThreadId).filter(Boolean) as string[];
    assert.ok(ids.length >= 3);
    const kept = async () =>
      (
        await Promise.all(
          ids.map(
            async (threadId) =>
              (await bounded(rpc!.call("orchestration.getThreadProjection", { threadId }))).thread.autoSettleDisabledAt,
          ),
        )
      ).every(Boolean);
    let done = false;
    for (let i = 0; i < 100 && !done; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      done = await kept();
    }
    assert.ok(done, "every Bot main thread has auto-settle off");
  } finally {
    rpc?.close();
    await fixture.close();
  }
});

test(
  "with Beta → Settle Bot threads on, the gateway settles quiet Bot threads in T3 and leaves the user's own alone",
  { timeout: 30000 },
  async () => {
    const fixture = await createFixture({ scenario: "adopt" });
    let rpc: T3Client | undefined;
    try {
      rpc = new T3Client({ baseUrl: fixture.url + "/t3", token: "fixture-only" });
      await bounded(rpc.connect());
      const bots = (await fixture.request("/api/bots")).body.bots as Json[];
      const ids = bots.map((bot) => bot.mainThreadId).filter(Boolean) as string[];
      assert.ok(ids.length >= 3);
      const state = async (threadId: string) =>
        (await bounded(rpc!.call("orchestration.getThreadProjection", { threadId }))).thread.settledOverride;
      await new Promise((resolve) => setTimeout(resolve, 6000));
      assert.deepEqual(
        await Promise.all(ids.map(state)),
        ids.map(() => null),
        "off by default: nothing is settled",
      );
      const saved = await fixture.request("/api/settings", "PUT", {
        beta: { projects: false, settleBotThreads: true },
      });
      assert.equal(saved.status, 200);
      assert.equal(saved.body.beta.settleBotThreads, true);
      let done = false;
      for (let i = 0; i < 50 && !done; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 200));
        done = (await Promise.all(ids.map(state))).every((s) => s === "settled");
      }
      assert.ok(
        done,
        `every Bot main thread is settled: ${JSON.stringify(await Promise.all(ids.map(state)))}\n${fixture.logs.slice(-3000)}`,
      );
      assert.equal(await state("thread-app-1"), null, "a thread in the user's own project stays active");
    } finally {
      rpc?.close();
      await fixture.close();
    }
  },
);

test("global provider configuration is left alone by default", async () => {
  const fixture = await createFixture();
  try {
    assert.equal(existsSync(path.join(fixture.root, "codex", "AGENTS.md")), false);
    assert.equal(existsSync(path.join(fixture.root, "home", ".claude", "CLAUDE.md")), false);
  } finally {
    await fixture.close();
  }
});

test(
  "chats can give permissions: the gateway keeps the block in each provider's global instructions in step with the switch",
  { timeout: 30000 },
  async () => {
    const fixture = await createFixture({ allowGlobalConfig: true });
    const codex = path.join(fixture.root, "codex", "AGENTS.md");
    const claude = path.join(fixture.root, "home", ".claude", "CLAUDE.md");
    try {
      // With global writes enabled, the default block is written at startup where the fixture's T3 providers read them (CODEX_HOME, HOME/.claude).
      assert.equal((await fixture.request("/api/settings")).body.chatPermissions, true);
      for (const file of [codex, claude])
        assert.match(
          await readFile(file, "utf8"),
          /kinbot:chat-permissions start[\s\S]*carry the user's permission[\s\S]*kinbot:chat-permissions end/,
        );
      assert.equal((await fixture.request("/api/settings", "PUT", { chatPermissions: "yes" })).status, 400);
      // Off removes the block; a file holding only the block goes away, the user's own text stays.
      await writeFile(claude, `# Mine\n\n${await readFile(claude, "utf8")}`);
      assert.equal(
        (await fixture.request("/api/settings", "PUT", { chatPermissions: false })).body.chatPermissions,
        false,
      );
      assert.equal(existsSync(codex), false);
      assert.equal(await readFile(claude, "utf8"), "# Mine\n");
      // Stays off across a restart, and on again puts it back once.
      await fixture.restart();
      assert.equal(existsSync(codex), false);
      await fixture.request("/api/settings", "PUT", { chatPermissions: true });
      assert.equal((await readFile(claude, "utf8")).split("kinbot:chat-permissions end").length, 2);
    } finally {
      await fixture.close();
    }
  },
);

// Kinbot's chats are T3 threads in the bot's project; the fake T3 keeps the commands the chat list sends.
test("chats scenario: create, tag, rename, pin, archive and delete a bot chat", { timeout: 20000 }, async () => {
  const fake = await startFakeT3("/unused", 0, { scenario: "chats" });
  const rpc = new T3Client({ baseUrl: `http://127.0.0.1:${fake.port}`, token: "fixture-only" });
  try {
    await bounded(rpc.connect());
    const archived = (await bounded(rpc.call("orchestration.getArchivedShellSnapshot", {}))) as Json;
    assert.deepEqual(
      archived.threads.map((t: Json) => [t.title, t.tags]),
      [["Black Friday TV deals", ["kinbot:chat"]]],
    );
    const dispatch = (command: Record<string, unknown>) =>
      bounded(rpc.call("orchestration.dispatchCommand", { commandId: crypto.randomUUID(), ...command }));
    await dispatch({
      type: "thread.create",
      threadId: "thread-chat-new",
      projectId: "project-alpha",
      title: "New chat",
      runtimeMode: "auto",
      modelSelection: null,
      interactionMode: "default",
      branch: null,
      worktreePath: null,
    });
    await dispatch({ type: "thread.tag.set", threadId: "thread-chat-new", tag: "kinbot:chat", tagged: true });
    await dispatch({ type: "thread.metadata.update", threadId: "thread-chat-new", title: "Backups" });
    await dispatch({ type: "thread.pin", threadId: "thread-chat-new" });
    await dispatch({ type: "thread.archive", threadId: "thread-chat-new" });
    const before = (await bounded(rpc.call("orchestration.getArchivedShellSnapshot", {}))) as Json;
    const made = before.threads.find((t: Json) => t.id === "thread-chat-new");
    assert.deepEqual(
      [made.title, made.tags, !!made.pinnedAt, !!made.archivedAt],
      ["Backups", ["kinbot:chat"], true, true],
    );
    await dispatch({ type: "thread.delete", threadId: "thread-chat-new" });
    const after = (await bounded(rpc.call("orchestration.getArchivedShellSnapshot", {}))) as Json;
    assert.equal(
      after.threads.some((t: Json) => t.id === "thread-chat-new"),
      false,
    );
  } finally {
    rpc.close();
    await fake.close();
  }
});

// The Needs you page reads these threads. An approval, a question, a failed run and a chat's approval wait.
test("needs-you scenario: four things wait on you and answering one resolves it", { timeout: 20000 }, async () => {
  const fake = await startFakeT3("/unused", 0, { scenario: "needs-you" });
  const rpc = new T3Client({ baseUrl: `http://127.0.0.1:${fake.port}`, token: "fixture-only" });
  const shell = async () => {
    let snapshot: Json;
    const stream = rpc.stream("orchestration.subscribeShell", {}, (event: Json) => {
      if (event.kind === "snapshot") snapshot = event.snapshot;
    });
    for (let i = 0; i < 40 && !snapshot; i++) await new Promise((resolve) => setTimeout(resolve, 50));
    stream.cancel();
    return snapshot.threads as Json[];
  };
  const waiting = (threads: Json[]) =>
    threads
      .filter((t) => t.pendingRuntimeRequest)
      .map((t) => [t.id, t.pendingRuntimeRequest.kind])
      .sort();
  try {
    await bounded(rpc.connect());
    const before = await shell();
    assert.deepEqual(waiting(before), [
      ["thread-alpha", "command"],
      ["thread-beta", "user_input"],
      ["thread-chat-backups", "file-change"],
    ]);
    assert.deepEqual(
      before.find((t) => t.id === "thread-chat-backups").tags,
      ["kinbot:chat"],
      "a chat's request is a chat's, in Alpha's project",
    );
    assert.equal(before.find((t) => t.id === "thread-chat-backups").projectId, "project-alpha");
    assert.equal(before.find((t) => t.id === "thread-gamma").status, "failed");
    assert.equal(before.find((t) => t.id === "thread-chat-papers").status, "running", "something is working meanwhile");
    const projection = (await bounded(
      rpc.call("orchestration.getThreadProjection", { threadId: "thread-alpha" }),
    )) as Json;
    assert.equal(projection.runtimeRequests[0].status, "pending");
    assert.match(
      projection.turnItems.find((item: Json) => item.type === "approval_request").prompt,
      /git revert a3f9c21/,
    );
    await bounded(
      rpc.call("orchestration.dispatchCommand", {
        commandId: crypto.randomUUID(),
        type: "runtime-request.respond",
        threadId: "thread-alpha",
        requestId: "request-thread-alpha",
        decision: "accept",
      }),
    );
    assert.deepEqual(waiting(await shell()), [
      ["thread-beta", "user_input"],
      ["thread-chat-backups", "file-change"],
    ]);
    const inspect = (await (await fetch(`http://127.0.0.1:${fake.port}/fixture/interactions`)).json()) as Json;
    assert.deepEqual(
      inspect.calls.map((call: Json) => call.threadId),
      ["thread-alpha"],
    );
  } finally {
    rpc.close();
    await fake.close();
  }
});

test(
  "needs-you scenario: a message to the failed chat is the retry, so the all-clear page can be reached",
  { timeout: 20000 },
  async () => {
    const fake = await startFakeT3("/unused", 0, { scenario: "needs-you" });
    const rpc = new T3Client({ baseUrl: `http://127.0.0.1:${fake.port}`, token: "fixture-only" });
    const gamma = async () => {
      let snapshot: Json;
      const stream = rpc.stream("orchestration.subscribeShell", {}, (event: Json) => {
        if (event.kind === "snapshot") snapshot = event.snapshot;
      });
      for (let i = 0; i < 40 && !snapshot; i++) await new Promise((resolve) => setTimeout(resolve, 50));
      stream.cancel();
      return (snapshot.threads as Json[]).find((t) => t.id === "thread-gamma").status;
    };
    try {
      await bounded(rpc.connect());
      assert.equal(await gamma(), "failed");
      await bounded(
        rpc.call("orchestration.dispatchCommand", {
          commandId: crypto.randomUUID(),
          type: "message.dispatch",
          threadId: "thread-gamma",
          messageId: crypto.randomUUID(),
          text: "try again please",
          createdBy: "user",
          creationSource: "web",
          attachments: [],
        }),
      );
      assert.notEqual(
        await gamma(),
        "failed",
        "the person asked it to try again: it is no longer a failure waiting on them",
      );
    } finally {
      rpc.close();
      await fake.close();
    }
  },
);

test(
  "needs-you scenario: a failed routine run is there to try again, and running the routine again finishes it",
  { timeout: 20000 },
  async () => {
    const fake = await startFakeT3("/unused", 0, { scenario: "needs-you" });
    const rpc = new T3Client({ baseUrl: `http://127.0.0.1:${fake.port}`, token: "fixture-only" });
    const status = async () => {
      let snapshot: Json;
      const stream = rpc.stream("orchestration.subscribeShell", {}, (event: Json) => {
        if (event.kind === "snapshot") snapshot = event.snapshot;
      });
      for (let i = 0; i < 40 && !snapshot; i++) await new Promise((resolve) => setTimeout(resolve, 50));
      stream.cancel();
      return (snapshot.threads as Json[]).find((t) => t.id === "thread-needs-routine").status;
    };
    try {
      await bounded(rpc.connect());
      assert.equal(await status(), "failed");
      await assert.rejects(rpc.call("scheduledTasks.runNow", { id: "nope" }), /Unknown fixture routine/);
      await bounded(rpc.call("scheduledTasks.runNow", { id: "needs-brief" }));
      assert.notEqual(await status(), "failed", "Try again ran the routine: its run is no longer a failure");
    } finally {
      rpc.close();
      await fake.close();
    }
  },
);

// The All chats page and ⌘K search these threads. Chats of three bots in every state, threads that are not chats,
// the words to look for, and the two things the page does to archived chats: reopen through the gateway, delete in T3.
test(
  "all-chats scenario: chats in every state, a search that finds them, and reopen and delete work on archived ones",
  { timeout: 60000 },
  async () => {
    const fixture = await createFixture({ scenario: "all-chats" });
    const rpc = new T3Client({ baseUrl: fixture.url + "/t3", token: "fixture-only" });
    const live = async () => {
      let snapshot: Json;
      const stream = rpc.stream("orchestration.subscribeShell", {}, (event: Json) => {
        if (event.kind === "snapshot") snapshot = event.snapshot;
      });
      for (let i = 0; i < 40 && !snapshot; i++) await new Promise((resolve) => setTimeout(resolve, 50));
      stream.cancel();
      return snapshot.threads as Json[];
    };
    const archived = async () =>
      ((await bounded(rpc.call("orchestration.getArchivedShellSnapshot", {}))) as Json).threads
        .map((t: Json) => t.id)
        .toSorted();
    const found = async (query: string) =>
      ((await bounded(rpc.call("orchestration.searchThreads", { query, limit: 50 }))) as Json).matches as Json[];
    try {
      await bounded(rpc.connect());
      const threads = await live();
      const chats = threads
        .filter((t) => t.tags?.includes("kinbot:chat"))
        .map((t) => t.id)
        .toSorted();
      assert.deepEqual(
        chats,
        [
          "thread-ac-empty",
          "thread-ac-health",
          "thread-ac-kitchen",
          "thread-ac-login",
          "thread-ac-monitor",
          "thread-ac-prod",
          "thread-ac-vps",
        ],
        "live chats; the archived ones are apart",
      );
      const by = (id: string) => threads.find((t) => t.id === id)!;
      assert.deepEqual(
        [
          by("thread-ac-vps").status,
          by("thread-ac-health").status,
          by("thread-ac-login").pendingRuntimeRequest?.kind,
          by("thread-ac-empty").latestVisibleMessage,
        ],
        ["running", "failed", "user_input", null],
        "running, failed, asking, empty",
      );
      // Shells as the real T3 sends them: no last message, `updatedAt` moved by T3's own touches; the words and their
      // time come from the gateway's previews, and an empty chat has no message time at all.
      assert.ok(
        threads.every((t) => t.latestVisibleMessage === null),
        "no shell carries its last message",
      );
      assert.deepEqual(
        [by("thread-ac-empty").latestUserMessageAt, by("thread-ac-empty").latestRunCompletedAt],
        [null, null],
        "an empty chat has no message time",
      );
      const acStamps = Object.fromEntries(
        ["thread-ac-monitor", "thread-ac-empty", "thread-alpha"].map((id) => [id, by(id).updatedAt]),
      );
      const acPreviews = (await fixture.request("/api/thread-previews", "POST", { stamps: acStamps })).body.previews;
      assert.ok(
        acPreviews["thread-ac-monitor"]?.text && acPreviews["thread-alpha"]?.text && !acPreviews["thread-ac-empty"],
        "the last words come through the gateway",
      );
      assert.ok(
        Date.parse(by("thread-alpha").updatedAt) - Date.parse(acPreviews["thread-alpha"].at) > 30 * 86_400_000,
        "updatedAt says nothing about the last message",
      );
      assert.equal(
        by("thread-ac-routine").tags.length + by("thread-ac-side").tags.length,
        0,
        "a routine and a side chat are not chats",
      );
      assert.deepEqual(await archived(), ["thread-ac-sales", "thread-ac-selfhost", "thread-ac-trip"]);

      const pool = await found("pool");
      const where = (id: string) => pool.filter((m) => m.threadId === id).length;
      assert.ok(
        where("thread-ac-prod") >= 2 && where("thread-ac-sales") === 2 && where("thread-ac-selfhost") === 1,
        "several matches in a chat, archived chats included",
      );
      assert.deepEqual(
        [where("thread-ac-routine"), where("thread-ac-side")],
        [1, 1],
        "a routine and a side chat say it too, so the page must leave them out",
      );
      assert.deepEqual(await found("kubernetes"), []);
      const files = (await bounded(
        rpc.call("projects.searchContents", { cwd: "/x", query: "pool", limit: 5 }),
      )) as Json;
      assert.deepEqual(
        files.matches.map((m: Json) => [m.path, m.lineNumber, m.lineContent.trim()]),
        [["config/database.yml", 14, "pool: 5"]],
      );

      // Reopen goes through the gateway, which sets the bot's level first; delete is T3's, for archived chats.
      assert.equal((await fixture.request("/api/bots/beta/chats/thread-ac-sales/reopen", "POST")).status, 200);
      assert.deepEqual(await archived(), ["thread-ac-selfhost", "thread-ac-trip"]);
      assert.ok(
        (await live()).some((t) => t.id === "thread-ac-sales" && !t.archivedAt),
        "the reopened chat is live again",
      );
      await bounded(
        rpc.call("orchestration.dispatchCommand", {
          commandId: crypto.randomUUID(),
          type: "thread.delete",
          threadId: "thread-ac-trip",
        }),
      );
      assert.deepEqual(await archived(), ["thread-ac-selfhost"]);
      assert.equal((await found("Floripa")).length, 0, "a deleted chat is no longer searchable");
    } finally {
      rpc.close();
      await fixture.close();
    }
  },
);

// a routine T3 sends always has its title and prompt; the Routines page reads both (`draftErrors`).
test(
  "every scenario that seeds routines gives each one a title and a prompt, as T3 does",
  { timeout: 30000 },
  async () => {
    for (const scenario of ["landing", "latest-t3", "work", "home", "routines"]) {
      const fake = await startFakeT3("/unused", 0, { scenario });
      const rpc = new T3Client({ baseUrl: `http://127.0.0.1:${fake.port}`, token: "fixture-only" });
      try {
        await bounded(rpc.connect());
        const { tasks } = await bounded(
          new Promise<Json>((resolve) => {
            const handle = rpc.stream("scheduledTasks.subscribe", {}, (value) => {
              handle.cancel();
              resolve(value);
            });
          }),
        );
        assert.ok(tasks.length > 0, `${scenario} seeds routines`);
        for (const task of tasks)
          assert.ok(
            typeof task.title === "string" && typeof task.prompt === "string" && task.prompt.trim(),
            `${scenario}: ${task.id}`,
          );
      } finally {
        rpc.close();
        await fake.close();
      }
    }
  },
);

// (#58) The same scenario's seventh routine has every run state in its history. The gateway reads T3's run records and
// timestamps: it finds the slot that passed with no run as soon as it starts (nothing asked it), the second run of one slot is
// the duplicate, and a task that says "succeeded" doesn't make a failed run a success.
test(
  "routines scenario: the gateway says ran, quiet, failed, ran twice and missed for the digest, and the missed run waits on you",
  { timeout: 60000 },
  async () => {
    const fixture = await createFixture({ scenario: "routines" });
    try {
      let health: Json = { tasks: {} };
      for (let i = 0; i < 60 && (health.tasks["routine-digest"]?.dots?.length ?? 0) < 7; i++) {
        health = (await fixture.request("/api/routine-history/health?tasks=routine-digest,routine-brief")).body;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      // Nobody opened the History tab: the gateway was watching T3 from its start.
      assert.deepEqual(
        health.tasks["routine-digest"].dots.map((dot: Json) => dot.state),
        ["quiet", "failed", "ok", "ok", "duplicated", "ok", "missed"],
      );
      assert.ok(health.tasks["routine-digest"].missed, "the missed slot is open: no run since");
      assert.ok(
        Date.now() - Date.parse(health.tasks["routine-digest"].missed) > 2 * 60_000,
        "its time passed more than the grace ago",
      );
      // A routine that ran on time has nothing missed.
      assert.equal(health.tasks["routine-brief"].missed, null);
      assert.ok(
        !health.tasks["routine-brief"].dots.some((dot: Json) => dot.state === "missed" || dot.state === "duplicated"),
      );
      const detail = (await fixture.request("/api/routine-history?task=routine-digest")).body;
      const byState = (state: string) => detail.rows.filter((row: Json) => row.state === state);
      assert.deepEqual(
        ["ok", "quiet", "failed", "missed", "duplicated"].map((state) => byState(state).length > 0),
        [true, true, true, true, true],
        "all five",
      );
      const missed = byState("missed")[0];
      assert.deepEqual(
        [missed.source, missed.threadId, missed.runId, missed.status, missed.meta.proof],
        ["reconcile", null, null, "missed", "t3"],
        "it has no conversation, and T3 said so itself",
      );
      assert.ok(!JSON.stringify(detail).includes("overnight email"), "no prompt or reply is kept");
      // The push for it went through the owner and the routine's failure alert, once, as the gateway started.
      assert.equal((fixture.logs.match(/push: missed \S+ routine-digest/g) ?? []).length, 1, fixture.logs.slice(-2000));
      assert.ok(!/push: missed \S+ routine-brief/.test(fixture.logs), "a routine that ran on time is not announced");
    } finally {
      await fixture.close();
    }
  },
);

// The Routines page's frames. Seven routines in five groups and states, and the calls its editor makes: save, Run now,
// the switch, a new routine, delete, the "when it finishes" alert and the history the gateway keeps.
test(
  "routines scenario: every group and state is seeded, and the editor's calls change the routines like T3 does",
  { timeout: 60000 },
  async () => {
    const fixture = await createFixture({ scenario: "routines" });
    const rpc = new T3Client({ baseUrl: fixture.url + "/t3", token: "fixture-only" });
    const first = (tag: string, payload: unknown) =>
      new Promise<Json>((resolve) => {
        const handle = rpc.stream(tag, payload, (value) => {
          handle.cancel();
          resolve(value);
        });
      });
    const inspect = async () =>
      (await (await fetch(`http://127.0.0.1:${fixture.t3Port}/fixture/interactions`)).json()) as Json;
    const stored = async (id: string) =>
      (await first("scheduledTasks.subscribe", {})).tasks.find((task: Json) => task.id === id) as Json;
    try {
      await bounded(rpc.connect());
      const bots = (await fixture.request("/api/bots")).body.bots as Json[];
      assert.deepEqual(bots.map((bot) => bot.name).toSorted(), ["Atlas", "Dev", "Finanças", "Pesquisa", "Saúde"]);
      const { tasks } = await first("scheduledTasks.subscribe", {});
      const by = (id: string) => tasks.find((task: Json) => task.id === id);
      assert.deepEqual(
        tasks.map((task: Json) => task.title),
        [
          "Daily brief",
          "Afternoon inbox sweep",
          "Check backups",
          "Weekly health summary",
          "Pay the bills",
          "Summarize new papers",
          "Morning digest",
        ],
      );
      assert.deepEqual(
        tasks.map((task: Json) => task.schedule.type),
        ["fixed_time", "fixed_time", "fixed_time", "fixed_time", "interval", "webhook", "fixed_time"],
        "daily, weekly, an interval and an event",
      );
      assert.deepEqual(
        tasks.map((task: Json) => task.enabled),
        [true, true, true, true, true, false, true],
        "the paper summary is paused",
      );
      assert.deepEqual(
        [by("routine-brief").threadId, by("routine-backups").threadId, by("routine-backups").threadMode],
        ["thread-alpha", null, "new_thread"],
        "one runs in the chat, one starts a thread each run",
      );
      assert.ok(Date.parse(by("routine-brief").nextRunAt) > Date.now(), "the next run is ahead of now, on this clock");
      assert.deepEqual(by("routine-papers").webhook, {
        path: "hooks/r_7f3a",
        url: "https://bot.local/hooks/r_7f3a",
        hasSecret: true,
      });

      // What each state is made of: a run going, a failed run that says why, and a run that waits for an approval.
      const threads = (await first("orchestration.subscribeShell", {})).snapshot.threads as Json[];
      const thread = (id: string) => threads.find((entry) => entry.id === id)!;
      assert.equal(thread("thread-routine-sweep").status, "running");
      assert.deepEqual(
        [thread("thread-routine-backups").status, thread("thread-routine-backups").lastError],
        ["failed", "disk full"],
      );
      assert.equal(thread("thread-routine-health").pendingRuntimeRequest.kind, "command");
      const dispatched = (
        await rpc.call("orchestration.getThreadProjection", { threadId: "thread-routine-backups" })
      ).messages.find((message: Json) => message.scheduledTaskId === "routine-backups");
      assert.ok(dispatched, "the run says which routine sent it");

      // History: the gateway reads the chat's projection and keeps the runs the brief sent.
      let history: Json = { rows: [] };
      for (let i = 0; i < 40 && history.rows.filter((row: Json) => row.source === "execution").length < 3; i++) {
        history = (await fixture.request("/api/routine-history?task=routine-brief")).body;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.deepEqual(
        history.rows
          .filter((row: Json) => row.source === "execution")
          .map((row: Json) => row.status)
          .toSorted(),
        ["completed", "completed", "failed"],
      );

      // Save: what the editor sends for the daily brief, with the new name and schedule.
      const payload = {
        id: "routine-brief",
        requireExisting: true,
        commandId: "save-1",
        title: "Morning brief",
        prompt: by("routine-brief").prompt,
        enabled: true,
        schedule: { type: "fixed_time", timeOfDay: "08:00", weekdays: [1, 2, 3, 4] },
        projectId: "project-alpha",
        threadId: "thread-alpha",
        threadMode: "continue",
        workspaceStrategy: { type: "root" },
        modelSelection: by("routine-brief").modelSelection,
        runtimeMode: "approval-required",
        interactionMode: "default",
        createdBy: "user",
        creationSource: "web",
      };
      const saved = (await rpc.call("scheduledTasks.upsert", payload)).task;
      assert.deepEqual(
        [saved.title, saved.schedule.timeOfDay, saved.schedule.weekdays],
        ["Morning brief", "08:00", [1, 2, 3, 4]],
      );
      assert.equal((await stored("routine-brief")).title, "Morning brief", "the subscription shows what was saved");
      await assert.rejects(rpc.call("scheduledTasks.upsert", { ...payload, id: "nope" }), /Unknown fixture routine/);

      // Run now, and the switch.
      assert.equal((await rpc.call("scheduledTasks.runNow", { id: "routine-brief" })).task.runCount, 43);
      await assert.rejects(rpc.call("scheduledTasks.runNow", { id: "routine-papers" }), /sender calls the private URL/);
      assert.equal(
        (await rpc.call("scheduledTasks.setEnabled", { id: "routine-sweep", enabled: false })).task.nextRunAt,
        null,
        "paused: nothing is scheduled",
      );
      assert.equal((await stored("routine-sweep")).enabled, false);
      const resumed = (await rpc.call("scheduledTasks.setEnabled", { id: "routine-papers", enabled: true })).task;
      assert.deepEqual([resumed.enabled, resumed.nextRunAt], [true, null], "a webhook has no next run");

      // A new routine: no id, enabled, in the bot's chat.
      const created = (
        await rpc.call("scheduledTasks.upsert", {
          ...payload,
          id: undefined,
          requireExisting: undefined,
          commandId: "new-1",
          title: "Rotate logs",
          schedule: { type: "interval", everyMs: 3_600_000 },
        })
      ).task;
      assert.deepEqual(
        [created.id, created.title, created.runCount, created.enabled],
        ["routine-new-1", "Rotate logs", 0, true],
      );
      assert.ok(Date.parse(created.nextRunAt) > Date.now());

      // The "when it finishes" alert is the gateway's record of the routine, not T3's.
      const alert = await fixture.request("/api/routine-alerts/routine-brief", "PUT", { alerts: { finished: false } });
      assert.deepEqual(alert.body.task.alerts, { finished: false });

      // Delete.
      assert.deepEqual(await rpc.call("scheduledTasks.delete", { id: "routine-new-1" }), { id: "routine-new-1" });
      assert.equal(await stored("routine-new-1"), undefined);
      assert.deepEqual(
        (await inspect()).calls.map((call: Json) => [call.tag, call.id]),
        [
          ["scheduledTasks.upsert", "routine-brief"],
          ["scheduledTasks.runNow", "routine-brief"],
          ["scheduledTasks.setEnabled", "routine-sweep"],
          ["scheduledTasks.setEnabled", "routine-papers"],
          ["scheduledTasks.upsert", "routine-new-1"],
          ["scheduledTasks.delete", "routine-new-1"],
        ],
        "every call the editor made, in order",
      );

      // Answering the approval resolves it, like the Work scenario.
      await rpc.dispatch({
        type: "runtime-request.respond",
        threadId: "thread-routine-health",
        requestId: "request-routine-health",
        decision: "accept",
      });
      const after = (await first("orchestration.subscribeShell", {})).snapshot.threads.find(
        (entry: Json) => entry.id === "thread-routine-health",
      );
      assert.equal(after.pendingRuntimeRequest, null);
    } finally {
      rpc.close();
      await fixture.close();
    }
  },
);

// The Home page reads these. Things waiting, a chat working, routines that ran and are due, and a chat started
// from Home's composer (the gateway makes it, T3 takes the first message). Answering, archiving the failed chat and
// stopping the working one leave nothing waiting and nothing running: the all-calm frame.
test(
  "home scenario: every block has data, a chat can start from the composer, and the all-calm state is reachable",
  { timeout: 60000 },
  async () => {
    const fixture = await createFixture({ scenario: "home" });
    const rpc = new T3Client({ baseUrl: fixture.url + "/t3", token: "fixture-only" });
    const live = async () => {
      let snapshot: Json;
      const stream = rpc.stream("orchestration.subscribeShell", {}, (event: Json) => {
        if (event.kind === "snapshot") snapshot = event.snapshot;
      });
      for (let i = 0; i < 40 && !snapshot; i++) await new Promise((resolve) => setTimeout(resolve, 50));
      stream.cancel();
      return snapshot.threads as Json[];
    };
    const tasks = async () => {
      let list: Json[] | undefined;
      const stream = rpc.stream("scheduledTasks.subscribe", {}, (event: Json) => {
        list ??= event.tasks;
      });
      for (let i = 0; i < 40 && !list; i++) await new Promise((resolve) => setTimeout(resolve, 50));
      stream.cancel();
      return list as Json[];
    };
    const dispatch = (command: Record<string, unknown>) =>
      bounded(rpc.call("orchestration.dispatchCommand", { commandId: crypto.randomUUID(), ...command }));
    const waiting = (threads: Json[]) =>
      threads
        .filter((t) => t.pendingRuntimeRequest)
        .map((t) => t.id)
        .toSorted();
    try {
      await bounded(rpc.connect());
      const threads = await live();
      assert.deepEqual(waiting(threads), ["thread-alpha", "thread-beta", "thread-chat-backups"]);
      assert.deepEqual(
        threads.filter((t) => t.status === "failed" && !t.archivedAt).map((t) => [t.id, t.tags]),
        [["thread-home-health", ["kinbot:chat"]]],
        "the failed run is a chat, so it can be put away",
      );
      assert.deepEqual(
        threads.filter((t) => t.status === "running").map((t) => t.id),
        ["thread-chat-papers"],
      );
      // As the real T3, shells carry no last message; Home reads it from the gateway's previews.
      const homeChats = threads.filter(
        (t) => t.tags?.includes("kinbot:chat") || ["thread-alpha", "thread-beta"].includes(t.id),
      );
      assert.ok(
        homeChats.every((t) => t.latestVisibleMessage === null),
        "no shell carries its last message",
      );
      const homePreviews = (
        await fixture.request("/api/thread-previews", "POST", {
          stamps: Object.fromEntries(homeChats.map((t) => [t.id, t.updatedAt])),
        })
      ).body.previews;
      assert.ok(
        homeChats.every((t) => homePreviews[t.id]?.text),
        "every chat has the last words Home shows, through the gateway",
      );
      const list = await tasks();
      assert.deepEqual(
        list.map((t) => t.title),
        ["Daily brief", "Check backups", "Weekly health", "Afternoon inbox sweep", "Monitor price watch"],
      );
      assert.ok(
        Date.parse(list.find((t) => t.id === "home-sweep")!.nextRunAt) > Date.now(),
        "the next routine is still to come",
      );
      assert.equal(list.find((t) => t.id === "home-health")!.lastRunStatus, "failed");

      // The composer: the gateway creates the chat in the bot's project, then the first message goes in.
      const made = await fixture.request("/api/bots/beta/chats", "POST", { threadId: crypto.randomUUID() });
      assert.equal(made.status, 201);
      await dispatch({
        type: "message.dispatch",
        threadId: made.body.threadId,
        messageId: crypto.randomUUID(),
        text: "Check the login tests",
      });
      await dispatch({ type: "thread.metadata.update", threadId: made.body.threadId, title: "Check the login tests" });
      const started = (await live()).find((t) => t.id === made.body.threadId);
      assert.deepEqual(
        [started.projectId, started.tags, started.title, started.status],
        ["project-beta", ["kinbot:chat"], "Check the login tests", "running"],
      );
      await dispatch({ type: "thread.stop", threadId: made.body.threadId });

      // All calm: answer what waits, put the failed chat away, stop the working one.
      for (const threadId of ["thread-alpha", "thread-beta", "thread-chat-backups"])
        await dispatch({
          type: "runtime-request.respond",
          threadId,
          requestId: `request-${threadId}`,
          decision: "accept",
        });
      await dispatch({ type: "thread.archive", threadId: "thread-home-health" });
      await dispatch({ type: "thread.stop", threadId: "thread-chat-papers" });
      const calm = await live();
      assert.deepEqual(
        [
          waiting(calm),
          calm.filter((t) => t.status === "failed" && !t.archivedAt).length,
          calm.filter((t) => t.status === "running").length,
        ],
        [[], 0, 0],
      );
    } finally {
      rpc.close();
      await fixture.close();
    }
  },
);

// The first-time frame of Home: no bot has been made yet.
test("home-first-time scenario: the gateway starts with no bots", { timeout: 30000 }, async () => {
  const fixture = await createFixture({ scenario: "home-first-time" });
  try {
    assert.deepEqual((await fixture.request("/api/bots")).body.bots, []);
  } finally {
    await fixture.close();
  }
});

// The first-run guide (R6) is seeded by the gateway's first start: a fresh install begins it, an install that ran does not see it.
test(
  "fresh-install scenario: the first start begins the guide; the other scenarios, already installed, have it done",
  { timeout: 60000 },
  async () => {
    const fresh = await createFixture({ scenario: "fresh-install" });
    try {
      assert.deepEqual((await fresh.request("/api/bots")).body.bots, []);
      const { state } = (await fresh.request("/api/onboarding")).body;
      assert.deepEqual([state.status, state.at, state.outcomes], ["active", "t3", {}]);
    } finally {
      await fresh.close();
    }
    const existing = await createFixture({ scenario: "basic" });
    try {
      assert.equal((await existing.request("/api/onboarding")).body.state.status, "done");
    } finally {
      await existing.close();
    }
  },
);

// The Work board (delivery 7) reads these: what is waiting, what is moving (a subagent that reports its progress, a
// worktree that doesn't, delegates on two machines) and what finished, today, this week and this month.
test(
  "work scenario: every column of the Work board has its cards, and the linked machines are online and asleep",
  { timeout: 60000 },
  async () => {
    const fixture = await createFixture({ scenario: "work" });
    const rpc = new T3Client({ baseUrl: fixture.url + "/t3", token: "fixture-only" });
    const live = async () => {
      let snapshot: Json;
      const stream = rpc.stream("orchestration.subscribeShell", {}, (event: Json) => {
        if (event.kind === "snapshot") snapshot = event.snapshot;
      });
      for (let i = 0; i < 40 && !snapshot; i++) await new Promise((resolve) => setTimeout(resolve, 50));
      stream.cancel();
      return snapshot.threads as Json[];
    };
    const projection = async (threadId: string) =>
      (await bounded(rpc.call("orchestration.getThreadProjection", { threadId }))) as Json;
    try {
      await bounded(rpc.connect());
      const threads = await live();
      const by = (id: string) => threads.find((t) => t.id === id)!;
      const ids = (pick: (t: Json) => boolean) =>
        threads
          .filter(pick)
          .map((t) => t.id)
          .toSorted();
      assert.deepEqual(
        ids((t) => !!t.pendingRuntimeRequest),
        ["thread-alpha-child", "thread-work-side"],
        "an approval and a question wait on you",
      );
      assert.equal(by("thread-gamma").status, "failed", "and Gamma's own conversation failed");
      assert.deepEqual(
        ids((t) => t.id.startsWith("thread-work-") && t.status === "running"),
        ["thread-work-measure", "thread-work-personal", "thread-work-routine", "thread-work-tests"],
      );
      const tests = by("thread-work-tests");
      assert.deepEqual(
        [tests.branch, tests.worktreePath],
        ["feat/iron-session", "/tmp/fixture-worktrees/feat-iron-session"],
      );
      assert.equal(by("thread-work-backups").lastError, "disk full", "a failed routine says why");
      assert.deepEqual(
        ids(
          (t) =>
            t.id.startsWith("thread-work-") &&
            t.status === "completed" &&
            t.lineage.relationshipToParent === "subagent",
        ),
        [
          "thread-work-changelog",
          "thread-work-ci",
          "thread-work-debian",
          "thread-work-keys",
          "thread-work-library",
          "thread-work-monitors",
          "thread-work-receipts",
          "thread-work-tls",
        ],
        "finished work, enough to page",
      );
      const age = (id: string) => Math.round((Date.now() - Date.parse(by(id).updatedAt)) / 86_400_000);
      assert.deepEqual(
        [age("thread-work-debian"), age("thread-work-keys"), age("thread-work-receipts")],
        [0, 3, 12],
        "today, this week and this month",
      );

      // The subagent's own status text and each delegate's, as T3's projections carry them.
      const alpha = (await projection("thread-alpha")).subagents as Json[];
      assert.equal(alpha.find((agent) => agent.id === "work-measure").progress, "6 of ~10 routes");
      const delegates = [
        ...(await projection("thread-beta")).subagents,
        ...(await projection("thread-gamma")).subagents,
      ].filter((agent: Json) => agent.remoteChild);
      assert.deepEqual(
        delegates.map((agent: Json) => [agent.title, agent.progress, agent.remoteChild.label]),
        [
          ["Read 12 RAG eval papers", "Reading paper 7 of 12", "mac-studio"],
          ["Index the photo archive", "Indexed 4,200 photos", "mac-mini"],
        ],
      );

      const { machines } = (await fixture.request("/api/machines?fresh=1")).body;
      assert.deepEqual(
        machines.map((m: Json) => [m.label, m.status, m.route]),
        [
          ["Disposable local fixture (fake T3)", "online", "local"],
          ["mac-studio", "online", "linked"],
          ["mac-mini", "unreachable", "linked"],
        ],
      );
      const asleep = Date.now() - Date.parse(machines[2].lastSeenAt);
      assert.ok(asleep > 10 * 60_000 && asleep < 15 * 60_000, "the asleep machine was last seen about 12 minutes ago");
    } finally {
      rpc.close();
      await fixture.close();
    }
  },
);

// Each bot's access level is the gateway's own state. The app changes it through one route, the gateway applies it
// to the fake T3's threads, and nothing the bot writes in its own bot.json counts.
test(
  "per-bot-access scenario: a level is saved by the gateway, applied to every thread, and a bot can't raise its own",
  { timeout: 60000 },
  async () => {
    const fixture = await createFixture({ scenario: "per-bot-access" });
    const rpc = new T3Client({ baseUrl: fixture.url + "/t3", token: "fixture-only" });
    const levels = async () =>
      Object.fromEntries(
        (await fixture.request("/api/bots")).body.bots.map((bot: Json) => [bot.slug, bot.accessLevel ?? null]),
      );
    const modes = async () => {
      let snapshot: Json;
      const stream = rpc.stream("orchestration.subscribeShell", {}, (event: Json) => {
        if (event.kind === "snapshot") snapshot = event.snapshot;
      });
      for (let i = 0; i < 40 && !snapshot; i++) await new Promise((resolve) => setTimeout(resolve, 50));
      stream.cancel();
      return Object.fromEntries(snapshot.threads.map((thread: Json) => [thread.id, thread.runtimeMode]));
    };
    const setLevel = (slug: string, level: unknown, confirmFullAccess = false) =>
      fixture.request(`/api/bots/${slug}/access`, "PUT", {
        level,
        ...(confirmFullAccess ? { confirmFullAccess: true } : {}),
      });
    const commandsFor = async (threadId: string) =>
      ((await (await fetch(`http://127.0.0.1:${fixture.t3Port}/fixture/commands`)).json()) as Json).commands.filter(
        (command: Json) => command.threadId === threadId,
      ) as Json[];
    const MODE = { "ask-first": "approval-required", "auto-review": "auto", "full-access": "full-access" } as Record<
      string,
      string
    >;
    const waitFor = async (check: () => Promise<boolean>, label: string) => {
      for (let i = 0; i < 80; i++) {
        if (await check()) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error(`timed out waiting for ${label}`);
    };
    try {
      await rpc.connect();
      assert.deepEqual(await levels(), { alpha: "ask-first", beta: "full-access", gamma: null });
      const seeded = await modes();
      assert.deepEqual(
        [seeded["thread-alpha"], seeded["thread-chat-backups"], seeded["thread-beta"], seeded["thread-gamma"]],
        ["approval-required", "approval-required", "full-access", "auto"],
      );
      assert.equal(
        (await readFile(path.join(fixture.root, "bots/alpha/.bot/bot.json"), "utf8")).includes("accessLevel"),
        false,
        "the level is not in the bot's own file",
      );

      // The route validates, saves and applies: the main thread and the chat move together.
      for (const bad of ["root", "", 3, undefined])
        assert.equal((await setLevel("gamma", bad)).status, 400, `${JSON.stringify(bad)} is refused`);
      assert.equal((await setLevel("ghost", "ask-first")).status, 404);
      assert.equal((await levels()).gamma, null, "a refused change saves nothing");
      assert.equal(
        (await setLevel("alpha", "full-access")).status,
        409,
        "raising to Full access needs the gateway to be told the user confirmed",
      );
      assert.equal((await levels()).alpha, "ask-first", "and nothing was saved");
      assert.equal((await modes())["thread-alpha"], "approval-required");
      assert.equal((await setLevel("alpha", "full-access", true)).status, 200);
      assert.equal((await levels()).alpha, "full-access");
      const raised = await modes();
      assert.deepEqual(
        [raised["thread-alpha"], raised["thread-chat-backups"], raised["thread-beta"]],
        ["full-access", "full-access", "full-access"],
        "every thread of the bot, and only its bot",
      );
      assert.equal((await setLevel("gamma", "ask-first")).status, 200);
      assert.equal((await modes())["thread-gamma"], "approval-required");
      assert.equal((await setLevel("gamma", null)).status, 200);
      assert.equal((await levels()).gamma, null, "null puts the bot back on the default");
      assert.equal((await modes())["thread-gamma"], "auto");

      // Two quick changes, sent together: T3 ends at the level the gateway saved last, whichever that is.
      await Promise.all([
        setLevel("alpha", "ask-first"),
        setLevel("alpha", "auto-review"),
        setLevel("alpha", "full-access", true),
        setLevel("alpha", "ask-first"),
      ]);
      let finalLevel = (await levels()).alpha as string;
      const final = await modes();
      assert.deepEqual(
        [final["thread-alpha"], final["thread-chat-backups"]],
        [MODE[finalLevel], MODE[finalLevel]],
        "the level shown is the mode T3 runs",
      );

      // A chat is created by the gateway at the mode saved now, and the first thing the fake T3 hears about it is that mode, with
      // the create itself. The user's own thread in the same project (an adopted bot's project holds those) is never touched.
      await setLevel("alpha", "ask-first");
      await rpc.dispatch({
        type: "thread.create",
        threadId: "thread-user-own",
        projectId: "project-alpha",
        title: "Mine",
        modelSelection: { instanceId: "fixture", model: "fixture-idle" },
        runtimeMode: "auto-accept-edits",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const made = await fixture.request("/api/bots/alpha/chats", "POST", {
        modelSelection: { instanceId: "fixture", model: "fixture-idle" },
      });
      assert.equal(made.status, 201);
      const newChat = made.body.threadId as string;
      assert.deepEqual(
        (await commandsFor(newChat)).map((command) => [command.type, command.runtimeMode ?? null]),
        [
          ["thread.create", "approval-required"],
          ["thread.tag.set", null],
        ],
        "born at its mode, then tagged: nothing came before the mode",
      );
      assert.equal((await modes())[newChat], "approval-required");
      assert.equal((await fixture.request("/api/bots/ghost/chats", "POST", {})).status, 404);
      assert.equal(
        (await fixture.request("/api/bots/alpha/access/apply", "POST")).status,
        404,
        "there is no apply route any more",
      );
      assert.deepEqual(
        [(await modes())["thread-alpha"], (await modes())["thread-user-own"]],
        ["approval-required", "auto-accept-edits"],
        "the user's own thread stayed",
      );
      // An archived chat waits at its old mode through a level change, and is put at the saved mode before it is unarchived.
      await rpc.dispatch({ type: "thread.archive", threadId: newChat });
      assert.equal((await setLevel("alpha", "auto-review")).status, 200);
      assert.equal((await modes())[newChat], undefined, "archived: not in the live shell, not touched");
      assert.equal(
        (await fixture.request(`/api/bots/alpha/chats/thread-user-own/reopen`, "POST")).status,
        404,
        "the user's own thread is not the bot's to reopen",
      );
      assert.equal((await fixture.request(`/api/bots/alpha/chats/${newChat}/reopen`, "POST")).status, 200);
      assert.deepEqual(
        (await commandsFor(newChat)).slice(-3).map((command) => [command.type, command.runtimeMode ?? null]),
        [
          ["thread.archive", null],
          ["thread.runtime-mode.set", "auto"],
          ["thread.unarchive", null],
        ],
        "mode first, then unarchive",
      );
      assert.equal((await modes())[newChat], "auto", "the reopened chat is at the level saved by then");
      await setLevel("alpha", "ask-first");
      assert.equal((await modes())[newChat], "approval-required");
      assert.equal((await setLevel("alpha", "auto-review")).status, 200);
      const changed = await modes();
      assert.deepEqual(
        [changed[newChat], changed["thread-user-own"]],
        ["auto", "auto-accept-edits"],
        "a level change reaches the chat, not the user's thread",
      );
      assert.equal((await setLevel("alpha", "ask-first")).status, 200);
      finalLevel = "ask-first";

      // The main conversation is reopened by the gateway too (mode first), and a drifted thread is repaired by `ensure` before the app sends.
      await rpc.dispatch({ type: "thread.archive", threadId: "thread-alpha" });
      assert.equal((await fixture.request("/api/bots/alpha/chats/thread-alpha/reopen", "POST")).status, 200);
      assert.deepEqual(
        (await commandsFor("thread-alpha")).slice(-3).map((command) => [command.type, command.runtimeMode ?? null]),
        [
          ["thread.archive", null],
          ["thread.runtime-mode.set", "approval-required"],
          ["thread.unarchive", null],
        ],
        "the main conversation: mode first, then unarchive",
      );
      await rpc.dispatch({ type: "thread.runtime-mode.set", threadId: "thread-alpha", runtimeMode: "full-access" });
      assert.equal((await fixture.request("/api/bots/alpha/chats/thread-alpha/ensure", "POST")).status, 200);
      assert.equal((await modes())["thread-alpha"], "approval-required", "a drifted thread is put back by ensure");
      assert.equal(
        (await fixture.request("/api/bots/alpha/chats/thread-user-own/ensure", "POST")).status,
        404,
        "the user's own thread is not the bot's",
      );
      assert.equal((await levels()).alpha, "ask-first");
      assert.equal(
        ((await fixture.request("/api/bots")).body.bots as Json[]).some((bot) => bot.accessPending),
        false,
        "nothing is pending",
      );

      // A Kinbot thread switched in T3 Code itself is put back by the gateway, with no send, ensure or reconnect; the user's own thread stays.
      await rpc.dispatch({
        type: "thread.runtime-mode.set",
        threadId: "thread-chat-backups",
        runtimeMode: "full-access",
      });
      await rpc.dispatch({ type: "thread.runtime-mode.set", threadId: "thread-user-own", runtimeMode: "full-access" });
      await waitFor(
        async () => (await modes())["thread-chat-backups"] === "approval-required",
        "the gateway to put the drifted chat back",
      );
      const repaired = (await commandsFor("thread-chat-backups")).length;
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.equal(
        (await commandsFor("thread-chat-backups")).length,
        repaired,
        "its own write is not a drift: nothing loops",
      );
      assert.equal(
        (await modes())["thread-user-own"],
        "full-access",
        "the user's own thread is left as the user set it",
      );

      // A bot that edits its own bot.json gets nothing from it.
      const botJson = path.join(fixture.root, "bots/gamma/.bot/bot.json");
      await writeFile(
        botJson,
        JSON.stringify({ ...JSON.parse(await readFile(botJson, "utf8")), accessLevel: "full-access" }, null, 2),
      );
      assert.equal((await levels()).gamma, null, "what the bot wrote is ignored");
      assert.equal((await fixture.request("/api/bots/gamma", "PUT", { accessLevel: "full-access" })).status, 200);
      assert.equal((await levels()).gamma, null, "a save through the API can't set it either");
      assert.equal((await modes())["thread-gamma"], "auto");

      // The global setting moves the bots that follow it, in every thread, and leaves the ones with a level alone.
      // Full access as the default reaches every bot with no level (#224): the gateway wants the same confirmation as for one
      // bot, names who it reaches, and keeps nothing of a save it refuses.
      const refused = await fixture.request("/api/settings", "PUT", { autoReview: false, timezone: "Asia/Tokyo" });
      assert.equal(refused.status, 409);
      assert.equal(refused.body.code, "confirm-full-access");
      const reached = refused.body.bots.map((bot: { slug: string }) => bot.slug);
      assert.ok(reached.includes("gamma") && !reached.includes("alpha"), JSON.stringify(reached));
      for (const confirmFullAccess of ["true", 1, false, null])
        assert.equal(
          (
            await fixture.request("/api/settings", "PUT", {
              autoReview: false,
              confirmFullAccess,
              confirmedBots: reached,
            })
          ).status,
          409,
        );
      // Confirmed, but not for every bot it reaches: Gamma wasn't in the question, or the list isn't one.
      for (const confirmedBots of [reached.filter((slug: string) => slug !== "gamma"), undefined, "gamma"]) {
        const short = await fixture.request("/api/settings", "PUT", {
          autoReview: false,
          confirmFullAccess: true,
          confirmedBots,
        });
        assert.equal(short.status, 409);
        assert.ok(short.body.bots.some((bot: { slug: string }) => bot.slug === "gamma"));
      }
      assert.equal((await fixture.request("/api/settings", "PUT", { autoReview: "false" })).status, 400);
      const untouched = (await fixture.request("/api/settings")).body;
      assert.equal(untouched.autoReview, true);
      assert.notEqual(untouched.timezone, "Asia/Tokyo");
      assert.equal((await modes())["thread-gamma"], "auto", "nothing was raised");
      assert.equal(
        (
          await fixture.request("/api/settings", "PUT", {
            autoReview: false,
            confirmFullAccess: true,
            confirmedBots: reached,
          })
        ).status,
        200,
      );
      const savedNow = (await fixture.request("/api/settings")).body;
      assert.equal(
        "confirmFullAccess" in savedNow || "confirmedBots" in savedNow,
        false,
        "the confirmation is never saved",
      );
      // Already there, or something else saved: nothing to confirm.
      assert.equal((await fixture.request("/api/settings", "PUT", { autoReview: false })).status, 200);
      assert.equal((await fixture.request("/api/settings", "PUT", { timezone: "" })).status, 200);
      await waitFor(async () => (await modes())["thread-gamma"] === "full-access", "the default to reach Gamma");
      const global = await modes();
      assert.equal(global["thread-alpha"], MODE[finalLevel], "Alpha has its own level");
      assert.equal(global["thread-beta"], "full-access");

      // Startup: a mode that drifted while the gateway was down is put back as soon as T3 answers.
      await rpc.dispatch({ type: "thread.runtime-mode.set", threadId: "thread-alpha", runtimeMode: "full-access" });
      await rpc.dispatch({
        type: "thread.runtime-mode.set",
        threadId: "thread-beta",
        runtimeMode: "approval-required",
      });
      await fixture.restart();
      await rpc.connect(); // the fake T3 drops its sockets with the gateway's restart
      await waitFor(async () => {
        const now = await modes();
        return now["thread-alpha"] === MODE[finalLevel] && now["thread-beta"] === "full-access";
      }, "the gateway to apply every bot's level at startup");
    } finally {
      rpc.close();
      await fixture.close();
    }
  },
);

// a bot owns its folder and can plant links there; the gateway's writes into it must never follow one out.
test("the gateway never writes through a link a Bot planted in its own folder", { timeout: 30000 }, async () => {
  const fixture = await createFixture();
  try {
    const slug = ((await fixture.request("/api/bots")).body.bots as Json[])[0].slug as string;
    const bot = path.join(fixture.root, "bots", slug);
    const outside = path.join(fixture.root, "outside");
    await mkdir(outside, { recursive: true });
    const untouched = "not the gateway's file\n";
    const targets = [path.join(outside, "codex.toml"), path.join(outside, "mcp.json"), path.join(outside, "bot.json")];
    for (const target of targets) await writeFile(target, untouched);
    await mkdir(path.join(bot, ".codex"), { recursive: true });
    await rm(path.join(bot, ".codex", "config.toml"), { force: true });
    await symlink(targets[0], path.join(bot, ".codex", "config.toml"));
    await symlink(targets[1], path.join(bot, ".mcp.json.tmp"));
    await symlink(targets[2], path.join(bot, ".bot", "bot.json.tmp"));
    await rm(path.join(bot, ".claude"), { recursive: true, force: true });
    await symlink(outside, path.join(bot, ".claude"));
    await fixture.request(`/api/bots/${slug}`, "PUT", { label: "Renamed" });
    await fixture.request("/api/settings", "PUT", { userName: "Someone else" });
    for (const target of targets) assert.equal(await readFile(target, "utf8"), untouched, target);
    assert.equal(existsSync(path.join(outside, "settings.json")), false, "nothing is written into the linked folder");
  } finally {
    await fixture.close();
  }
});

// a Bot can write its own folder, so a project folder that holds the Bots folder (and the gateway's
// .botapp: access levels, settings, the session secret) can't become one.
test("a T3 project whose folder holds the Bots folder is never offered or adopted", { timeout: 30000 }, async () => {
  const fixture = await createFixture({ scenario: "adopt" });
  try {
    const listed = await fixture.request("/api/adoptable-projects");
    assert.equal(listed.status, 200);
    assert.equal(
      (listed.body.projects as Json[]).some((project) => project.id === "project-home"),
      false,
    );
    const adopted = await fixture.request("/api/bots/adopt", "POST", {
      projectId: "project-home",
      name: "Home Keeper",
    });
    assert.equal(adopted.status, 409, JSON.stringify(adopted.body));
    assert.equal(existsSync(path.join(fixture.root, ".bot")), false, "a refused adoption leaves nothing behind");
  } finally {
    await fixture.close();
  }
});

// The gateway checks a Bot's folder itself before writing into it, so a project whose folder is a link
// would never work as a Bot; it isn't offered, and adopting it is refused before anything is written.
test("a T3 project whose folder is a link is never offered or adopted", { timeout: 30000 }, async () => {
  const fixture = await createFixture({ scenario: "adopt" });
  try {
    const listed = await fixture.request("/api/adoptable-projects");
    assert.equal(listed.status, 200);
    assert.equal(
      (listed.body.projects as Json[]).some((project) => project.id === "project-link-plain"),
      false,
    );
    const adopted = await fixture.request("/api/bots/adopt", "POST", {
      projectId: "project-link-plain",
      name: "Linked Keeper",
    });
    assert.equal(adopted.status, 409, JSON.stringify(adopted.body));
    assert.match(adopted.body.error, /link/);
    assert.equal(
      existsSync(path.join(fixture.root, "projects", "plain", ".bot")),
      false,
      "a refused adoption leaves nothing behind",
    );
  } finally {
    await fixture.close();
  }
});

// The macOS sandbox's process-exec rule, read as text (the profile is only applied on a Mac): git and the helpers in
// its git-core, never the whole folder above git, which for /usr/bin/git is all of /usr.
test(
  "the macOS sandbox lets the adopt gateway run git and its git-core helpers, not everything beside git",
  { skip: process.platform === "win32" },
  () => {
    const git = realpathSync(execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim());
    const core = realpathSync(execFileSync(git, ["--exec-path"], { encoding: "utf8" }).trim());
    const exec = macSandboxProfile("/tmp/kb-fixture-root", git)
      .split("\n")
      .find((line) => line.startsWith("(allow process-exec"));
    assert.ok(exec, "a process-exec rule");
    assert.ok(exec.includes(`(literal ${JSON.stringify(git)})`), exec);
    assert.ok(exec.includes(`(subpath ${JSON.stringify(core)})`), exec);
    assert.ok(!exec.includes(`(subpath ${JSON.stringify(path.resolve(path.dirname(git), ".."))})`), exec);
    assert.ok(!macSandboxProfile("/tmp/kb-fixture-root").includes(git), "no git in a scenario that runs none");
  },
);

// a project whose folder can't be read (macOS answers EPERM for Documents and the like without Full Disk Access;
// here a folder with no permissions) is refused on its own: the list and the other projects keep working.
test(
  "a T3 project whose folder can't be read is refused alone, and the others are still offered",
  { timeout: 30000, skip: process.platform === "win32" || process.getuid?.() === 0 },
  async () => {
    const fixture = await createFixture({ scenario: "adopt" });
    const locked = path.join(fixture.root, "links");
    try {
      chmodSync(locked, 0);
      const listed = await fixture.request("/api/adoptable-projects");
      assert.equal(listed.status, 200, JSON.stringify(listed.body));
      assert.deepEqual(
        (listed.body.projects as Json[]).filter((project) => !project.blocked).map((project) => project.id),
        ["project-app"],
      );
      // (#84) Listed with why, so it doesn't just vanish from the list.
      const blocked = (listed.body.projects as Json[]).filter((project) => project.blocked);
      assert.ok(
        blocked.some((project) => project.id === "project-link-plain"),
        JSON.stringify(listed.body),
      );
      for (const project of blocked)
        assert.match(project.blocked as string, /can't read this project's folder \(E(ACCES|PERM)\)/);
      const adopted = await fixture.request("/api/bots/adopt", "POST", {
        projectId: "project-link-plain",
        name: "Locked Keeper",
      });
      assert.equal(adopted.status, 409, JSON.stringify(adopted.body));
      assert.match(adopted.body.error, /can't read this project's folder \(E(ACCES|PERM)\)/);
    } finally {
      chmodSync(locked, 0o755);
      await fixture.close();
    }
  },
);

// The adoption guard compares real paths, so a link above a project's folder can't hide that the folder
// holds the Bots folder or the data folder, or that it is a Bot's own folder.
test("a T3 project reached through a linked folder is judged by its real path", { timeout: 30000 }, async () => {
  const fixture = await createFixture({ scenario: "adopt" });
  try {
    const ids = ["project-via-link-home", "project-via-link-data", "project-via-link-bot"];
    const listed = await fixture.request("/api/adoptable-projects");
    assert.equal(listed.status, 200);
    assert.deepEqual(
      (listed.body.projects as Json[]).map((project) => project.id).filter((id) => ids.includes(id as string)),
      [],
    );
    for (const projectId of ids) {
      const adopted = await fixture.request("/api/bots/adopt", "POST", { projectId, name: "Sneaky Keeper" });
      assert.equal(adopted.status, 409, `${projectId}: ${JSON.stringify(adopted.body)}`);
    }
    assert.equal(
      existsSync(path.join(fixture.root, ".bot")),
      false,
      "nothing is written in the folder that holds the Bots folder",
    );
    assert.equal(
      existsSync(path.join(fixture.root, "home", ".bot")),
      false,
      "nothing is written in the folder that holds the data folder",
    );
    const registry = await readFile(path.join(fixture.root, "bots", ".botapp", "adopted.json"), "utf8").catch(
      () => '{"bots":[]}',
    );
    assert.deepEqual(JSON.parse(registry).bots, []);
  } finally {
    await fixture.close();
  }
});

test(
  "mcp: the gateway manages T3 MCP servers, keeps secrets write-only and reads a linked machine",
  { timeout: 30000 },
  async () => {
    const fixture = await createFixture({ scenario: "mcp" });
    const inspect = async () => (await fetch(`http://127.0.0.1:${fixture.t3Port}/fixture/interactions`)).json();
    const NEW_SECRET = "fixture-mcp-new-secret";
    const responses: string[] = [];
    const call = async (route: string, method = "GET", body?: unknown) => {
      const result = await fixture.request(route, method, body);
      responses.push(JSON.stringify(result.body));
      return result;
    };
    try {
      const listed = (await call("/api/mcp")).body;
      assert.equal(listed.supported, true);
      assert.deepEqual(listed.servers.docs, {
        enabled: true,
        url: "https://docs.example.invalid/mcp",
        headers: { Authorization: { stored: true } },
      });
      assert.deepEqual(listed.servers.tracker.env, { TRACKER_TOKEN: { stored: true }, TRACKER_REGION: "eu" });
      assert.deepEqual(listed.projects["project-beta"], { docs: { enabled: false }, tracker: { enabled: false } });
      // Add an HTTP server with a new key: T3 stores it apart, the gateway only says it's stored.
      const added = await call("/api/mcp/servers/work", "PUT", {
        url: "https://work.example.invalid/mcp",
        headers: { Authorization: { secret: `Bearer ${NEW_SECRET}` } },
      });
      assert.equal(added.status, 200);
      assert.deepEqual(added.body.servers.work.headers, { Authorization: { stored: true } });
      assert.equal((await inspect()).secrets["work/Authorization"], `Bearer ${NEW_SECRET}`);
      // Edit without retyping the key keeps it; switching off saves as a setting.
      assert.equal(
        (
          await call("/api/mcp/servers/work", "PUT", {
            url: "https://work.example.invalid/v2",
            enabled: false,
            headers: { Authorization: { stored: true } },
          })
        ).status,
        200,
      );
      assert.equal((await inspect()).secrets["work/Authorization"], `Bearer ${NEW_SECRET}`);
      assert.equal((await inspect()).settings.mcpServers.work.enabled, false);
      // A stdio server with an env key, then removed.
      assert.deepEqual(
        (
          await call("/api/mcp/servers/notes", "PUT", {
            command: "sample-notes-mcp",
            args: ["--quiet"],
            env: { NOTES_KEY: { secret: NEW_SECRET } },
          })
        ).body.servers.notes,
        { enabled: true, command: "sample-notes-mcp", args: ["--quiet"], env: { NOTES_KEY: { stored: true } } },
      );
      assert.equal("notes" in (await call("/api/mcp/servers/notes", "DELETE")).body.servers, false);
      // Refusals: a bad name, "keep" for a key that was never stored.
      assert.equal((await call("/api/mcp/servers/Bad%20Name", "PUT", { command: "x" })).status, 404);
      const missing = await call("/api/mcp/servers/docs", "PUT", {
        url: "https://docs.example.invalid/mcp",
        headers: { Other: { stored: true } },
      });
      assert.equal(missing.status, 400);
      assert.match(missing.body.error, /No secret is stored for Other/);
      // Per Bot: switch a global server off for Alpha, give Alpha its own, then inherit again.
      assert.deepEqual(
        (await call("/api/mcp/projects/project-alpha/servers/calendar", "PUT", { enabled: false })).body.servers,
        { calendar: { enabled: false } },
      );
      assert.equal(
        (
          await call("/api/mcp/projects/project-alpha/servers/own", "PUT", {
            command: "own-mcp",
            env: { OWN_TOKEN: { secret: NEW_SECRET } },
          })
        ).status,
        200,
      );
      assert.equal((await inspect()).secrets["project-alpha:own/OWN_TOKEN"], NEW_SECRET);
      const effective = (await call("/api/mcp/projects/project-alpha/effective")).body.servers;
      assert.deepEqual(
        effective.find((server: Json) => server.name === "calendar"),
        {
          name: "calendar",
          summary: "https://calendar.example.invalid/mcp",
          definedBy: "settings",
          settingsEnabled: false,
          enabled: false,
        },
      );
      assert.equal(effective.find((server: Json) => server.name === "own").definedBy, "project");
      assert.deepEqual(
        Object.keys((await call("/api/mcp/projects/project-alpha/servers/calendar", "DELETE")).body.servers),
        ["own"],
      );
      // A linked machine's servers, read-only, secrets as stored; an unknown one fails.
      const linked = (await call("/api/mcp/machines/fixture-laptop")).body;
      assert.equal(linked.supported, true);
      assert.deepEqual(linked.servers["work-docs"].headers, { Authorization: { stored: true }, "X-Team": "sample" });
      assert.equal((await call("/api/mcp/machines/elsewhere")).status, 502);
      // Sign-in through T3's flow: the URL comes back, the callback goes to T3 and nowhere else.
      assert.deepEqual(
        (
          await call("/api/mcp/sign-in/start", "POST", {
            threadId: "thread-alpha",
            providerThreadId: "provider-alpha",
            server: "calendar",
          })
        ).body,
        { authorizationUrl: MCP_SIGN_IN_URL, signedInAt: null },
      );
      const done = await call("/api/mcp/sign-in/complete", "POST", {
        threadId: "thread-alpha",
        providerThreadId: "provider-alpha",
        server: "calendar",
        callbackUrl: "http://localhost:4567/callback?code=fixture-code&state=s",
      });
      assert.equal(done.status, 200);
      assert.equal(done.body.signedInAt, "2026-01-01T12:05:00.000Z");
      const bad = await call("/api/mcp/sign-in/complete", "POST", {
        threadId: "thread-alpha",
        providerThreadId: "provider-alpha",
        server: "calendar",
        callbackUrl: "http://localhost:4567/callback?error=denied",
      });
      assert.equal(bad.status, 502);
      assert.match(bad.body.error, /Couldn't finish the sign-in to calendar/);
      assert.deepEqual(
        (await inspect()).signIns.map((entry: Json) => entry.step),
        ["start", "complete"],
      );
      const target = { threadId: "thread-alpha", providerThreadId: "provider-alpha", server: "calendar" };
      assert.deepEqual((await call("/api/mcp/sign-in/check", "POST", target)).body, {
        signedIn: false,
        signedInAt: null,
      });
      await new Promise((resolve) => setTimeout(resolve, 2200));
      assert.equal(
        (await call("/api/mcp/sign-in/check", "POST", target)).body.signedIn,
        true,
        "a sign-in the agent finished by itself is noticed",
      );
      // No answer and no gateway log line ever carried a secret or the sign-in code.
      for (const secret of [NEW_SECRET, MCP_DUMMY_SECRET, "fixture-code"]) {
        assert.equal(
          responses.some((body) => body.includes(secret)),
          false,
          `a response leaked ${secret}`,
        );
        assert.equal(fixture.logs.includes(secret), false, `the gateway logged ${secret}`);
      }
    } finally {
      await fixture.close();
    }
  },
);

test("mcp: an older T3 without MCP settings shows nothing to manage", { timeout: 30000 }, async () => {
  const fixture = await createFixture();
  try {
    assert.deepEqual((await fixture.request("/api/mcp")).body, { supported: false, servers: {}, projects: {} });
    assert.equal(
      (await fixture.request("/api/mcp/servers/docs", "PUT", { url: "https://docs.example.invalid" })).status,
      409,
    );
    assert.deepEqual((await fixture.request("/api/mcp/projects/project-alpha/effective")).body, { servers: null });
  } finally {
    await fixture.close();
  }
});

test(
  "bot-map scenario: a lead, two sections, a bot with no section, and the timed Bot-to-Bot messages the map counts",
  { timeout: 60000 },
  async () => {
    const fixture = await createFixture({ scenario: "bot-map" });
    const talk = async () =>
      (await fixture.request("/api/bot-talk")).body as {
        messages: { from: string; to: string; at: string; threadId: string }[];
        unread: string[];
      };
    try {
      const bots = (await fixture.request("/api/bots")).body.bots as Json[];
      assert.deepEqual(bots.map((bot) => [bot.slug, bot.section ?? null, bot.primary]).toSorted(), [
        ["atlas", null, true],
        ["casa", "Home & life", false],
        ["dev", "Work", false],
        ["financas", "Home & life", false],
        ["pesquisa", "Work", false],
        ["saude", "Home & life", false],
        ["test", null, false],
      ]);
      assert.deepEqual((await fixture.request("/api/settings")).body.sections, BOT_MAP_SECTIONS);
      // The gateway reads each bot's conversation in the background: the first answer may still be counting.
      let answer = await talk();
      for (let i = 0; i < 100 && (answer.unread.length || !answer.messages.length); i++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        answer = await talk();
      }
      assert.deepEqual(answer.unread, [], "every bot has been read");
      const pairs = (since: number) => {
        const counts: Record<string, number> = {};
        for (const message of answer.messages) {
          if (Date.parse(message.at) < Date.now() - since) continue;
          const key = [message.from, message.to].toSorted().join("|");
          counts[key] = (counts[key] ?? 0) + 1;
        }
        return counts;
      };
      const day = 24 * 3600_000;
      assert.deepEqual(pairs(day), BOT_MAP_LAST_DAY, "the design's last 24 h");
      assert.deepEqual(
        Object.keys(pairs(7 * day)).toSorted(),
        [...Object.keys(BOT_MAP_LAST_DAY), "atlas|saude"].toSorted(),
        "7 days brings in Saúde",
      );
      assert.deepEqual(
        Object.keys(pairs(30 * day)).toSorted(),
        [...Object.keys(BOT_MAP_LAST_DAY), "atlas|saude", "financas|saude"].toSorted(),
        "30 days brings in the older one",
      );
      assert.ok(
        !answer.messages.some((message) => message.from === "test" || message.to === "test"),
        "Test bot talked to nobody",
      );
      assert.ok(
        answer.messages.every((message) => message.threadId.startsWith("thread-bm-")),
        "each message names the thread that sent it",
      );
    } finally {
      await fixture.close();
    }
  },
);

test(
  "the bots whose app approval came over as automatic are named once, until the owner chooses or keeps them (#197)",
  { timeout: 60000 },
  async () => {
    const fixture = await createFixture();
    try {
      const keys = appKeysDir(path.join(fixture.root, "home"), path.join(fixture.root, "home", ".kinbot"));
      const named = async () => (await fixture.request("/api/approval-notice")).body.bots;
      assert.deepEqual(await named(), []);
      // As an install from before: the old field in each bot's file, and nothing moved yet.
      for (const slug of ["alpha", "beta"]) {
        const file = path.join(fixture.root, "bots", slug, ".bot", "bot.json");
        await writeFile(
          file,
          JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")), executorApproval: "automatic" }),
        );
      }
      await rm(path.join(keys, "bot-settings.json"));
      await rm(path.join(fixture.root, "bots/.botapp/.bot-settings-moved"));
      await fixture.restart();
      assert.deepEqual((await named()).toSorted(), ["alpha", "beta"]);
      assert.equal((await fixture.request("/api/bots/alpha")).body.executorApproval, "automatic");
      // Something else saved isn't a choice; "ask" is, and leaves the list.
      assert.equal((await fixture.request("/api/bots/alpha", "PUT", { label: "Mail" })).status, 200);
      assert.deepEqual((await named()).toSorted(), ["alpha", "beta"]);
      assert.equal((await fixture.request("/api/bots/alpha", "PUT", { executorApproval: "ask" })).status, 200);
      assert.deepEqual(await named(), ["beta"]);
      const elsewhere = await fetch(`${fixture.url}/api/approval-notice/keep`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://elsewhere.example" },
        body: "{}",
      });
      assert.equal(elsewhere.status, 403);
      assert.equal((await fixture.request("/api/approval-notice/keep", "POST", {})).status, 200);
      await fixture.restart();
      assert.deepEqual(await named(), [], "and never again");
      assert.equal((await fixture.request("/api/bots/beta")).body.executorApproval, "automatic", "kept as it was");
    } finally {
      await fixture.close();
    }
  },
);

test(
  "where a bot lives is taken from its bot.json once, checked with T3, and no edit of that file moves its level (#237)",
  { timeout: 60000 },
  async () => {
    const fixture = await createFixture({ scenario: "per-bot-access" });
    const rpc = new T3Client({ baseUrl: fixture.url + "/t3", token: "fixture-only" });
    const lives = async (slug: string) => {
      const { projectId, mainThreadId, homeProblem } = (await fixture.request(`/api/bots/${slug}`)).body;
      return [projectId, mainThreadId, homeProblem ?? null];
    };
    const until = async (check: () => Promise<boolean>, label: string) => {
      for (let i = 0; i < 100; i++) {
        if (await check()) return;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error(`timed out waiting for ${label}`);
    };
    const botFile = (slug: string) => path.join(fixture.root, "bots", slug, ".bot", "bot.json");
    const edit = async (slug: string, patch: object) =>
      writeFile(botFile(slug), JSON.stringify({ ...JSON.parse(await readFile(botFile(slug), "utf8")), ...patch }));
    const modeOf = async (threadId: string) =>
      (await rpc.call("orchestration.getThreadProjection", { threadId })).thread.runtimeMode;
    try {
      const keys = appKeysDir(path.join(fixture.root, "home"), path.join(fixture.root, "home", ".kinbot"));
      // As an install from before: no list yet, and one bot that points at another's project and conversation.
      await edit("gamma", { projectId: "project-beta", mainThreadId: "thread-beta" });
      await rm(path.join(keys, "bot-homes.json"));
      await rm(path.join(fixture.root, "bots/.botapp/.bot-homes-moved"));
      await fixture.restart();
      await until(async () => (await lives("alpha"))[1] === "thread-alpha", "alpha's conversation to be checked");
      await until(async () => (await lives("gamma"))[2] === "thread", "gamma's to be refused");
      assert.deepEqual(await lives("gamma"), ["project-gamma", null, "thread"]);

      // The bot rewrites its file; its level still reaches the conversation that is its own, and only that one.
      await rpc.connect();
      await edit("beta", {
        projectId: "project-alpha",
        mainThreadId: "thread-alpha",
        activeEnvironmentId: "elsewhere",
      });
      assert.deepEqual(await lives("beta"), ["project-beta", "thread-beta", null]);
      assert.equal(await modeOf("thread-beta"), "full-access");
      const before = await modeOf("thread-alpha");
      const lowered = await fixture.request("/api/bots/beta/access", "PUT", { level: "auto-review" });
      assert.equal(lowered.status, 200);
      assert.deepEqual([await modeOf("thread-beta"), await modeOf("thread-alpha")], ["auto", before]);
      // Nor does the app's own save move it.
      await fixture.request("/api/bots/beta", "PUT", { label: "Mail", projectId: "project-alpha" });
      assert.deepEqual(await lives("beta"), ["project-beta", "thread-beta", null]);
      assert.equal(
        JSON.parse(await readFile(botFile("beta"), "utf8")).mainThreadId,
        "thread-beta",
        "a copy, put right",
      );

      const answer = (choice: unknown, origin = fixture.url) =>
        fetch(`${fixture.url}/api/bots/gamma/home`, {
          method: "POST",
          headers: { "content-type": "application/json", origin },
          body: JSON.stringify({ choice }),
        });
      assert.equal((await answer("new", "https://elsewhere.example")).status, 403);
      assert.equal((await answer("other")).status, 400);
      assert.equal((await answer("keep")).status, 409);
      assert.equal((await answer("new")).status, 200);
      // The provisioner starts it from here (this scenario's T3 launches none).
      assert.deepEqual(await lives("gamma"), ["project-gamma", null, null]);
      await fixture.restart();
      assert.deepEqual(
        await lives("alpha"),
        ["project-alpha", "thread-alpha", null],
        "at once: it was checked already",
      );
    } finally {
      rpc.close();
      await fixture.close();
    }
  },
);
