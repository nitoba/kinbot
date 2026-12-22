import assert from "node:assert/strict";
import { spawn, type ChildProcessByStdio } from "node:child_process";
import { once } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Readable } from "node:stream";
import { test, type TestContext } from "node:test";
import { startFakeT3 } from "../scripts/fixture-t3.mts";
import { tokenForBot } from "./bot-token.mts";
import { currentRuntime, preloadFlag } from "./runtime.mts";

const TOKEN = "fake-gateway-executor-token";
const PASSWORD = "fake-gateway-password";
const json = (res: http.ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

async function fakeExecutor(t: TestContext) {
  let sessions = 0;
  const state: {
    requests: { path: string; method: string; body: string; authorization?: string }[];
    linked: boolean;
    status: string;
    unauthorized: boolean;
    /** Its list of apps never comes. */
    silent: boolean;
  } = { requests: [], linked: false, status: "pending", unauthorized: false, silent: false };
  const account = { id: "acct_fixture", label: "Generic account", credentialsFingerprint: "never-return-this" };
  const app = {
    id: "app_fixture",
    slug: "sample",
    name: "Sample",
    requirements: {
      accounts: { service: { scope: "user", definition: { name: "Sample service" }, cardinality: "many" } },
    },
  };
  let origin: string;
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    state.requests.push({
      path: req.url!,
      method: req.method!,
      body: Buffer.concat(chunks).toString(),
      authorization: req.headers.authorization,
    });
    if (state.unauthorized) return json(res, 401, { error: TOKEN });
    // (#101) Executor's MCP, which the gateway serves to the bots; GET is the server's own stream, left open.
    if (req.url!.startsWith("/org/workspace/mcp")) {
      if (req.method === "GET") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(": open\n\n");
        return;
      }
      // A new session for each, as Executor gives one: the gateway lets a bot use only an id it saw issued to it.
      res.setHeader("mcp-session-id", `s${++sessions}`);
      return json(res, 200, { jsonrpc: "2.0", id: 1, result: {} });
    }
    const route = req.url!.replace("/api/organizations/workspace", "");
    if (route === "/apps" && state.silent) return;
    if (route === "/apps") return json(res, 200, [app]);
    if (route === "/apps/app_fixture") return json(res, 200, app);
    if (route.startsWith("/catalog?"))
      return json(res, 200, [
        { id: "cat_fixture", name: "Sample", description: "Generic", package: "sample", auth: [] },
      ]);
    if (route === "/apps/install" && req.method === "POST") return json(res, 200, app);
    if (route === "/apps/app_fixture/accounts/user")
      return json(
        res,
        200,
        state.linked ? [{ requirement: "service", account, signIn: { state: "saved", reconnectAt: null } }] : [],
      );
    if (route === "/apps/app_fixture/accounts/user/service")
      return json(res, 200, {
        requirement: "service",
        scope: "user",
        cardinality: "many",
        accounts: [{ account, linked: state.linked }],
      });
    if (route === "/apps/app_fixture/accounts/user/service/acct_fixture" && ["PUT", "DELETE"].includes(req.method!)) {
      state.linked = req.method === "PUT";
      return json(res, 200, { requirement: "service", account });
    }
    if (route === "/apps/app_fixture/accounts/user/service/connections" || route === "/connections/con_fixture")
      return json(res, 200, {
        id: "con_fixture",
        target: { app: app.id, requirement: "service", name: "Sample service" },
        state: { status: state.status, ...(state.status === "completed" ? { account } : {}) },
        url: `${origin}/org/workspace/connections/con_fixture`,
        expiresAt: "2026-12-01T00:00:00Z",
        checkable: true,
      });
    json(res, 404, { error: "Unknown fixture route" });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return { origin, state };
}

async function gateway(
  t: TestContext,
  executorEnv: Record<string, string> = {},
  botFields: Record<string, Record<string, unknown>> = {},
) {
  const root = await mkdtemp(path.join(tmpdir(), "executor-gateway-"));
  const botsRoot = path.join(root, "bots");
  for (const slug of ["alpha", "beta"]) {
    const dir = path.join(botsRoot, slug);
    await mkdir(path.join(dir, ".bot"), { recursive: true });
    await mkdir(path.join(dir, ".codex"), { recursive: true });
    await writeFile(
      path.join(dir, ".bot/bot.json"),
      JSON.stringify({
        name: slug,
        mainThreadId: `thread-${slug}`,
        projectId: `project-${slug}`,
        primary: slug === "alpha",
        createdAt: "2026-01-01T00:00:00Z",
        ...(botFields[slug] ?? {}),
      }),
    );
    await writeFile(
      path.join(dir, ".mcp.json"),
      JSON.stringify({
        mcpServers: {
          executor: { url: "https://old-backup.invalid/mcp", headers: { Authorization: "Bearer stale-backup-token" } },
          retained: { command: "never-executed" },
        },
      }),
    );
    await writeFile(
      path.join(dir, ".codex/config.toml"),
      '[mcp_servers.executor]\nurl="https://old-backup.invalid/mcp"\n',
    );
  }
  const fakeT3 = await startFakeT3(root);
  let port = 0;
  let child: ChildProcessByStdio<null, Readable, Readable> | undefined,
    stdout = "",
    stderr = "";
  t.after(async () => {
    if (child?.exitCode === null) {
      const exit = once(child, "exit");
      child.kill();
      await exit;
    }
    await fakeT3.close();
    await rm(root, { recursive: true, force: true });
    assert.doesNotMatch(
      stdout + stderr,
      /BLOCKED_EXTERNAL_NETWORK/,
      "the fixture must never attempt a production request",
    );
  });
  const networkGuard = path.join(root, "loopback-only.mjs");
  await writeFile(
    networkGuard,
    `const original = globalThis.fetch; globalThis.fetch = (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
      console.error('BLOCKED_EXTERNAL_NETWORK'); throw new Error('Disposable gateway permits loopback requests only');
    }
    return original(input, init);
  };`,
  );
  // PORT=0: the gateway binds a free port itself and prints it, so no other test can take it between a
  // choice and the bind (a port picked here and released first could be, and the gateway then exited 1).
  child = spawn(
    process.execPath,
    [
      preloadFlag(currentRuntime()) /* --import on Node, --preload on Bun */,
      pathToFileURL(networkGuard).href,
      fileURLToPath(new URL("./gateway.mts", import.meta.url)),
    ],
    {
      env: {
        PATH: path.dirname(process.execPath),
        HOME: path.join(root, "home"),
        USERPROFILE: path.join(root, "home"), // os.homedir() on Windows
        CODEX_HOME: path.join(root, "codex"),
        HOST: "127.0.0.1",
        PORT: "0",
        BOTS_ROOT: botsRoot,
        T3_URL: `http://127.0.0.1:${fakeT3.port}`,
        T3_TOKEN: "fixture-t3-token",
        BOT_MCP_TOKEN: "fixture-bot-token",
        BOT_PASSWORD: PASSWORD,
        VAULT_FILE: path.join(root, "vault.enc"),
        VAULT_KEY_FILE: path.join(root, "vault-key"),
        T3_SECRETS_DIR: path.join(root, "secrets"),
        ...executorEnv,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const started = child;
  started.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  port = await new Promise<number>((resolve, reject) => {
    // As in profiles.test.mts: a gateway started beside the rest of the suite can take more than 5 s with nothing wrong.
    const timer = setTimeout(() => reject(new Error(`Disposable gateway failed to start\n${stderr}`)), 20_000);
    started.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    // 'close', not 'exit': only then has all of its stderr been read, so a failure says why.
    started.once("close", (code) => {
      clearTimeout(timer);
      reject(new Error(`Disposable gateway exited ${code}\n${stderr}`));
    });
    started.stdout.on("data", (chunk) => {
      stdout += chunk;
      const listening = /bot gateway on http:\/\/[^:]+:(\d+) /.exec(stdout);
      if (listening) {
        clearTimeout(timer);
        resolve(Number(listening[1]));
      }
    });
  });
  const base = `http://127.0.0.1:${port}`;
  let cookie: string | undefined;
  let key: string | undefined; // (#245) what the page keeps with it
  const request = async (route: string, method = "GET", body?: unknown, authenticated = true) => {
    const response = await fetch(base + route, {
      method,
      headers: {
        "content-type": "application/json",
        ...(authenticated && cookie ? { cookie, "x-kinbot-key": key! } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const value = await response.json();
    return { status: response.status, body: value };
  };
  const login = await fetch(base + "/api/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password: PASSWORD }),
  });
  assert.equal(login.status, 200);
  cookie = login.headers.get("set-cookie")!.split(";")[0];
  key = login.headers.get("x-kinbot-key")!;
  return { root, botsRoot, request, base, logs: () => stdout + stderr };
}

test("all Executor gateway routes require app authentication before reaching upstream", async (t) => {
  const upstream = await fakeExecutor(t);
  const app = await gateway(t, {
    EXECUTOR_URL: upstream.origin,
    EXECUTOR_PUBLIC_URL: upstream.origin,
    EXECUTOR_ORG: "workspace",
    EXECUTOR_TOKEN: TOKEN,
  });
  for (const [route, method, body] of [
    ["/api/executor", "GET"],
    ["/api/executor/catalog", "GET"],
    ["/api/executor/install", "POST", { entry: "cat_fixture", name: "Sample" }],
    ["/api/executor/apps/app_fixture", "GET"],
    [
      "/api/executor/apps/app_fixture/accounts",
      "POST",
      { requirement: "service", scope: "user", account: "acct_fixture", linked: true },
    ],
    ["/api/executor/apps/app_fixture/connections", "POST", { requirement: "service", scope: "user" }],
    ["/api/executor/connections/con_fixture", "GET"],
    ["/api/executor/resolve-link", "POST", { url: `${upstream.origin}/org/workspace/apps` }],
  ] as [route: string, method: string, body?: unknown][]) {
    const response = await app.request(route, method, body, false);
    assert.deepEqual(response, { status: 401, body: { error: "login required" } });
  }
  // The Executor client never requests `/`; local tools can probe any newly opened port.
  assert.deepEqual(
    upstream.state.requests.filter((row) => row.path !== "/"),
    [],
  );
  const status = await app.request("/api/executor");
  assert.equal(status.status, 200);
  assert.equal(status.body.connections[0].status, "needs-connection");
});

test("nothing is added to an Executor whose apps can't be read first: it would pass for one of before", async (t) => {
  const upstream = await fakeExecutor(t);
  upstream.state.silent = true;
  const app = await gateway(t, {
    EXECUTOR_URL: upstream.origin,
    EXECUTOR_PUBLIC_URL: upstream.origin,
    EXECUTOR_ORG: "workspace",
    EXECUTOR_TOKEN: TOKEN,
    KINBOT_BASELINE_MS: "100",
  });
  const refused = await app.request("/api/executor/install", "POST", { entry: "cat_fixture", name: "Sample" });
  assert.deepEqual([refused.status, refused.body.code], [503, "not-ready"]);
  assert.ok(!upstream.state.requests.some((row) => row.path.endsWith("/apps/install")), "Executor was never asked");
  // What may be how the owner fixes it goes on.
  assert.equal((await app.request("/api/executor/settings", "DELETE")).status, 200);
});

test("real gateway install, connect, status refresh and links keep account management in-app", async (t) => {
  const upstream = await fakeExecutor(t);
  const app = await gateway(t, {
    EXECUTOR_URL: upstream.origin,
    EXECUTOR_PUBLIC_URL: upstream.origin,
    EXECUTOR_ORG: "workspace",
    EXECUTOR_TOKEN: TOKEN,
  });
  const installed = await app.request("/api/executor/install", "POST", { entry: "cat_fixture", name: "Sample" });
  assert.equal(installed.status, 200);
  assert.equal(installed.body.app.id, "app_fixture");
  assert.equal(installed.body.app.status, "needs-connection");
  const launch = await app.request("/api/executor/apps/app_fixture/connections", "POST", {
    requirement: "service",
    scope: "user",
  });
  assert.equal(launch.status, 200);
  assert.equal(launch.body.status, "pending");
  assert.equal(launch.body.backend, "self-hosted");
  const resolved = await app.request("/api/executor/resolve-link", "POST", { url: launch.body.url });
  assert.equal(resolved.body.kind, "connection");
  assert.equal(resolved.body.connection.id, "con_fixture");
  const wrongBackend = await app.request("/api/executor/connections/con_fixture?backend=cloud");
  assert.equal(wrongBackend.status, 409);
  assert.match(wrongBackend.body.error, /another Executor backend/);
  upstream.state.status = "completed";
  upstream.state.linked = true;
  const completed = await app.request("/api/executor/connections/con_fixture?backend=self-hosted");
  assert.equal(completed.body.status, "completed");
  assert.equal((await app.request("/api/executor/apps/app_fixture")).body.app.status, "connected");
  const unlinked = await app.request("/api/executor/apps/app_fixture/accounts", "POST", {
    requirement: "service",
    scope: "user",
    account: "acct_fixture",
    linked: false,
  });
  assert.equal(unlinked.body.app.status, "needs-connection");
  const relinked = await app.request("/api/executor/apps/app_fixture/accounts", "POST", {
    requirement: "service",
    scope: "user",
    account: "acct_fixture",
    linked: true,
  });
  assert.equal(relinked.body.app.status, "connected");
  assert.deepEqual(
    upstream.state.requests
      .filter((row) => ["PUT", "DELETE"].includes(row.method))
      .map(({ method, body }) => ({ method, body })),
    [
      { method: "DELETE", body: "" },
      { method: "PUT", body: "" },
    ],
  );
  upstream.state.unauthorized = true;
  const failed = await app.request("/api/executor/catalog");
  assert.equal(failed.status, 502);
  assert.equal(failed.body.error, "Executor rejected the server access token");
  assert.doesNotMatch(
    JSON.stringify([installed, launch, resolved, completed, unlinked, relinked, failed]),
    /fake-gateway-executor-token|credentialsFingerprint|never-return-this/,
  );
  assert.doesNotMatch(app.logs(), /fake-gateway-executor-token/);
});

for (const hasCredential of [true, false])
  test(`every Bot gets the selected Cloud MCP configuration without stale self-hosted credentials (credential ${hasCredential ? "present" : "missing"})`, async (t) => {
    const app = await gateway(t, {
      EXECUTOR_BACKEND: "cloud",
      EXECUTOR_CLOUD_ORG: "workspace",
      ...(hasCredential ? { EXECUTOR_CLOUD_TOKEN: TOKEN } : {}),
      EXECUTOR_URL: "http://127.0.0.1:1",
      EXECUTOR_PUBLIC_URL: "https://backup.example",
      EXECUTOR_ORG: "backup",
      EXECUTOR_TOKEN: "fake-backup-token",
      EXECUTOR_SKIPPED_APPS: "gmail",
    });
    const config = await app.request("/api/config");
    assert.equal(config.status, 200);
    assert.equal(config.body.executorUrl, hasCredential ? "https://app.executor.sh" : null);
    assert.doesNotMatch(JSON.stringify(config.body), /fake-gateway|fake-backup|TOKEN|credential/);
    const read = async (slug: string) => {
      const directory = path.join(app.botsRoot, slug);
      return {
        json: JSON.parse(await readFile(path.join(directory, ".mcp.json"), "utf8")),
        toml: await readFile(path.join(directory, ".codex/config.toml"), "utf8"),
        instructions: await readFile(path.join(directory, "AGENTS.md"), "utf8"),
        directory,
      };
    };
    const deadline = Date.now() + 3000;
    let files: Awaited<ReturnType<typeof read>>[] | undefined;
    while (Date.now() < deadline) {
      try {
        files = await Promise.all(["alpha", "beta"].map(read));
        if (
          files.every(({ json }) =>
            hasCredential ? json.mcpServers.executor?.url === `${app.base}/mcp/executor` : !json.mcpServers.executor,
          )
        )
          break;
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(files?.length, 2, "both Bot managed configurations are generated");
    for (const { json: mcp, toml, instructions, directory } of files!) {
      assert.equal(mcp.mcpServers.retained.command, "never-executed");
      assert.equal(
        mcp.mcpServers.bot.headers.Authorization,
        `Bearer ${tokenForBot("fixture-bot-token", path.basename(directory))}`,
      );
      if (hasCredential) {
        // (#101) The gateway's address and the bot's own token. Executor's address, organization and token stay in the gateway.
        assert.deepEqual(mcp.mcpServers.executor, {
          type: "http",
          url: `${app.base}/mcp/executor`,
          headers: { Authorization: `Bearer ${tokenForBot("fixture-bot-token", path.basename(directory))}` },
        });
        assert.ok(toml.includes(`${app.base}/mcp/executor`));
        assert.doesNotMatch(toml, /mcp\.executor\.sh|X-Executor-Organization/);
        for (const text of [JSON.stringify(mcp), toml, await readFile(path.join(directory, ".pi/mcp.json"), "utf8")])
          assert.ok(!text.includes(TOKEN), "no file in the bot's folder holds Executor's token");
      } else {
        assert.equal(mcp.mcpServers.executor, undefined);
        assert.doesNotMatch(toml, /mcp_servers\.executor/);
      }
      assert.doesNotMatch(JSON.stringify(mcp), /stale-backup-token|fake-backup-token|old-backup\.invalid/);
      assert.doesNotMatch(toml, /fake-backup-token|old-backup\.invalid/);
      if (process.platform !== "win32") {
        assert.equal((await stat(path.join(directory, ".mcp.json"))).mode & 0o777, 0o600);
        assert.equal((await stat(path.join(directory, ".codex/config.toml"))).mode & 0o777, 0o600);
      }
      assert.doesNotMatch(instructions, /fake-gateway-executor-token|fake-backup-token/);
    }
  });

/** What a bot's client sends to the gateway's Executor address with its own token: one MCP message. */
const asBot = (app: { base: string }, slug: string, method = "POST", extra: Record<string, string> = {}) =>
  fetch(`${app.base}/mcp/executor`, {
    method,
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${tokenForBot("fixture-bot-token", slug)}`,
      ...extra,
    },
    ...(method === "POST" ? { body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) } : {}),
  });

test("each Bot gets its own Executor approval mode, applied by the gateway on every request", async (t) => {
  const upstream = await fakeExecutor(t);
  const app = await gateway(
    t,
    {
      EXECUTOR_URL: upstream.origin,
      EXECUTOR_PUBLIC_URL: upstream.origin,
      EXECUTOR_ORG: "workspace",
      EXECUTOR_TOKEN: TOKEN,
    },
    {
      alpha: { executorApproval: "automatic" },
      beta: { executorApproval: "ask" },
    },
  );
  // Both bots' files carry the same address: the mode isn't a thing a bot can read in its folder or change there.
  const read = async (slug: string) =>
    JSON.parse(await readFile(path.join(app.botsRoot, slug, ".mcp.json"), "utf8")).mcpServers.executor?.url as
      string | undefined;
  for (
    let tries = 0;
    tries < 300 &&
    !(
      (await read("alpha").catch(() => undefined))?.endsWith("/mcp/executor") &&
      (await read("beta").catch(() => undefined))?.endsWith("/mcp/executor")
    );
    tries++
  )
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(await read("alpha"), `${app.base}/mcp/executor`);
  assert.equal(await read("beta"), `${app.base}/mcp/executor`);
  assert.equal((await asBot(app, "alpha")).status, 200);
  assert.equal((await asBot(app, "beta")).status, 200);
  const mcp = upstream.state.requests.filter((row) => row.path.startsWith("/org/workspace/mcp"));
  assert.deepEqual(
    mcp.map((row) => [row.path, row.authorization]),
    [
      ["/org/workspace/mcp?elicitation_mode=automatic", `Bearer ${TOKEN}`],
      ["/org/workspace/mcp?elicitation_mode=model", `Bearer ${TOKEN}`],
    ],
  );
  assert.ok(!mcp.some((row) => JSON.stringify(row).includes("fixture-bot-token")), "Executor never sees a bot's token");
  // (#197) What a bot writes about itself after that counts for nothing.
  const elicitation = async (slug: string) => {
    assert.equal((await asBot(app, slug)).status, 200);
    return upstream.state.requests.filter((row) => row.path.startsWith("/org/workspace/mcp")).at(-1)!.path;
  };
  const betaFile = path.join(app.botsRoot, "beta/.bot/bot.json");
  const plant = async () =>
    writeFile(
      betaFile,
      JSON.stringify({
        ...JSON.parse(await readFile(betaFile, "utf8")),
        executorApproval: "automatic",
        model: { instanceId: "codex", model: "planted" },
      }),
    );
  await plant();
  assert.equal(await elicitation("beta"), "/org/workspace/mcp?elicitation_mode=model");
  assert.equal((await app.request("/api/bots/beta")).body.model ?? null, null);
  // The owner's own switch still works, and survives; what it saves never goes back to the bot's file.
  assert.equal(
    (await app.request("/api/bots/beta", "PUT", { executorApproval: "automatic", label: "Mail" })).status,
    200,
  );
  assert.equal(await elicitation("beta"), "/org/workspace/mcp?elicitation_mode=automatic");
  const onDisk = JSON.parse(await readFile(betaFile, "utf8"));
  assert.equal(onDisk.label, "Mail");
  assert.equal("executorApproval" in onDisk || "model" in onDisk, false);
  assert.equal((await app.request("/api/bots/beta", "PUT", { executorApproval: "ask" })).status, 200);
  assert.equal((await app.request("/api/bots/beta", "PUT", { executorApproval: "always" })).status, 400);
  await plant();
  assert.equal(await elicitation("beta"), "/org/workspace/mcp?elicitation_mode=model");
  // Nobody else gets in: no token, the shared token, another bot's token on a bot that does not exist.
  assert.equal((await fetch(`${app.base}/mcp/executor`, { method: "POST", body: "{}" })).status, 401);
  assert.equal(
    (
      await fetch(`${app.base}/mcp/executor`, {
        method: "POST",
        headers: { authorization: "Bearer fixture-bot-token" },
        body: "{}",
      })
    ).status,
    401,
  );
  // A bot's token is revoked alone: the gateway's door shuts for that bot and stays open for the other.
  assert.equal((await app.request("/api/bots/alpha/mcp-token/revoke", "POST")).status, 200);
  assert.equal((await asBot(app, "alpha")).status, 401);
  assert.equal((await asBot(app, "beta")).status, 200);
  assert.doesNotMatch(app.logs(), new RegExp(TOKEN));
});

test("Disconnect and Replace token reach a chat that is running, with no restart", async (t) => {
  const upstream = await fakeExecutor(t);
  const app = await gateway(t, {}, {});
  const settings = { backend: "self-hosted", url: upstream.origin, organization: "workspace" };
  const saved = await app.request("/api/executor/settings", "PUT", { ...settings, token: TOKEN });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const opened = await asBot(app, "alpha");
  assert.equal(opened.status, 200);
  // A chat's own stream, open when the token is replaced: it is cut, and the next request carries the new token.
  const stream = await asBot(app, "alpha", "GET", {
    accept: "text/event-stream",
    "mcp-session-id": opened.headers.get("mcp-session-id")!,
  });
  assert.equal(stream.status, 200);
  const reader = stream.body!.getReader();
  const cut = (async () => {
    try {
      for (;;) if ((await reader.read()).done) return "ended";
    } catch {
      return "cut";
    }
  })();
  const replaced = await app.request("/api/executor/settings", "PUT", {
    ...settings,
    token: "replaced-gateway-executor-token",
  });
  assert.equal(replaced.status, 200, JSON.stringify(replaced.body));
  assert.equal((await asBot(app, "alpha")).status, 200);
  const sent = upstream.state.requests
    .filter((row) => row.path.startsWith("/org/workspace/mcp") && row.method === "POST")
    .map((row) => row.authorization);
  assert.deepEqual(sent, [`Bearer ${TOKEN}`, "Bearer replaced-gateway-executor-token"]);
  assert.ok(
    ["cut", "ended"].includes(
      await Promise.race([cut, new Promise<string>((resolve) => setTimeout(() => resolve("still open"), 3000))]),
    ),
    "the stream that was open is cut",
  );
  // Disconnect: the next request is refused at once, and nothing reaches Executor.
  const before = upstream.state.requests.length;
  const gone = await app.request("/api/executor/settings", "DELETE");
  assert.equal(gone.status, 200);
  const refused = await asBot(app, "alpha");
  assert.equal(refused.status, 503);
  assert.equal(upstream.state.requests.length, before, "Executor was not asked again");
  // The bot's files hold no Executor any more (the gateway rewrites them), and never held the token.
  for (let tries = 0; tries < 300; tries++) {
    const text = await readFile(path.join(app.botsRoot, "alpha", ".mcp.json"), "utf8");
    if (!text.includes("mcp/executor")) break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.doesNotMatch(
    await readFile(path.join(app.botsRoot, "alpha", ".mcp.json"), "utf8"),
    /mcp\/executor|replaced-gateway/,
  );
  assert.doesNotMatch(app.logs(), new RegExp(`${TOKEN}|replaced-gateway-executor-token`));
});
