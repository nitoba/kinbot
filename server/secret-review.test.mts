// (#180) The Memory tab's review (the timeline, the chips under a turn, every answer and the live event) shows a secret as its mark, and an edit
// of what it shows never writes the mark over the secret. A save refused for a new secret says which line; one that was there already stays.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { splitSecretMarks } from "../shared/secret-mark.mts";
import type { Evidence } from "./memory-evidence.mts";
import { createMemoryReview } from "./memory-review.mts";
import { memoryTextError, newSecretLine, readMemoryFiles, saveMemoryFile } from "./memory.mts";
import { createBotRoutes } from "./routes/bots.mts";
import { createMasker } from "./secret-mask.mts";

const PASSWORD = "Tr0ub4dor&3-bank";
const TOKEN = `ghp_${"Q7xZ2kLm9P".repeat(3)}abcdef`;
const OTHER = `ghp_${"Z9yX8wV7uT".repeat(3)}abcdef`;
const marked = (text: string) => splitSecretMarks(text).some((part) => "secret" in part);
const clean = (text: string) => !text.includes(PASSWORD) && !text.includes(TOKEN.slice(4, 14));
const chat: Evidence = {
  readable: true,
  runId: "run-1",
  outside: [],
  origin: { kind: "chat", label: "Bank", threadId: "thread-1", messageId: "m1", quote: "the password", quoteAt: null },
} as never;
const send = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

const readBody = async (req: IncomingMessage) => JSON.parse(await new Response(req as never).text());
const entries = (action: string) => `/api/bots/atlas/memory/${action}`;
const keyBlock = (body: string) => `-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----`;

async function setup(memory: string) {
  const root = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), "kinbot-secret-review-"));
  const botDir = path.join(root, "atlas");
  const file = path.join(botDir, "memory", "MEMORY.md");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, memory);
  const mask = createMasker();
  mask.setKnown([PASSWORD]);
  const events: unknown[] = [];
  const review = createMemoryReview({
    keysDir: path.join(root, "keys"),
    botOf: async (slug) => ({ slug, botDir }),
    evidence: async () => chat,
    emit: (event) => events.push(event),
    send,
    readBody,
    requireJson: () => {},
    checkOrigin: () => true,
    mask: mask.maskValue,
    restore: mask.restore,
  });
  const routes = createBotRoutes({
    maskValue: mask.maskValue,
    restore: mask.restore,
    appDir: root,
    getBot: async (slug: string) => ({ slug, dataDir: botDir, adopted: false }),
    readMemoryFiles,
    saveMemoryFile,
    memoryTidyPrompt: () => "",
    readBody,
    requireJson: () => {},
    send,
  } as never);
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://x");
    if (!(await review.handle(req, res, url)) && !(await routes.handle(req, res, url))) send(res, 404, {});
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const call = async (method: string, route: string, body?: unknown) => {
    const res = await fetch(base + route, {
      method,
      ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return { status: res.status, text, body: JSON.parse(text) };
  };
  return {
    review,
    events,
    call,
    bot: { slug: "atlas", botDir },
    file: () => readFileSync(file, "utf8"),
    close: () => {
      server.close();
      server.closeAllConnections();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("the review, a turn, an answer and the live event carry marks; an edit keeps the secret, word for word", async () => {
  const t = await setup(
    `# Atlas\n\n- The bank password is ${PASSWORD} for now\n- The deploy token is ${TOKEN} today\n`,
  );
  try {
    await t.review.reconcile(t.bot);
    const tool = (await t.review.tools.call("memory_remember", { text: `Use ${PASSWORD} on Fridays` }, {
      auth: { botSlug: "atlas", legacy: false },
    } as never)) as { content: { text: string }[] };
    assert.match(tool.content[0]!.text, /saved/u);
    const shown = await t.call("GET", entries("review"));
    assert.ok(clean(shown.text) && marked(shown.text), shown.text);
    const turn = await t.call("GET", entries("turn?thread=thread-1&run=run-1"));
    assert.equal(turn.body.saved.length, 1);
    assert.ok(clean(turn.text) && marked(turn.text), turn.text);
    assert.ok(t.events.length > 0 && clean(JSON.stringify(t.events)) && marked(JSON.stringify(t.events)));

    // The page edits the words around a mark of a Vault value, then of a token (the kind memory refuses when it is new).
    for (const [word, secret, words] of [
      ["bank", PASSWORD, ["for now", "until March"]],
      ["deploy", TOKEN, ["today", "this week"]],
    ] as const) {
      const entry = shown.body.entries.find((one: { text: string }) => one.text.includes(word));
      assert.ok(marked(entry.text), entry.text);
      const edited = await t.call("PATCH", entries(`entries/${entry.id}`), {
        text: entry.text.replace(words[0], words[1]),
        expectedUpdatedAt: entry.updatedAt,
      });
      assert.equal(edited.status, 200, edited.text);
      assert.ok(clean(edited.text) && marked(edited.text), edited.text);
      assert.ok(t.file().includes(`${secret} ${words[1]}`), "the file holds the secret and the new words");
      // Unchanged, sent back as it was shown: nothing is lost either.
      const again = await t.call("PATCH", entries(`entries/${entry.id}`), { text: edited.body.entry.text });
      assert.equal(again.status, 200, again.text);
      // Forgotten and brought back.
      for (const action of ["forget", "restore"]) {
        const answer = await t.call("POST", entries(`entries/${entry.id}/${action}`), {});
        assert.ok(answer.status === 200 && clean(answer.text), answer.text);
      }
      assert.ok(t.file().includes(`${secret} ${words[1]}`));
    }
    assert.ok(!t.file().includes("⟦"), t.file());
    assert.ok(clean(JSON.stringify(t.events)));
  } finally {
    t.close();
  }
});

test("a new secret in an edit or an addition is refused with the line it is on, and nothing changes", async () => {
  const t = await setup("# Atlas\n\n- Likes tea\n");
  try {
    await t.review.reconcile(t.bot);
    const { body } = await t.call("GET", entries("review"));
    const before = t.file();
    for (const answer of [
      await t.call("PATCH", entries(`entries/${body.entries[0].id}`), { text: `Likes tea, key ${OTHER}` }),
      await t.call("POST", entries("entries"), { text: `Likes tea, key ${OTHER}` }),
    ]) {
      assert.equal(answer.status, 400);
      assert.equal(answer.body.code, "secret");
      assert.equal(answer.body.found, "Likes tea, key ••••••••");
      assert.ok(!answer.text.includes(OTHER));
    }
    assert.equal(t.file(), before);
  } finally {
    t.close();
  }
});

test("the file's editor saves other lines around a secret that was there already, and says which line holds a new one", async () => {
  const memory = `# Atlas\n\n- vault: ${PASSWORD}\n- token: ${TOKEN}\n- tea\n`;
  const t = await setup(memory);
  const save = (text: string, expectedRevision: string) =>
    t.call("PUT", "/api/memory", { slug: "atlas", scope: "bot", text, expectedRevision });
  try {
    const files = await t.call("GET", "/api/memory?slug=atlas");
    assert.ok(clean(files.text) && marked(files.text));
    const { text, revision } = files.body.bot;
    const saved = await save(`${text.replace("- tea", "- coffee")}- cake\n`, revision);
    assert.equal(saved.status, 200, saved.text);
    const now = `${memory.replace("- tea", "- coffee")}- cake\n`;
    assert.equal(t.file(), now, "both secrets are the originals");
    const refused = await save(`${text}- other: ${OTHER}\n`, saved.body.revision);
    assert.equal(refused.status, 400);
    assert.equal(refused.body.code, "secret");
    assert.equal(refused.body.found, "- other: ••••••••");
    assert.equal(t.file(), now, "nothing was written");
  } finally {
    t.close();
  }
});

test("a key that was there already is no new secret, a different one under the same header is", () => {
  assert.equal(newSecretLine(`- a\n${keyBlock("old")}\n- b`, keyBlock("old")), null);
  assert.equal(newSecretLine(keyBlock("new"), keyBlock("old")), "••••••••");
  assert.equal(memoryTextError(`- ${TOKEN}`, `- x ${TOKEN}`), null);
  assert.notEqual(memoryTextError(`- ${TOKEN}`), null);
});
