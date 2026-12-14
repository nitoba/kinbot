// (#306 stage 0.3) The Vault items each bot may use: kept in the keys' folder, "all" for the bots of an install from before.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { createVaultAccess, createVaultAccessRoutes, mayUse, parseGrant } from "./vault-access.mts";

async function dir(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), "vault-access-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return path.join(root, "vault-access.json");
}

test("an install from before keeps every item for its bots; a bot made after starts with none", async (t) => {
  const file = await dir(t);
  const access = createVaultAccess({ file });
  assert.equal(await access.itemsFor("atlas"), "all", "no file yet: as before");
  assert.equal(await access.seed(["atlas", "dev"]), true);
  assert.equal(await access.seed(["atlas", "dev", "late"]), false, "seeded once");
  assert.equal(await access.itemsFor("atlas"), "all");
  assert.equal(await access.itemsFor("dev"), "all");
  assert.deepEqual(await access.itemsFor("nova"), [], "a bot made after the first start");
  if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o077, 0, "mode 600");
  await access.set("nova", ["b-2", "a-1", "a-1"]);
  assert.deepEqual(await createVaultAccess({ file }).itemsFor("nova"), ["a-1", "b-2"], "kept across a restart");
  await access.add("nova", "c-3");
  await access.add("atlas", "c-3");
  assert.deepEqual(await access.itemsFor("nova"), ["a-1", "b-2", "c-3"], "an item it saved is its own");
  assert.equal(await access.itemsFor("atlas"), "all");
  await access.forget("nova");
  assert.deepEqual(await access.itemsFor("nova"), [], "a deleted bot's list goes with it");
});

test("a new install writes an empty list at its first start", async (t) => {
  const file = await dir(t);
  const access = createVaultAccess({ file });
  assert.equal(await access.seed([]), true);
  assert.deepEqual(await access.itemsFor("first"), []);
});

test("a file that can't be read gives nobody anything, and a write checks the keys' folder first", async (t) => {
  const file = await dir(t);
  const lines: string[] = [];
  await writeFile(file, "{ not json", { mode: 0o600 });
  const access = createVaultAccess({ file, log: (line) => lines.push(line) });
  assert.deepEqual(await access.itemsFor("atlas"), []);
  assert.equal(await access.seed(["atlas"]), false, "never written over from a guess at start");
  assert.ok(lines.some((line) => /no bot may use Vault items/.test(line)));
  const guarded = createVaultAccess({
    file,
    beforeWrite: () => {
      throw new Error("not the real keys' folder");
    },
  });
  await assert.rejects(guarded.set("atlas", "all"), /real keys' folder/);
  assert.equal(await readFile(file, "utf8"), "{ not json");
});

test("grants: all, or a list of ids; anything else is refused", () => {
  assert.equal(parseGrant("all"), "all");
  assert.deepEqual(parseGrant(["x", "x"]), ["x"]);
  assert.equal(parseGrant("some"), null);
  assert.equal(parseGrant(["../x"]), null);
  assert.equal(parseGrant([7]), null);
  assert.equal(mayUse("all", "x"), true);
  assert.equal(mayUse(["x"], "y"), false);
});

test("GET and PUT /api/bots/:slug/vault: same origin, a known bot, a grant", async (t) => {
  const file = await dir(t);
  const access = createVaultAccess({ file });
  await access.seed([]);
  const audited: string[] = [];
  const routes = createVaultAccessRoutes({
    access,
    send: (res, status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    },
    readBody: async (req) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      return JSON.parse(Buffer.concat(chunks).toString() || "{}");
    },
    requireJson: () => {},
    checkOrigin: (req) => req.headers.origin !== "https://evil.example",
    getBot: async (slug) => (slug === "atlas" ? { slug } : null),
    audit: (slug, grant) => audited.push(`${slug}:${grant === "all" ? "all" : grant.join(",")}`),
  });
  const server = http.createServer(
    (req, res) => void routes.handle(req, res, new URL(req.url!, "http://x")).then((done) => done || res.end()),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, slug: string, body?: unknown, headers: Record<string, string> = {}) => {
    const response = await fetch(`${base}/api/bots/${slug}/vault`, {
      method,
      headers: { "content-type": "application/json", ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() };
  };
  assert.deepEqual(await call("GET", "atlas"), { status: 200, body: { items: [] } });
  assert.equal((await call("GET", "ghost")).status, 404);
  assert.deepEqual(await call("PUT", "atlas", { items: ["id-1"] }), { status: 200, body: { items: ["id-1"] } });
  assert.equal((await call("PUT", "atlas", { items: "some" })).status, 400);
  assert.equal((await call("PUT", "atlas", { items: "all" }, { origin: "https://evil.example" })).status, 403);
  assert.deepEqual(await access.itemsFor("atlas"), ["id-1"]);
  assert.deepEqual(audited, ["atlas:id-1"]);
});
