// fork: which bots get Executor (issue #82, part 2): kept as the bots that don't, in the keys' folder, and through the routes.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { createConnectorBotsRoutes, createConnectorBotsStore, parseConnectorBots } from "./fork-connector-bots.mts";

async function dir(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), "connector-bots-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, file: path.join(root, "connectors.json") };
}

test("a bot gets Executor unless it is on the list of the ones that don't, so a bot made later gets it", async (t) => {
  const d = await dir(t);
  const store = createConnectorBotsStore(d.file);
  assert.equal(store.executorFor("atlas"), true);
  await store.setExecutorExcept(["dev", "atlas", "dev", "Not A Slug!", 7 as never]);
  assert.deepEqual(
    store.read(),
    { executor: { except: ["atlas", "dev"] }, denied: false },
    "sorted, no repeats, only names a bot can have",
  );
  assert.equal(store.executorFor("atlas"), false);
  assert.equal(store.executorFor("brand-new-bot"), true);
  if (process.platform !== "win32") assert.equal((await stat(d.file)).mode & 0o077, 0, "mode 600");
  assert.deepEqual(
    createConnectorBotsStore(d.file).read(),
    { executor: { except: ["atlas", "dev"] }, denied: false },
    "kept across a restart",
  );
  await store.forget("atlas");
  assert.deepEqual(
    createConnectorBotsStore(d.file).read().executor.except,
    ["dev"],
    "a deleted bot takes its entry with it",
  );
  assert.deepEqual(parseConnectorBots("garbage"), { executor: { except: [] } });
});

test("a write checks the keys' folder first, a link at the file is replaced and never followed or read", async (t) => {
  const d = await dir(t);
  let refuse = true;
  const guarded = createConnectorBotsStore(d.file, {
    beforeWrite: () => {
      if (refuse) throw new Error("the keys' folder became a link");
    },
  });
  await assert.rejects(guarded.setExecutorExcept(["dev"]), /became a link/);
  assert.equal(guarded.read().executor.except.length, 0);
  refuse = false;
  const target = path.join(d.root, "elsewhere.json");
  await writeFile(target, JSON.stringify({ executor: { except: ["planted"] } }), { mode: 0o600 });
  await symlink(target, d.file);
  const store = createConnectorBotsStore(d.file, { warn: () => {} });
  assert.deepEqual(store.read().executor.except, [], "a planted link is not read");
  await store.setExecutorExcept(["dev"]);
  assert.equal((await lstat(d.file)).isSymbolicLink(), false);
  assert.deepEqual(
    JSON.parse(await readFile(target, "utf8")).executor.except,
    ["planted"],
    "what it pointed at is untouched",
  );
  await mkdir(path.join(d.root, "x"));
});

test("a refused connectors.json (mode 644, or a link) never gives every bot Executor: last list kept, else nobody", async (t) => {
  if (process.platform === "win32") return;
  const d = await dir(t);
  const warnings: string[] = [];
  const store = createConnectorBotsStore(d.file, { warn: (m) => warnings.push(m) });
  await store.setExecutorExcept(["dev"]);
  assert.equal(store.executorFor("dev"), false);
  assert.equal(store.executorFor("atlas"), true);

  await chmod(d.file, 0o644);
  assert.equal(store.executorFor("dev"), false, "the last list is kept while the file is refused");
  assert.equal(store.executorFor("atlas"), true);
  assert.equal(warnings.length, 1, "says so once, never repeats on every bot");
  assert.match(warnings[0], /last list is kept/);

  // a new process has no last list: nobody gets it, and the page is told
  const fresh = createConnectorBotsStore(d.file, { warn: (m) => warnings.push(m) });
  assert.equal(fresh.executorFor("atlas"), false);
  assert.equal(fresh.executorFor("dev"), false);
  assert.equal(fresh.read().denied, true);
  assert.match(warnings.at(-1)!, /no bot gets Executor/);

  // the same for a link planted where the file is
  await rm(d.file);
  const target = path.join(d.root, "elsewhere.json");
  await writeFile(target, JSON.stringify({ executor: { except: [] } }), { mode: 0o600 });
  await symlink(target, d.file);
  const linked = createConnectorBotsStore(d.file, { warn: () => {} });
  assert.equal(linked.executorFor("atlas"), false, "a link is a refusal, not 'nobody chose'");
  assert.equal(linked.read().denied, true);

  // a refused file is not rewritten from a guess when a bot is deleted
  await linked.forget("atlas");
  assert.equal((await lstat(d.file)).isSymbolicLink(), true);

  // a saved choice repairs it
  await linked.setExecutorExcept(["dev"]);
  assert.equal(linked.read().denied, false);
  assert.equal(linked.executorFor("atlas"), true);
  assert.equal(linked.executorFor("dev"), false);

  // a missing file is the only "nobody chose yet"
  await rm(d.file);
  assert.equal(createConnectorBotsStore(d.file).executorFor("atlas"), true);
});

test("saving and forgetting at the same time can't undo each other", async (t) => {
  const d = await dir(t);
  const store = createConnectorBotsStore(d.file);
  await store.setExecutorExcept(["a", "b", "c"]);
  await Promise.all([store.forget("a"), store.forget("b"), store.forget("c"), store.setExecutorExcept(["z", "a"])]);
  // run in order: forgets first, then the explicit choice wins
  assert.deepEqual(store.read().executor.except, ["a", "z"]);
  const second = createConnectorBotsStore(d.file);
  await Promise.all([second.forget("a"), second.forget("z")]);
  assert.deepEqual(second.read().executor.except, [], "both removals kept");
});

async function serve(t: TestContext, { origin = true } = {}) {
  const d = await dir(t);
  const store = createConnectorBotsStore(d.file);
  let changes = 0;
  const routes = createConnectorBotsRoutes({
    store,
    codexUnresolved: async () => [{ name: "tool", command: "nothing-like-it" }],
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
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };
  return { call, store, changes: () => changes };
}

test("the routes read and change the choice, tell the gateway, and name the commands Codex can't start", async (t) => {
  const s = await serve(t);
  assert.deepEqual((await s.call("GET", "/api/connectors/bots")).body, {
    executor: { except: [] },
    denied: false,
    codex: { unresolved: [{ name: "tool", command: "nothing-like-it" }] },
  });
  const saved = await s.call("PUT", "/api/connectors/executor-bots", { except: ["dev"] });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body, { executor: { except: ["dev"] } });
  assert.equal(s.changes(), 1);
  assert.equal(s.store.executorFor("dev"), false);
  assert.equal((await s.call("PUT", "/api/connectors/executor-bots", { except: "dev" })).status, 400);
  assert.equal((await s.call("PUT", "/api/connectors/executor-bots", { except: ["../x"] })).status, 400);
  assert.equal(s.changes(), 1);
});

test("a change from another origin is refused and saves nothing", async (t) => {
  const s = await serve(t, { origin: false });
  assert.equal((await s.call("PUT", "/api/connectors/executor-bots", { except: ["dev"] })).status, 403);
  assert.equal(s.store.executorFor("dev"), true);
  assert.equal(s.changes(), 0);
});
