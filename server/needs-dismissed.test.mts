// The failures dismissed from Needs you: the model (a dismissal is a thread plus the time of its failed run; a newer failure
// of the same chat comes back; old entries are pruned), the file store (one writer at a time, written whole, survives a restart)
// and the routes over real HTTP. The real gateway's wiring is in needs-dismissed-gateway.test.mts.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import {
  dismiss,
  isDismissed,
  KEEP_MS,
  MAX_ENTRIES,
  parseDismissal,
  parseDismissed,
  pruneDismissed,
} from "../shared/needs-dismissed.mts";
import { createDismissedRoutes, createDismissedStore } from "./needs-dismissed.mts";
import { later } from "./test-cleanup.mts";

const NOW = Date.parse("2026-12-07T12:00:00Z");
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const failedAt = iso(NOW - 2 * DAY);

// ---------- the model ----------

test("a dismissal is for that failed run: the same time and an older one are hidden, a newer failure comes back", () => {
  const dismissed = dismiss({}, "t1", failedAt, NOW);
  assert.equal(isDismissed(dismissed, "t1", failedAt), true);
  assert.equal(isDismissed(dismissed, "t1", iso(NOW - 3 * DAY)), true, "an older failure of the chat stays hidden");
  assert.equal(isDismissed(dismissed, "t1", iso(NOW - DAY)), false, "the chat failed again: a new item");
  assert.equal(isDismissed(dismissed, "t2", failedAt), false, "another chat is another item");
});

test("an older dismissal never takes the place of a newer one", () => {
  const newer = dismiss({}, "t1", iso(NOW - DAY), NOW);
  assert.equal(dismiss(newer, "t1", failedAt, NOW), newer, "the same list, untouched");
  assert.equal(isDismissed(dismiss(newer, "t1", failedAt, NOW), "t1", iso(NOW - DAY)), true);
});

test("entries older than 30 days are pruned; younger ones stay", () => {
  const old = iso(NOW - KEEP_MS - 1);
  const edge = iso(NOW - KEEP_MS);
  const young = iso(NOW - 29 * DAY);
  assert.deepEqual(pruneDismissed({ old, edge, young }, NOW), { edge, young });
  assert.deepEqual(dismiss({ old }, "t1", failedAt, NOW), { t1: failedAt }, "a write drops them too");
});

test("the list is bounded, keeping the newest", () => {
  const many = Object.fromEntries(
    Array.from({ length: MAX_ENTRIES + 5 }, (_, index) => [`t${index}`, iso(NOW - index * 1000)]),
  );
  const kept = pruneDismissed(many, NOW);
  assert.equal(Object.keys(kept).length, MAX_ENTRIES);
  assert.ok("t0" in kept && !(`t${MAX_ENTRIES + 4}` in kept), "the newest stay, the oldest go");
});

test("a request body is a thread id and a time that is not in the future; anything else is refused", () => {
  assert.deepEqual(parseDismissal({ id: "t1", at: failedAt }, NOW), { ok: true, value: { id: "t1", at: failedAt } });
  const bad: unknown[] = [
    null,
    "t1",
    [],
    {},
    { id: "", at: failedAt },
    { id: 7, at: failedAt },
    { id: "x".repeat(300), at: failedAt },
    { id: "t1" },
    { id: "t1", at: "yesterday" },
    { id: "t1", at: 5 },
    { id: "t1", at: iso(NOW + 2 * DAY) },
  ];
  for (const input of bad) assert.equal(parseDismissal(input, NOW).ok, false, JSON.stringify(input));
});

test("a damaged file is an empty list and keeps only what is a thread and a time", () => {
  assert.deepEqual(parseDismissed(null), {});
  assert.deepEqual(parseDismissed([1, 2]), {});
  assert.deepEqual(parseDismissed({ t1: failedAt, t2: 5, t3: "never", "": failedAt }), { t1: failedAt });
});

// ---------- the store ----------

function tempFile(t: TestContext) {
  const dir = mkdtempSync(path.join(tmpdir(), "kin-dismissed-"));
  later(t, () => rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "app", "needs-dismissed.json");
}
const onDisk = (file: string) => JSON.parse(readFileSync(file, "utf8"));

test("a dismissal is saved and survives the gateway restarting", async (t) => {
  const file = tempFile(t);
  await createDismissedStore({ file, now: () => NOW }).dismiss({ id: "t1", at: failedAt });
  assert.deepEqual(onDisk(file), { t1: failedAt });
  const restarted = createDismissedStore({ file, now: () => NOW });
  assert.deepEqual(await restarted.get(), { t1: failedAt }, "a second start finds it");
});

test("a new failure of the same chat comes back, and the dismissal of the old run is kept apart", async (t) => {
  const file = tempFile(t);
  const store = createDismissedStore({ file, now: () => NOW });
  await store.dismiss({ id: "t1", at: failedAt });
  const list = await store.get();
  assert.equal(isDismissed(list, "t1", failedAt), true);
  assert.equal(isDismissed(list, "t1", iso(NOW - 1000)), false, "it failed again a moment ago");
  await store.dismiss({ id: "t1", at: iso(NOW - 1000) });
  assert.equal(isDismissed(await store.get(), "t1", iso(NOW - 1000)), true, "and that one can be dismissed too");
});

test("entries older than 30 days are gone from a file that held them, on read and on the next write", async (t) => {
  const file = tempFile(t);
  const first = createDismissedStore({ file, now: () => NOW });
  await first.dismiss({ id: "seed", at: failedAt }); // makes the folder
  const old = iso(NOW - 31 * DAY);
  writeFileSync(file, JSON.stringify({ stale: old, seed: failedAt }));
  const store = createDismissedStore({ file, now: () => NOW });
  assert.deepEqual(await store.get(), { seed: failedAt }, "pruned when read");
  await store.dismiss({ id: "t2", at: failedAt });
  assert.deepEqual(onDisk(file), { seed: failedAt, t2: failedAt }, "and the file no longer holds it");
});

test("an entry that ages out while the gateway runs is gone from the next read", async (t) => {
  const file = tempFile(t);
  let now = NOW;
  const store = createDismissedStore({ file, now: () => now });
  await store.dismiss({ id: "t1", at: failedAt });
  now = NOW + KEEP_MS; // the failure is now 32 days old
  assert.deepEqual(await store.get(), {});
});

test("a file that can't be read is an empty list: nothing is hidden by mistake", async (t) => {
  const file = tempFile(t);
  await createDismissedStore({ file, now: () => NOW }).dismiss({ id: "t1", at: failedAt });
  writeFileSync(file, "{ nope");
  assert.deepEqual(await createDismissedStore({ file, now: () => NOW }).get(), {});
});

test("a change is broadcast once; the same dismissal again is quiet", async (t) => {
  const file = tempFile(t);
  const heard: unknown[] = [];
  const store = createDismissedStore({ file, now: () => NOW, onChange: (list) => heard.push(list) });
  await store.dismiss({ id: "t1", at: failedAt });
  await store.dismiss({ id: "t1", at: failedAt });
  assert.deepEqual(heard, [{ t1: failedAt }]);
});

test("concurrent dismissals run one at a time and none is lost", async (t) => {
  const file = tempFile(t);
  const store = createDismissedStore({ file, now: () => NOW });
  await Promise.all(["a", "b", "c", "d"].map((id) => store.dismiss({ id, at: failedAt })));
  assert.deepEqual(Object.keys(onDisk(file)).toSorted(), ["a", "b", "c", "d"]);
});

// ---------- the routes ----------

const send = (res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
};
const readBody = async (req: http.IncomingMessage) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString("utf8");
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw Object.assign(new Error("invalid JSON body"), { status: 400 });
  }
};
const requireJson = (req: http.IncomingMessage) => {
  if (!String(req.headers["content-type"] ?? "").includes("application/json"))
    throw Object.assign(new Error("expected JSON"), { status: 415 });
};

async function serve(t: TestContext, origin = true) {
  const file = tempFile(t);
  const store = createDismissedStore({ file, now: () => NOW });
  const routes = createDismissedRoutes({
    store,
    send,
    readBody,
    requireJson,
    checkOrigin: () => origin,
    now: () => NOW,
  });
  const server = http.createServer((req, res) => {
    void routes
      .handle(req, res, new URL(req.url ?? "/", "http://x"))
      .then((handled) => handled || send(res, 404, { error: "no" }))
      .catch((error) => send(res, error.status ?? 500, { error: error.message }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  later(t, () => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (body: unknown, headers: Record<string, string> = { "content-type": "application/json" }) =>
    fetch(`${base}/api/needs/dismissed`, {
      method: "POST",
      headers,
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  return { base, post, store };
}

test("GET answers with the list, never cached, and another client sees what the first dismissed", async (t) => {
  const { base, post } = await serve(t);
  const empty = await fetch(`${base}/api/needs/dismissed`);
  assert.equal(empty.status, 200);
  assert.equal(empty.headers.get("cache-control"), "no-store");
  assert.deepEqual(await empty.json(), { dismissed: {} });
  assert.equal((await post({ id: "t1", at: failedAt })).status, 200);
  // the desktop asks after the phone dismissed
  assert.deepEqual(await (await fetch(`${base}/api/needs/dismissed`)).json(), { dismissed: { t1: failedAt } });
});

test("POST answers with the new list; the same dismissal again converges", async (t) => {
  const { post } = await serve(t);
  const first = (await (await post({ id: "t1", at: failedAt })).json()) as { dismissed: unknown };
  const again = (await (await post({ id: "t1", at: failedAt })).json()) as { dismissed: unknown };
  assert.deepEqual(first, { dismissed: { t1: failedAt } });
  assert.deepEqual(again, first);
});

test("POST refuses what is not a dismissal, a foreign origin and a body that is not JSON", async (t) => {
  const { post, store } = await serve(t);
  for (const body of [
    {},
    { id: "t1" },
    { id: "t1", at: "soon" },
    { id: "t1", at: iso(NOW + 3 * DAY) },
    [] as unknown,
  ]) {
    assert.equal((await post(body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await post("{}", { "content-type": "text/plain" })).status, 415);
  assert.deepEqual(await store.get(), {}, "nothing was saved");
  const foreign = await serve(t, false);
  assert.equal((await foreign.post({ id: "t1", at: failedAt })).status, 403);
  assert.deepEqual(await foreign.store.get(), {});
});
