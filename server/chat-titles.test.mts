// A chat's name (#293): whose it is (the bot's once, the person's for good), the short title a bot may give, and the
// bot's tool, which must never touch a name the person gave, a chat that isn't the bot's, or the main conversation.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import {
  cleanTitle,
  createChatNameTools,
  createChatTitles,
  createChatTitlesRoutes,
  parseTitles,
  TITLE_MAX,
  type NameableThread,
} from "./chat-titles.mts";
import { later } from "./test-cleanup.mts";

function tempFile(t: TestContext) {
  const dir = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "kinbot-chat-titles-"));
  later(t, () => rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "app", "chat-titles.json");
}

test("a short title is one plain line: no quotes, Markdown or full stop; long ones are cut at a word; nothing is no title", () => {
  assert.equal(cleanTitle('  "Recibos do IR 2026".  '), "Recibos do IR 2026");
  assert.equal(cleanTitle("**Trip to Lisbon**\nwith Ana"), "Trip to Lisbon with Ana");
  assert.equal(cleanTitle("«Viagem para Lisboa»"), "Viagem para Lisboa");
  assert.equal(cleanTitle("new chat"), null);
  assert.equal(cleanTitle("  \n "), null);
  assert.equal(cleanTitle(undefined), null);
  const long = cleanTitle("Comparar planos de internet de fibra das três operadoras da minha cidade e do bairro")!;
  assert.ok(long.length <= TITLE_MAX && long.endsWith("…") && !long.includes("  "), long);
});

test("the marks keep well-formed entries only; the person's name replaces the bot's and is kept across a restart", async (t) => {
  assert.deepEqual(parseTitles({ a: "bot", b: "hand", c: "other", "bad id": "bot" }), { a: "bot", b: "hand" });
  const file = tempFile(t);
  const heard: unknown[] = [];
  const store = createChatTitles({ file, onChange: (titles) => heard.push(titles) });
  assert.equal(await store.claimForBot("chat-1"), true);
  assert.equal(await store.claimForBot("chat-1"), false, "a chat is named by its bot once");
  assert.deepEqual(await store.set("chat-1", "hand"), { "chat-1": "hand" });
  assert.equal(await store.claimForBot("chat-1"), false, "a name given by hand is never taken back");
  assert.deepEqual(await createChatTitles({ file }).get(), { "chat-1": "hand" });
  await store.release("chat-1", "bot"); // not the bot's mark: nothing is released
  assert.deepEqual(await store.get(), { "chat-1": "hand" });
  assert.deepEqual(await store.forget("chat-1"), {});
  writeFileSync(file, "{ nope");
  assert.deepEqual(await createChatTitles({ file }).get(), {});
  assert.ok(heard.length >= 3);
  assert.ok(!readFileSync(file, "utf8").includes("bot"));
});

const bot = { slug: "atlas", projectId: "p1", mainThreadId: "main" };
const chat = (id: string, over: Partial<NameableThread> = {}): NameableThread => ({
  id,
  projectId: "p1",
  title: "Compare plans for the home internet…",
  tags: ["kinbot:chat"],
  latestRunStartedAt: "2026-12-12T10:00:00.000Z",
  latestRunCompletedAt: null,
  ...over,
});

/** `theirs`: the chats a person is being answered in; none given, the server owner's turn. */
function tools(t: TestContext, threads: NameableThread[], theirs?: string[]) {
  const renamed: [string, string][] = [];
  const titles = createChatTitles({ file: tempFile(t) });
  const call = createChatNameTools({
    titles,
    getBot: async (slug) => (slug === "atlas" ? bot : null),
    threads: async () => threads,
    rename: async (id, title) => void renamed.push([id, title]),
    theirs: async () => (theirs ? async (id) => theirs.includes(id) : null),
  });
  const run = async (args: Record<string, unknown>, slug: string | null = "atlas") => {
    const result = await call("chat_name_set", args, { auth: { botSlug: slug } });
    return { error: !!result.isError, text: result.content[0]!.text };
  };
  return { run, renamed, titles };
}

test("the bot names the chat it is answering in, once, and says nothing else changed", async (t) => {
  const { run, renamed, titles } = tools(t, [
    chat("c1"),
    chat("c2", { latestRunCompletedAt: "2026-12-12T10:01:00.000Z" }),
  ]);
  const first = await run({ title: '"Recibos do IR 2026".' });
  assert.equal(first.error, false);
  assert.deepEqual(JSON.parse(first.text), { ok: true, title: "Recibos do IR 2026" });
  assert.deepEqual(renamed, [["c1", "Recibos do IR 2026"]]);
  assert.deepEqual(await titles.get(), { c1: "bot" });
  const again = await run({ title: "Another", threadId: "c1" });
  assert.equal(again.error, true);
  assert.equal(renamed.length, 1);
});

test("a name the person gave is never overwritten, and a chat nobody asked about is left alone", async (t) => {
  const { run, renamed, titles } = tools(t, [chat("c1"), chat("c2")]);
  await titles.set("c1", "hand");
  assert.equal((await run({ title: "Mine", threadId: "c1" })).error, true);
  assert.deepEqual(renamed, []);
  // with c1 named by hand, only c2 is a candidate
  assert.equal((await run({ title: "Boleto da escola" })).error, false);
  assert.deepEqual(renamed, [["c2", "Boleto da escola"]]);
});

test("not the main conversation, not another bot's chat, not an archived or side chat, and two answering chats need an id", async (t) => {
  const threads = [
    chat("main", { tags: [] }),
    chat("other", { projectId: "p2" }),
    chat("old", { archivedAt: "2026-12-01T00:00:00.000Z" }),
    chat("side", { lineage: { sideChat: true } }),
  ];
  const lone = tools(t, threads);
  for (const threadId of ["main", "other", "old", "side"])
    assert.equal((await lone.run({ title: "X", threadId })).error, true, threadId);
  assert.equal((await lone.run({ title: "X" })).error, true, "no chat of the bot is answering");
  const two = tools(t, [chat("a"), chat("b")]);
  const unsure = await two.run({ title: "X" });
  assert.equal(unsure.error, true);
  assert.match(unsure.text, /threadId/u);
  assert.equal((await two.run({ title: "X", threadId: "b" })).error, false);
  assert.deepEqual(two.renamed, [["b", "X"]]);
});

test("in a person's turn only the chat they are answered in is named; any other is as one that isn't there", async (t) => {
  const mine = tools(t, [chat("owners"), chat("hers")], ["hers"]);
  const hidden = await mine.run({ title: "X", threadId: "owners" });
  assert.equal(hidden.error, true);
  assert.deepEqual(hidden, await mine.run({ title: "X", threadId: "nothing" }));
  assert.equal((await mine.run({ title: "X" })).error, false, "one candidate: the owner's isn't counted");
  assert.deepEqual(mine.renamed, [["hers", "X"]]);
  const none = tools(t, [chat("owners")], []);
  assert.deepEqual(await none.run({ title: "X" }), await tools(t, [], []).run({ title: "X" }));
  assert.deepEqual(none.renamed, []);
  const owner = tools(t, [chat("owners")]);
  assert.equal((await owner.run({ title: "X" })).error, false, "the owner's turn: as before");
});

test("only a bot may name, the name must be something, and a refused rename gives the claim back", async (t) => {
  const { run, titles } = tools(t, [chat("c1")]);
  assert.equal((await run({ title: "X" }, null)).error, true);
  assert.equal((await run({ title: "X" }, "ghost")).error, true);
  assert.equal((await run({ title: " ' ' " })).error, true);
  assert.equal((await run({ title: "New chat" })).error, true);
  const failing = createChatNameTools({
    titles,
    getBot: async () => bot,
    threads: async () => [chat("c1")],
    rename: async () => {
      throw new Error("T3 said no");
    },
  });
  const result = await failing("chat_name_set", { title: "Nome" }, { auth: { botSlug: "atlas" } });
  assert.equal(result.isError, true);
  assert.deepEqual(await titles.get(), {}, "the chat may be named again");
  assert.equal((await failing("nope", {}, {})).isError, true);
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

test("the routes: another device sees who named a chat; only a chat id is taken; a foreign origin changes nothing", async (t) => {
  const store = createChatTitles({ file: tempFile(t) });
  let origin = true;
  const routes = createChatTitlesRoutes({ store, send, readBody, requireJson, checkOrigin: () => origin });
  const server = http.createServer((req, res) => {
    void routes
      .handle(req, res, new URL(req.url ?? "/", "http://x"))
      .then((handled) => handled || send(res, 404, { error: "no" }))
      .catch((error) => send(res, error.status ?? 500, { error: error.message }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  later(t, () => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/chat-titles`;
  const post = (body: unknown, headers: Record<string, string> = { "content-type": "application/json" }) =>
    fetch(base, { method: "POST", headers, body: JSON.stringify(body) });
  const empty = await fetch(base);
  assert.equal(empty.headers.get("cache-control"), "no-store");
  assert.deepEqual(await empty.json(), { titles: {} });
  assert.equal((await post({ threadId: "chat-1" })).status, 200);
  assert.deepEqual(await (await fetch(base)).json(), { titles: { "chat-1": "hand" } });
  for (const body of [{}, { threadId: "bad id" }, { threadId: 5 }])
    assert.equal((await post(body)).status, 400, JSON.stringify(body));
  assert.equal((await post({ threadId: "x" }, { "content-type": "text/plain" })).status, 415);
  origin = false;
  assert.equal((await post({ threadId: "chat-2" })).status, 403);
  assert.equal((await fetch(`${base}?thread=chat-1`, { method: "DELETE" })).status, 403);
  origin = true;
  assert.equal((await fetch(`${base}?thread=bad%20id`, { method: "DELETE" })).status, 400);
  assert.deepEqual(await (await fetch(`${base}?thread=chat-1`, { method: "DELETE" })).json(), { titles: {} });
});
