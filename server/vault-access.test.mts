// (#306 stage 0.3) The Vault items each bot may use: kept in the keys' folder, "all" for the bots of an install from before.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { createVaultAccess, createVaultAccessRoutes, mayUse, parseGrant, type VaultAccess } from "./vault-access.mts";

async function dir(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), "vault-access-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return path.join(root, "vault-access.json");
}

const itemIds = async () => ["a", "b", "c"];
const made = (times: Record<string, number>) => async (slug: string) => times[slug] ?? null;

test("an install from before keeps every item for its bots; a bot made after starts with none", async (t) => {
  const file = await dir(t);
  const bots = ["atlas", "dev"];
  const access = createVaultAccess({ file, existingBots: async () => bots });
  assert.equal(await access.itemsFor("atlas"), "all", "no file yet: as before");
  assert.equal(await access.seed(), true);
  bots.push("late");
  assert.equal(await access.seed(), false, "seeded once");
  assert.equal(await access.itemsFor("atlas"), "all");
  assert.equal(await access.itemsFor("dev"), "all");
  assert.deepEqual(await access.itemsFor("nova"), [], "a bot made after the first start");
  if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o077, 0, "mode 600");
  await access.set("nova", ["b-2", "a-1", "a-1"]);
  assert.deepEqual(
    await createVaultAccess({ file, existingBots: async () => [] }).itemsFor("nova"),
    ["a-1", "b-2"],
    "kept across a restart",
  );
  await access.add("nova", "c-3");
  await access.add("atlas", "c-3");
  assert.deepEqual(await access.itemsFor("nova"), ["a-1", "b-2", "c-3"], "an item it saved is its own");
  assert.equal(await access.itemsFor("atlas"), "all");
  await access.forget("nova");
  assert.deepEqual(await access.itemsFor("nova"), [], "a deleted bot's list goes with it");
});

test("a new install writes an empty list at its first start", async (t) => {
  const file = await dir(t);
  const access = createVaultAccess({ file, existingBots: async () => [] });
  assert.equal(await access.seed(), true);
  assert.deepEqual(await access.itemsFor("first"), []);
});

test("with no file yet (the first start couldn't write it), a change seeds first: the other bots keep every item", async (t) => {
  for (const change of [
    (access: VaultAccess) => access.add("nova", "id-1"),
    (access: VaultAccess) => access.set("nova", ["id-1"]),
  ]) {
    const file = await dir(t);
    const access = createVaultAccess({ file, existingBots: async () => ["atlas", "dev"] });
    await change(access);
    assert.equal(await access.itemsFor("atlas"), "all", "never dropped to none");
    assert.equal(await access.itemsFor("dev"), "all");
    assert.deepEqual(await access.itemsFor("nova"), ["id-1"]);
    assert.ok(JSON.parse(await readFile(file, "utf8")).seededAt, "and the time of the seed is kept");
  }
  // Without the list of bots, nothing is written from a guess: the change is refused.
  const file = await dir(t);
  const access = createVaultAccess({
    file,
    existingBots: async () => {
      throw new Error("bots' folder unreadable");
    },
  });
  await assert.rejects(access.add("nova", "id-1"), /unreadable/);
  await assert.rejects(stat(file), { code: "ENOENT" });
  assert.equal(await access.itemsFor("atlas"), "all", "still as before");
});

test("a bot first seen after the seed whose folder is older than it had every item, and keeps them; a newer one has none", async (t) => {
  const file = await dir(t);
  const times: Record<string, number> = { hidden: Date.now() - 86_400_000, stray: Date.now() + 60_000 };
  const access = createVaultAccess({ file, existingBots: async () => ["atlas"], createdAt: made(times) });
  await access.seed();
  // Not listed at the seed (its bot.json couldn't be read, its disk wasn't mounted), but its folder was made before.
  assert.equal(await access.itemsFor("hidden"), "all");
  await access.add("hidden", "id-1");
  assert.equal(await access.itemsFor("hidden"), "all", "a save doesn't narrow it");
  // Made after the seed without being written down (an older Kinbot put back, a folder a bot made): none.
  assert.deepEqual(await access.itemsFor("stray"), []);
  assert.deepEqual(await access.itemsFor("unknown"), [], "no folder: none");
  // A bot this version made is written down with none, whatever its folder's time says.
  times.nova = Date.now() - 86_400_000;
  await access.set("nova", []);
  assert.deepEqual(await access.itemsFor("nova"), []);
  // A file from before the time was kept: no guess at all.
  await writeFile(file, JSON.stringify({ version: 1, bots: { atlas: "all" } }));
  assert.deepEqual(await access.itemsFor("hidden"), []);
});

test("the owner's save keeps an item the bot saved while the dialog was open", async (t) => {
  const file = await dir(t);
  const access = createVaultAccess({ file, existingBots: async () => ["atlas"] });
  await access.seed();
  await access.set("nova", ["a"]);
  await access.add("nova", "c"); // saved by the bot while the owner looks at a, b
  assert.deepEqual(await access.set("nova", ["b"], { shown: ["a", "b"] }), ["b", "c"]);
  assert.deepEqual(await access.set("nova", ["b"]), ["b"], "without `shown`, the list as sent");
  // A bot with every item, narrowed: the items made since the dialog opened stay.
  assert.deepEqual(await access.set("atlas", ["a"], { shown: ["a", "b"], itemIds }), ["a", "c"]);
  assert.equal(await access.set("nova", "all", { shown: ["a"] }), "all");
});

test("a file that can't be read gives nobody anything and is never written over; a write checks the keys' folder first", async (t) => {
  const file = await dir(t);
  const lines: string[] = [];
  await writeFile(file, "{ not json", { mode: 0o600 });
  const access = createVaultAccess({ file, existingBots: async () => ["atlas"], log: (line) => lines.push(line) });
  assert.deepEqual(await access.itemsFor("atlas"), []);
  assert.equal(await access.seed(), false, "never written over from a guess at start");
  await assert.rejects(access.add("atlas", "id-1"), /couldn't read/);
  await assert.rejects(access.set("atlas", "all"), /couldn't read/);
  assert.equal(await readFile(file, "utf8"), "{ not json");
  assert.ok(lines.some((line) => /no bot may use Vault items/.test(line)));
  const good = await dir(t);
  const guarded = createVaultAccess({
    file: good,
    existingBots: async () => [],
    beforeWrite: () => {
      throw new Error("not the real keys' folder");
    },
  });
  await assert.rejects(guarded.set("atlas", "all"), /real keys' folder/);
  await assert.rejects(stat(good), { code: "ENOENT" });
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
  const access = createVaultAccess({ file, existingBots: async () => [] });
  await access.seed();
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
    itemIds: async () => ["id-1", "id-2", "id-3"],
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
  await access.add("atlas", "id-3"); // the bot saves one while the dialog shows id-1 and id-2
  assert.deepEqual(await call("PUT", "atlas", { items: ["id-2"], shown: ["id-1", "id-2"] }), {
    status: 200,
    body: { items: ["id-2", "id-3"] },
  });
  assert.equal((await call("PUT", "atlas", { items: ["id-2"], shown: "all" })).status, 400);
  assert.equal((await call("PUT", "atlas", { items: ["id-2"], shown: ["../x"] })).status, 400);
  assert.deepEqual(audited, ["atlas:id-1", "atlas:id-2,id-3"]);
});
