// (#245) The page's half of the sign-in: the key it keeps, what carries it, and that it never goes to another origin.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

type Seen = { url: string; key: string | null };
const ORIGIN = "http://127.0.0.1:3780";
const KEY = "k".repeat(43);

let seen: Seen[] = [];
let answer: (url: string) => Response;
let blocked = false;
let storage = new Map<string, string>();
let loaded = 0;
const place = {
  href: `${ORIGIN}/`,
  origin: ORIGIN,
  protocol: "http:",
  host: "127.0.0.1:3780",
  pathname: "/",
  search: "",
  hash: "",
  reload() {},
};
const clock = globalThis.setInterval;

/** A fresh page: the module's own state starts over, the storage stays. */
async function page() {
  const target = {
    fetch: async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      seen.push({ url, key: new Headers(init?.headers).get("x-kinbot-key") });
      const response = answer(url);
      Object.defineProperty(response, "url", { value: new URL(url, ORIGIN).href });
      return response;
    },
  };
  const lib = (await import(`../src/lib/pageKey.ts?page=${loaded++}`)) as typeof import("../src/lib/pageKey.ts");
  lib.installPageKey(target as unknown as typeof globalThis);
  globalThis.fetch = target.fetch as typeof fetch;
  return lib;
}
const handsKey =
  (key = KEY, ticket?: string) =>
  () =>
    new Response("{}", { headers: { "x-kinbot-key": key, ...(ticket ? { "x-kinbot-ticket": ticket } : {}) } });

beforeEach(() => {
  seen = [];
  blocked = false;
  storage = new Map();
  answer = () => new Response("{}");
  place.hash = "";
  const globals = {
    location: place,
    history: { state: null, replaceState: () => (place.hash = "") },
    localStorage: {
      getItem: (name: string) => {
        if (blocked) throw new Error("blocked");
        return storage.get(name) ?? null;
      },
      setItem: (name: string, value: string) => {
        if (blocked) throw new Error("blocked");
        storage.set(name, value);
      },
    },
  };
  for (const [name, value] of Object.entries(globals))
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  globalThis.setInterval = ((...args: Parameters<typeof clock>) => {
    const timer = clock(...args);
    (timer as unknown as { unref(): void }).unref();
    return timer;
  }) as typeof clock;
});
afterEach(() => {
  globalThis.setInterval = clock;
});

test("a sign-in's key is kept and goes with requests to this app, never to another port or site", async () => {
  const lib = await page();
  await fetch("/api/bots");
  answer = handsKey();
  await fetch("/api/account/sign-in", { method: "POST" });
  answer = () => new Response("{}");
  await fetch("/api/bots", { headers: { accept: "application/json" } });
  for (const other of ["http://127.0.0.1:5173/x", "https://127.0.0.1:3780/x", "https://example.com/x"])
    await fetch(other);
  assert.deepEqual(
    seen.map((one) => one.key),
    [null, null, KEY, null, null, null],
  );
  assert.deepEqual(lib.socketProtocols(), ["kinbot", `kinbot-key.${KEY}`]);
  assert.deepEqual(lib.keyHeaders("/t3/upload"), { "x-kinbot-key": KEY });
  assert.deepEqual(lib.keyHeaders("http://127.0.0.1:5173/upload"), {});
  // Another tab, or a reload.
  assert.equal((await page()).pageKey(), KEY);
});

test("another port's answer can't give the page a key", async () => {
  const lib = await page();
  answer = handsKey("x".repeat(43));
  await fetch("http://127.0.0.1:5173/evil");
  assert.equal(lib.pageKey(), null);
});

test("a ticket rides in this app's API addresses only, and a new key drops it", async () => {
  const lib = await page();
  const ticket = `${Date.now() + 3_600_000}.sig`;
  answer = handsKey(KEY, ticket);
  await fetch("/api/account");
  assert.equal(lib.withTicket("/api/site-icon?domain=a.com"), `/api/site-icon?domain=a.com&kinbot_ticket=${ticket}`);
  for (const other of [
    "http://127.0.0.1:5173/api/x",
    "https://example.com/api/x",
    "/icon-192.png",
    "data:image/png;base64,AA",
  ])
    assert.equal(lib.withTicket(other), other);
  answer = handsKey("n".repeat(43));
  await fetch("/api/account/sign-in", { method: "POST" });
  assert.equal(lib.withTicket("/api/x"), "/api/x");
});

test("with storage blocked, signing in still opens the app: the key crosses the reload in the hash and leaves it", async () => {
  blocked = true;
  answer = handsKey();
  const lib = await page();
  await fetch("/api/account/sign-in", { method: "POST" });
  lib.reloadSignedIn();
  assert.ok(place.hash.includes(KEY));
  const next = await page();
  assert.equal(place.hash, "");
  assert.equal(next.pageKey(), KEY);
});

test("with storage, a reload after signing in leaves nothing in the address", async () => {
  answer = handsKey();
  const lib = await page();
  await fetch("/api/account/sign-in", { method: "POST" });
  lib.reloadSignedIn();
  assert.equal(place.hash, "");
});

test("the event stream sends the key, reads named events in pieces, and closes on a refusal", async () => {
  storage.set("kinbot.pageKey", KEY);
  const lib = await page();
  const pieces = ["event: hel", 'lo\ndata: {"a"', ":1}\n\n: ping\n\ndata: one\ndata: two\n\n"];
  answer = () =>
    new Response(
      new ReadableStream({
        start(controller) {
          for (const piece of pieces) controller.enqueue(new TextEncoder().encode(piece));
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );
  const source = lib.openEventSource("/api/events");
  const got: string[] = [];
  source.addEventListener("hello", (event) => got.push(`hello ${(event as MessageEvent).data}`));
  await new Promise<void>((resolve) => {
    // eslint-disable-next-line unicorn/prefer-add-event-listener -- the app's streams set it too
    source.onmessage = (event) => (got.push(event.data), resolve());
  });
  assert.deepEqual(got, ['hello {"a":1}', "one\ntwo"]);
  assert.equal(seen[0]!.key, KEY);
  source.close();

  answer = () => new Response("{}", { status: 401 });
  const refused = lib.openEventSource("/api/events");
  await new Promise((resolve) => refused.addEventListener("error", resolve));
  assert.equal(refused.readyState, 2);
});
