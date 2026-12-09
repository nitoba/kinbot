// fork (#67, security review): the other doors the chat's text leaves through, each run through the same mask: the thread previews
// (also the body of a push notification) and the Memory tab's reads.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { splitSecretMarks } from "../shared/fork-secret-mark.mts";
import { createMasker } from "./fork-secret-mask.mts";
import { createBotRoutes } from "./routes/bots.mts";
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
