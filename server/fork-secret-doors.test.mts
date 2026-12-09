// fork (#67, security review): the other doors the chat's text leaves through, each run through the same mask: the thread previews
// (also the body of a push notification) and the Memory tab's reads.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { splitSecretMarks } from "../shared/fork-secret-mark.mts";
import { createMasker } from "./fork-secret-mask.mts";
import { createBotRoutes } from "./routes/bots.mts";
import { createMachineRoutes } from "./routes/machines.mts";
import { createThreadPreviews } from "./thread-meta.mts";

const PASSWORD = "Tr0ub4dor&3-bank";
const TOKEN = `ghp_${"a1".repeat(18)}`;
const masker = () => {
  const mask = createMasker();
  mask.setKnown([PASSWORD]);
  return mask;
};
const file = (text: string) => ({ path: "memory/MEMORY.md", text, revision: "r".repeat(64) });
const marked = (text: string) => splitSecretMarks(text).some((part) => "secret" in part);

test("a thread preview says a mark, never the secret a bot's last message held; the cache still holds what T3 said", async () => {
  const mask = masker();
  let known = true;
  const previews = createThreadPreviews({
    nameFor: async () => () => null,
    projection: async () => ({
      turnItems: [
        {
          ordinal: 1,
          type: "assistant_message",
          startedAt: "2026-12-09T10:00:00.000Z",
          text: `logged in with ${PASSWORD} and ${TOKEN}`,
        },
      ],
    }),
    mask: (value) => (known ? mask.maskValue(value) : value),
  });
  const out = await previews({ "thread-a": "1" });
  assert.ok(!JSON.stringify(out).includes(PASSWORD) && !JSON.stringify(out).includes(TOKEN));
  assert.ok(marked(out["thread-a"]!.text));
  // Without the mask the same call is open: the control.
  known = false;
  assert.ok(JSON.stringify(await previews({ "thread-a": "1" })).includes(PASSWORD));
});

test("the Memory tab reads a file and a note with the secret a bot wrote in them masked", async () => {
  const mask = masker();
  const routes = createBotRoutes({
    maskValue: mask.maskValue,
    appDir: "/nowhere",
    getBot: async (slug: string) => (slug === "atlas" ? { slug, dataDir: "/nowhere/atlas", adopted: false } : null),
    readMemoryFiles: async () => ({
      bot: file(`- the bank password is ${PASSWORD}\n- token ${TOKEN}\n`),
      shared: file("- plain\n"),
    }),
    memoryTidyPrompt: () => "tidy",
    listMemoryNotes: async () => ["bank.md"],
    readMemoryNote: async () => `note: ${PASSWORD}`,
    send: (res: http.ServerResponse, status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    },
  } as never);
  const server = http.createServer((req, res) => void routes.handle(req, res, new URL(req.url!, "http://x")));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const memory = await (await fetch(`${base}/api/memory?slug=atlas`)).text();
    assert.ok(!memory.includes(PASSWORD) && !memory.includes(TOKEN));
    const body = JSON.parse(memory);
    assert.ok(marked(body.bot.text));
    assert.equal(body.bot.revision, "r".repeat(64), "the revision a save sends back is untouched");
    assert.equal(body.shared.text, "- plain\n");
    assert.equal(body.tidyPrompt, "tidy");
    const note = await (await fetch(`${base}/api/bots/atlas/memory/notes/bank.md`)).text();
    assert.ok(!note.includes(PASSWORD));
    assert.ok(marked(JSON.parse(note).text));
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

test("a linked thread's items are masked in the live stream and in the read", async () => {
  const mask = masker();
  const item = {
    kind: "snapshot",
    snapshot: { visibleTurnItems: [{ item: { type: "assistant_message", text: `typed ${PASSWORD}\n${TOKEN}` } }] },
  };
  const routes = createMachineRoutes({
    mask: { item: mask.maskLinkedItem, read: mask.maskLinkedRead },
    machineFor: async () => ({ route: "direct", status: "online", label: "nitoba-server" }),
    readLinkedThread: async () => ({
      items: [{ type: "assistant_message", text: `read ${PASSWORD} and ${TOKEN}` }],
      position: 3,
    }),
    streamLinkedThread: async (_environmentId: string, _threadId: string, onItem: (value: unknown) => void) => {
      setTimeout(() => onItem(item), 20);
      return { cancel() {}, done: new Promise<void>(() => {}) };
    },
    events: {},
    send: (res: http.ServerResponse, status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    },
  } as never);
  const server = http.createServer((req, res) => void routes.handle(req, res, new URL(req.url!, "http://x")));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/machines/env-1/threads/thread-1`;
  try {
    const read = await (await fetch(base)).text();
    assert.ok(!read.includes(PASSWORD) && !read.includes(TOKEN), "the read");
    assert.ok(marked(JSON.parse(read).read.items[0].text));
    assert.equal(JSON.parse(read).read.position, 3);
    const response = await fetch(`${base}/stream`);
    const reader = response.body!.getReader();
    let text = "";
    while (!text.includes("event: item")) text += new TextDecoder().decode((await reader.read()).value);
    while (!text.includes("\n\n", text.indexOf("event: item")))
      text += new TextDecoder().decode((await reader.read()).value);
    await reader.cancel();
    assert.ok(text.includes("event: item"));
    assert.ok(!text.includes(PASSWORD) && !text.includes(TOKEN), "the stream");
    assert.ok(marked(text.slice(text.indexOf("event: item"))));
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

test("a linked thread keeps the person's own words and masks what a bot wrote, in the stream and in the read", async () => {
  const mask = masker();
  const mine = { type: "user_message", id: "u1", text: `mine ${PASSWORD}` };
  const bots = { type: "assistant_message", id: "a1", text: `bot ${PASSWORD}` };
  const forged = {
    type: "assistant_message",
    id: "a2",
    text: "x",
    input: { type: "user_message", text: TOKEN, items: [{ type: "user_message", text: TOKEN }] },
  };
  const streamed = [
    { kind: "turnItem.upserted", item: mine },
    {
      kind: "snapshot",
      snapshot: { visibleTurnItems: [{ item: mine }, { item: bots }], turnItems: [mine, bots, forged] },
    },
  ];
  const routes = createMachineRoutes({
    mask: { item: mask.maskLinkedItem, read: mask.maskLinkedRead },
    machineFor: async () => ({ route: "direct", status: "online", label: "nitoba-server" }),
    readLinkedThread: async () => ({ thread: { status: "idle" }, items: [mine, bots, forged] }),
    streamLinkedThread: async (_environmentId: string, _threadId: string, onItem: (value: unknown) => void) => {
      setTimeout(() => streamed.forEach(onItem), 20);
      return { cancel() {}, done: new Promise<void>(() => {}) };
    },
    events: {},
    send: (res: http.ServerResponse, status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    },
  } as never);
  const server = http.createServer((req, res) => void routes.handle(req, res, new URL(req.url!, "http://x")));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/machines/env-1/threads/thread-1`;
  try {
    const read = JSON.parse(await (await fetch(base)).text()).read.items;
    assert.equal(read[0].text, mine.text, "the read keeps the person's own text");
    assert.ok(marked(read[1].text) && !read[1].text.includes(PASSWORD), "and masks the bot's");
    assert.ok(!JSON.stringify(read[2]).includes(TOKEN), "and a forged copy in a tool input");
    const reader = (await fetch(`${base}/stream`)).body!.getReader();
    let text = "";
    while ((text.match(/event: item/g) ?? []).length < 2 || !text.endsWith("\n\n"))
      text += new TextDecoder().decode((await reader.read()).value);
    await reader.cancel();
    const events = text
      .split("\n\n")
      .filter((block) => block.startsWith("event: item"))
      .map((block) => JSON.parse(block.slice(block.indexOf("data: ") + 6)));
    assert.equal(events[0].item.text, mine.text, "an upsert of the person's message");
    const snapshot = events[1].snapshot;
    assert.equal(snapshot.visibleTurnItems[0].item.text, mine.text);
    assert.ok(marked(snapshot.visibleTurnItems[1].item.text) && !JSON.stringify(snapshot).includes(TOKEN));
    assert.equal(snapshot.turnItems[0].text, mine.text);
    assert.ok(!JSON.stringify(snapshot.turnItems[1]).includes(PASSWORD));
  } finally {
    server.close();
    server.closeAllConnections();
  }
});
