// "To read" on Home (#292): the store (one unread result per routine, never an old run, nothing empty, secrets masked, a
// read one stays read), its file, and the routes over real HTTP.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { createToRead, createToReadRoutes, parseToRead, resultKeeper, TEXT_MAX } from "./to-read.mts";
import { later } from "./test-cleanup.mts";

function tempFile(t: TestContext) {
  const dir = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "kinbot-to-read-"));
  later(t, () => rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "app", "to-read.json");
}
let clock = "2026-12-12T10:00:00.000Z";
const now = () => clock;
const result = (over: Record<string, unknown> = {}) => ({
  taskId: "task-morning",
  title: "Morning summary",
  bot: "atlas",
  threadId: "thread-1",
  runId: "run-1",
  at: "2026-12-12T07:34:00.000Z",
  text: "Good morning! Three things today: the dentist moved to 16:30.",
  ...over,
});

test("a routine result is kept to read, newest first, and only the unread ones are listed", async (t) => {
  clock = "2026-12-12T10:00:00.000Z";
  const store = createToRead({ file: tempFile(t), now });
  assert.equal(await store.add(result()), true);
  assert.equal(
    await store.add(
      result({
        taskId: "task-prices",
        title: "Prices",
        runId: "run-9",
        threadId: "thread-2",
        at: "2026-12-12T09:10:00.000Z",
      }),
    ),
    true,
  );
  const items = await store.list();
  assert.deepEqual(
    items.map((item) => [item.title, item.bot, item.id, item.readAt]),
    [
      ["Prices", "atlas", "thread-2:run-9", null],
      ["Morning summary", "atlas", "thread-1:run-1", null],
    ],
  );
});

test("a run seen twice is one card, and one that was read does not come back", async (t) => {
  clock = "2026-12-12T10:00:00.000Z";
  const store = createToRead({ file: tempFile(t), now });
  assert.equal(await store.add(result()), true);
  assert.equal(await store.add(result()), false);
  assert.deepEqual((await store.markRead({ ids: ["thread-1:run-1"] })).length, 0);
  assert.equal(await store.add(result()), false, "reading it does not make it new again");
  assert.deepEqual(await store.list(), []);
});

test("a routine's newer result replaces its older unread one; a late old run never does", async (t) => {
  clock = "2026-12-12T10:00:00.000Z";
  const store = createToRead({ file: tempFile(t), now });
  await store.add(result({ runId: "run-1", at: "2026-12-12T07:00:00.000Z", text: "first" }));
  await store.add(result({ runId: "run-2", at: "2026-12-12T08:00:00.000Z", text: "second" }));
  assert.deepEqual(
    (await store.list()).map((item) => item.text),
    ["second"],
  );
  assert.equal(await store.add(result({ runId: "run-0", at: "2026-12-12T06:00:00.000Z", text: "zeroth" })), false);
  assert.deepEqual(
    (await store.list()).map((item) => item.text),
    ["second"],
  );
});

test("nothing empty, nothing older than a day, and a long result is cut", async (t) => {
  clock = "2026-12-12T10:00:00.000Z";
  const store = createToRead({ file: tempFile(t), now });
  assert.equal(await store.add(result({ text: "   " })), false);
  assert.equal(await store.add(result({ at: "2026-12-10T07:00:00.000Z" })), false, "history is not news");
  assert.equal(await store.add(result({ bot: "Not A Slug" })), false);
  assert.equal(await store.add(result({ text: "x".repeat(TEXT_MAX + 500) })), true);
  assert.equal((await store.list())[0]!.text.length, TEXT_MAX);
});

test("a secret in a result comes out as a mark, in the file and in the list", async (t) => {
  clock = "2026-12-12T10:00:00.000Z";
  const file = tempFile(t);
  let secret = "hunter2";
  const mask = <T,>(value: T): T => JSON.parse(JSON.stringify(value).replaceAll(secret, "⟦secret⟧"));
  const store = createToRead({ file, now, mask });
  await store.add(result({ text: "the password is hunter2" }));
  assert.ok(!readFileSync(file, "utf8").includes("hunter2"));
  assert.equal((await store.list())[0]!.text, "the password is ⟦secret⟧");
  secret = "dentist"; // a secret saved later is masked at once
  assert.match((await store.list())[0]!.text, /⟦secret⟧/u);
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
});

test("mark all as read; a file that can't be read is nothing to read; a restart keeps what was read", async (t) => {
  clock = "2026-12-12T10:00:00.000Z";
  const file = tempFile(t);
  const heard: number[] = [];
  const store = createToRead({ file, now, onChange: () => heard.push(1) });
  await store.add(result());
  await store.add(result({ taskId: "t2", runId: "r2", threadId: "th2" }));
  assert.deepEqual(await store.markRead({ all: true }), []);
  assert.equal(heard.length, 3);
  assert.deepEqual(await createToRead({ file, now }).list(), []);
  assert.equal(await createToRead({ file, now }).add(result()), false);
  writeFileSync(file, "{ nope");
  assert.deepEqual(await createToRead({ file, now }).list(), []);
  assert.deepEqual(parseToRead({ items: [{ id: "x" }, null, 5] }), []);
});

test("a deleted chat takes its results with it, and a month-old unread one is let go", async (t) => {
  clock = "2026-12-12T10:00:00.000Z";
  const store = createToRead({ file: tempFile(t), now });
  await store.add(result());
  await store.add(result({ taskId: "t2", runId: "r2", threadId: "th2" }));
  await store.forgetThread("thread-1");
  assert.deepEqual(
    (await store.list()).map((item) => item.threadId),
    ["th2"],
  );
  clock = "2027-02-01T10:00:00.000Z";
  await store.add(result({ taskId: "t3", runId: "r3", threadId: "th3", at: "2027-02-01T09:00:00.000Z" }));
  assert.deepEqual(
    (await store.list()).map((item) => item.threadId),
    ["th3"],
  );
});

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
  clock = "2026-12-12T10:00:00.000Z";
  const store = createToRead({ file: tempFile(t), now });
  const routes = createToReadRoutes({ store, send, readBody, requireJson, checkOrigin: () => origin });
  const server = http.createServer((req, res) => {
    void routes
      .handle(req, res, new URL(req.url ?? "/", "http://x"))
      .then((handled) => handled || send(res, 404, { error: "no" }))
      .catch((error) => send(res, error.status ?? 500, { error: error.message }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  later(t, () => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const read = (body: unknown, headers: Record<string, string> = { "content-type": "application/json" }) =>
    fetch(`${base}/api/to-read/read`, {
      method: "POST",
      headers,
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  return { base, read, store };
}

test("GET lists the unread, never cached; POST read takes some or all and refuses the rest", async (t) => {
  const { base, read, store } = await serve(t);
  await store.add(result());
  await store.add(result({ taskId: "t2", runId: "r2", threadId: "th2", title: "Prices" }));
  const listed = await fetch(`${base}/api/to-read`);
  assert.equal(listed.headers.get("cache-control"), "no-store");
  assert.equal(((await listed.json()) as { items: unknown[] }).items.length, 2);
  const one = await read({ ids: ["thread-1:run-1"] });
  assert.deepEqual(
    ((await one.json()) as { items: { title: string }[] }).items.map((item) => item.title),
    ["Prices"],
  );
  for (const body of [{}, { ids: [] }, { ids: [5, "bad id"] }, { all: "yes" }])
    assert.equal((await read(body)).status, 400, JSON.stringify(body));
  assert.equal((await read("{}", { "content-type": "text/plain" })).status, 415);
  assert.deepEqual(((await (await read({ all: true })).json()) as { items: unknown[] }).items, []);
});

test("a foreign origin cannot mark anything read", async (t) => {
  const { read, store } = await serve(t, false);
  await store.add(result());
  assert.equal((await read({ all: true })).status, 403);
  assert.equal((await store.list()).length, 1);
});

const bots = [
  { slug: "atlas", projectId: "p-atlas", mainThreadId: "main-atlas" },
  { slug: "tidy", projectId: "p-tidy", mainThreadId: "main-tidy", hidden: true },
  { slug: "dev", projectId: "p-shared", mainThreadId: "main-dev", memoryTidyRoutineId: "task-tidy" },
  { slug: "lia", projectId: "p-shared", mainThreadId: "main-lia" },
];
const run = {
  taskId: "task-a",
  threadId: "thread-1",
  runId: "run-1",
  at: "2026-12-12T07:34:00.000Z",
  text: "Bom dia!",
};
async function keeper(t: TestContext) {
  clock = "2026-12-12T10:00:00.000Z";
  const store = createToRead({ file: tempFile(t), now });
  const keep = resultKeeper({ bots: async () => bots, record: async () => null, store });
  return { store, keep };
}

test("a routine of a bot's own chat or project is to read, under that bot's name", async (t) => {
  const { store, keep } = await keeper(t);
  assert.equal(await keep(run, { id: "task-a", title: "Resumo", projectId: "p-atlas", threadId: "main-atlas" }), true);
  assert.equal(
    await keep({ ...run, runId: "run-2", threadId: "thread-2" }, { id: "task-b", title: "", projectId: "p-atlas" }),
    true,
  );
  assert.deepEqual((await store.list()).map((item) => [item.bot, item.title]).toSorted(), [
    ["atlas", ""],
    ["atlas", "Resumo"],
  ]);
});

test("a hidden helper's routine, a bot's memory tidying, and a routine nobody owns for sure are not news", async (t) => {
  const { store, keep } = await keeper(t);
  assert.equal(await keep(run, { id: "task-h", projectId: "p-tidy" }), false);
  assert.equal(
    await keep(run, { id: "task-tidy", projectId: "p-shared" }),
    false,
    "tidying is the owner by link, and it stays quiet",
  );
  assert.equal(
    await keep(run, { id: "task-x", projectId: "p-shared" }),
    false,
    "two bots in the project: nobody's for sure",
  );
  assert.equal(await keep(run, { id: "task-y", projectId: "p-nowhere" }), false);
  assert.deepEqual(await store.list(), []);
});
