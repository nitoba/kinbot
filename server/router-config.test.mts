// (#125) What the router's setup accepts and how it is kept. The seal, the key's reach, the daily count.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  createRouterStore,
  parseAddress,
  parseKey,
  parsePlacement,
  parseProvider,
  sameService,
} from "./router-config.mts";
import { keyHint, requestPreview, withKey } from "../shared/router.mts";

const KEY = "sk-or-v1-abcdefghijklmnop7f2a";

async function scratch() {
  const dir = await mkdtemp(path.join(tmpdir(), "router-config-"));
  return { dir, done: () => rm(dir, { recursive: true, force: true }) };
}

test("a built-in provider needs only a vendor; custom and local say where and how", () => {
  assert.deepEqual(parseProvider({ kind: "builtin", vendor: "openrouter", model: "typesafe/jev-1.14" }), {
    kind: "builtin",
    vendor: "openrouter",
    model: "typesafe/jev-1.14",
  });
  assert.equal((parseProvider({ kind: "builtin", vendor: "gemini" }) as { model: string }).model, "gemini-decision-1");
  assert.throws(() => parseProvider({ kind: "builtin", vendor: "evil" }), /listed providers/);
  const custom = parseProvider({
    kind: "custom",
    url: "https://decide.example.com/v1/systemone",
    protocol: "systemone",
    placement: { in: "header", name: "x-api-key", scheme: "raw" },
  });
  assert.equal(custom.kind === "custom" && custom.model, "jev-latest");
  assert.throws(
    () =>
      parseProvider({
        kind: "custom",
        url: "https://x.example.com/",
        protocol: "carrier-pigeon",
        placement: { in: "header", name: "a", scheme: "raw" },
      }),
    /speaks/,
  );
  assert.throws(() => parseProvider({ kind: "nope" }), /built in, custom or on this computer/);
});

test("an address is https, or http only on this computer or the home network, with no user in it", () => {
  assert.equal(parseAddress("https://decide.example.com/v1/x", { local: false }), "https://decide.example.com/v1/x");
  assert.equal(
    parseAddress("http://localhost:1234/v1/systemone", { local: true }),
    "http://localhost:1234/v1/systemone",
  );
  assert.equal(parseAddress("http://192.168.1.20:8080/x", { local: false }), "http://192.168.1.20:8080/x");
  for (const bad of ["http://example.com/x", "ftp://example.com/x", "not a url", "https://user:pass@example.com/x", ""])
    assert.throws(() => parseAddress(bad, { local: false }), Error, bad);
  assert.throws(() => parseAddress("https://example.com/x", { local: true }), /On this computer/);
});

test("the key's place is a real header or parameter name, never one that would break the request", () => {
  assert.deepEqual(parsePlacement({ in: "header", name: "X-Api-Key", scheme: "raw" }), {
    in: "header",
    name: "X-Api-Key",
    scheme: "raw",
  });
  assert.deepEqual(parsePlacement({ in: "query", name: "key", scheme: "Bearer" }), {
    in: "query",
    name: "key",
    scheme: "raw",
  });
  assert.deepEqual(parsePlacement({ in: "header", name: "authorization", scheme: "prefix", prefix: "Api-Key" }), {
    in: "header",
    name: "authorization",
    scheme: "prefix",
    prefix: "Api-Key",
  });
  for (const name of ["Host", "content-length", "Content-Type", "cookie", "transfer-encoding", "connection"])
    assert.throws(() => parsePlacement({ in: "header", name, scheme: "raw" }), /can't go in/);
  assert.throws(() => parsePlacement({ in: "header", name: "bad name\r\nx: y", scheme: "raw" }), /can't be used/);
  assert.throws(() => parsePlacement({ in: "header", name: "authorization", scheme: "prefix" }), /before the key/);
  assert.throws(() => parsePlacement({ in: "somewhere", name: "x" }), /header or the address/);
});

test("a key has no space or control character and isn't long", () => {
  assert.equal(parseKey("  abc123  "), "abc123");
  assert.equal(parseKey(""), null);
  assert.equal(parseKey(undefined), null);
  for (const bad of ["a b", "a\nb", "x".repeat(513), 5]) assert.throws(() => parseKey(bad), /API key/);
});

test("the preview is what is sent, with the key only by its hint", () => {
  assert.equal(keyHint(KEY), "sk-or-…7f2a");
  assert.equal(keyHint("short"), "…");
  const lines = requestPreview(
    {
      kind: "custom",
      url: "https://decide.mycompany.dev/v1/systemone",
      protocol: "systemone",
      model: "m",
      placement: { in: "header", name: "x-api-key", scheme: "raw" },
    },
    "sk-live-…7f2a",
  );
  assert.deepEqual(lines, [
    "POST https://decide.mycompany.dev/v1/systemone",
    "x-api-key: sk-live-…7f2a",
    "content-type: application/json",
  ]);
  assert.deepEqual(
    requestPreview(
      { kind: "local", url: "http://localhost:1234/v1/systemone", protocol: "systemone", model: "m" },
      null,
    ),
    ["POST http://localhost:1234/v1/systemone", "(no key)", "content-type: application/json"],
  );
  const query = requestPreview(
    {
      kind: "custom",
      url: "https://a.example.com/x",
      protocol: "systemone",
      model: "m",
      placement: { in: "query", name: "key", scheme: "raw" },
    },
    "k-…1234",
  );
  assert.match(query[0]!, /^POST https:\/\/a\.example\.com\/x\?key=/);
  // The preview and the real call share one function, so they can't drift.
  const real = withKey("https://a.example.com/x", "SECRET", {
    in: "header",
    name: "Authorization",
    scheme: "prefix",
    prefix: "Api-Key",
  });
  assert.equal(real.headers.authorization, "Api-Key SECRET");
});

test("the setup is sealed on disk and the page can read everything but the key", async (t) => {
  const { dir, done } = await scratch();
  t.after(done);
  const file = path.join(dir, "router.json");
  let checked = 0;
  const store = createRouterStore({
    file,
    keyFile: path.join(dir, ".vault-key"),
    beforeWrite: () => void (checked += 1),
  });
  assert.equal((await store.open()).state, "none");
  await store.save({ kind: "builtin", vendor: "openrouter", model: "typesafe/jev-1.14" }, KEY, {
    ms: 180,
    at: "2026-12-08T10:00:00.000Z",
  });
  assert.ok(checked >= 1, "the keys' folder is checked before every write");
  const text = await readFile(file, "utf8");
  assert.ok(!text.includes(KEY) && !text.includes("abcdefghijklmnop"), "the key isn't on disk in the clear");
  assert.ok(text.includes("sk-or-…7f2a"), "the card keeps only the hint");
  if (process.platform !== "win32") assert.equal(((await stat(file)).mode & 0o777).toString(8), "600");
  const shown = store.shown();
  assert.equal(shown.provider?.label, "OpenRouter");
  assert.equal(shown.provider?.keyHint, "sk-or-…7f2a");
  assert.ok(!JSON.stringify(shown).includes(KEY));
  assert.equal(shown.lastTest?.ms, 180);
  // A new store on the same files (a restart) opens it.
  const again = createRouterStore({ file, keyFile: path.join(dir, ".vault-key") });
  const opened = await again.open();
  assert.equal(opened.state === "ready" && opened.setup.key, KEY);
});

test("a seal that won't open (Kinbot moved to another computer) is 'unreadable', and the card still names the provider", async (t) => {
  const { dir, done } = await scratch();
  t.after(done);
  const file = path.join(dir, "router.json");
  const store = createRouterStore({ file, keyFile: path.join(dir, ".vault-key") });
  await store.save({ kind: "builtin", vendor: "openai", model: "gpt-6-luna" }, KEY, {
    ms: 90,
    at: "2026-12-08T10:00:00.000Z",
  });
  await rm(path.join(dir, ".vault-key"));
  await writeFile(path.join(dir, ".vault-key"), Buffer.alloc(32, 7)); // another computer's key
  const moved = createRouterStore({ file, keyFile: path.join(dir, ".vault-key") });
  assert.equal((await moved.open()).state, "unreadable");
  assert.equal(moved.shown().provider?.label, "OpenAI");
  // Pasting the key again fixes it.
  await moved.save({ kind: "builtin", vendor: "openai", model: "gpt-6-luna" }, KEY, {
    ms: 90,
    at: "2026-12-08T10:00:00.000Z",
  });
  assert.equal((await moved.open()).state, "ready");
});

test("a file that is damaged or open to others is ignored, never half used", async (t) => {
  const { dir, done } = await scratch();
  t.after(done);
  const file = path.join(dir, "router.json");
  await writeFile(file, "{ not json", { mode: 0o600 });
  const warnings: string[] = [];
  const store = createRouterStore({ file, keyFile: path.join(dir, ".vault-key"), warn: (line) => warnings.push(line) });
  assert.equal((await store.open()).state, "none");
  assert.equal(warnings.length, 1);
  await writeFile(file, JSON.stringify({ version: 1, limit: 500, sealed: null }), { mode: 0o644 });
  const open = createRouterStore({ file, keyFile: path.join(dir, ".vault-key") });
  assert.equal(open.shown().provider, null, "a file group or others can read isn't one the gateway wrote");
});

test("a saved key is reused only for the same service, never handed to another", async (t) => {
  const { dir, done } = await scratch();
  t.after(done);
  const store = createRouterStore({ file: path.join(dir, "router.json"), keyFile: path.join(dir, ".vault-key") });
  const mine = {
    kind: "custom" as const,
    url: "https://decide.example.com/v1/x",
    protocol: "systemone" as const,
    model: "m",
    placement: { in: "header" as const, name: "x-api-key", scheme: "raw" as const },
  };
  await store.save(mine, KEY, { ms: 1, at: "x" });
  assert.equal(await store.savedKeyFor({ ...mine, model: "other" }), KEY);
  assert.equal(await store.savedKeyFor({ ...mine, url: "https://decide.example.com/other" }), KEY, "the same host");
  assert.equal(
    await store.savedKeyFor({ ...mine, url: "https://evil.example.net/v1/x" }),
    null,
    "another host never gets it",
  );
  assert.equal(await store.savedKeyFor({ kind: "builtin", vendor: "openai", model: "gpt-6-luna" }), null);
  assert.equal(
    sameService({ kind: "builtin", vendor: "openai", model: "a" }, { kind: "builtin", vendor: "gemini", model: "a" }),
    false,
  );
  // The key's place counts too: moving it from a header into the address (where logs keep it), another header, another scheme.
  assert.equal(await store.savedKeyFor({ ...mine, placement: { in: "query", name: "key", scheme: "raw" } }), null);
  assert.equal(await store.savedKeyFor({ ...mine, placement: { ...mine.placement, name: "x-other" } }), null);
  assert.equal(await store.savedKeyFor({ ...mine, placement: { ...mine.placement, scheme: "Bearer" } }), null);
  assert.equal(
    await store.savedKeyFor({
      ...mine,
      placement: { in: "header", name: "x-api-key", scheme: "prefix", prefix: "Api-Key" },
    }),
    null,
  );
  assert.equal(
    await store.savedKeyFor({ ...mine, placement: { ...mine.placement, name: "X-API-KEY" } }),
    KEY,
    "a header name is not case sensitive",
  );
  assert.equal(
    await store.savedKeyFor({ ...mine, url: "http://decide.example.com/v1/x" }),
    null,
    "nor over another scheme",
  );
  await assert.rejects(
    store.save({ kind: "builtin", vendor: "openai", model: "gpt-6-luna" }, null, { ms: 1, at: "x" }),
    /Paste the API key/,
  );
});

test("the daily count is kept across restarts, resets with the day and stops at the limit", async (t) => {
  const { dir, done } = await scratch();
  t.after(done);
  const file = path.join(dir, "router.json");
  let day = new Date(2026, 11, 8, 9, 0, 0);
  const make = () => createRouterStore({ file, keyFile: path.join(dir, ".vault-key"), now: () => day });
  const store = make();
  await store.save({ kind: "local", url: "http://localhost:1234/x", protocol: "systemone", model: "m" }, null, {
    ms: 1,
    at: "x",
  });
  await store.setLimit(10);
  for (let index = 0; index < 4; index += 1) assert.equal(await store.count(), true);
  assert.equal(make().used(), 4, "a restart keeps today's count");
  await assert.rejects(store.setLimit(3), /between 10 and/);
  await assert.rejects(store.setLimit("many"), /between 10 and/);
  for (let index = 0; index < 6; index += 1) await store.count();
  assert.equal(await store.count(), false);
  assert.equal(store.used(), 10);
  day = new Date(2026, 11, 9, 0, 1, 0);
  assert.equal(store.used(), 0);
  assert.equal(await store.count(), true);
  await store.remove();
  assert.equal(store.shown().provider, null);
  assert.equal(store.shown().limit, 10, "removing the model keeps the limit the person chose");
});
