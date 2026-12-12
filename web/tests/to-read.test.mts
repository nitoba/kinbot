// Home's "To read" (#292) and whose name a chat carries (#293), as the page reads them: which card a result is, what the
// list does when it is read (at once, and put back when the gateway refuses), and the marks.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildOnce, entryChunk } from "./support.mts";

const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  define: { "process.env.NODE_ENV": '"development"' },
  plugins: [
    {
      name: "to-read",
      resolveId: (id) => (id.endsWith("virtual:to-read") ? "\0to-read" : undefined),
      load: (id) =>
        id === "\0to-read"
          ? `export * from ${JSON.stringify(`${src}lib/kinbot/toRead.ts`)};
             export * from ${JSON.stringify(`${src}lib/kinbot/chatTitles.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:to-read", write: false },
});
const directory = await mkdtemp(join(tmpdir(), "to-read-"));
const filename = join(directory, "entry.mjs");
await writeFile(filename, entryChunk(bundle)!.code);
const lib = await import(pathToFileURL(filename).href);
after(() => rm(directory, { recursive: true }));

const item = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  taskId: `task-${id}`,
  title: `Routine ${id}`,
  bot: "atlas",
  threadId: `thread-${id}`,
  runId: `run-${id}`,
  at: "2026-12-12T07:34:00.000Z",
  text: "Bom dia!",
  ...over,
});

test("a result of words is a text card, with no Markdown marks left in it", () => {
  assert.deepEqual(lib.cardOf("Bom dia! Três coisas hoje."), { kind: "text", text: "Bom dia! Três coisas hoje." });
  assert.deepEqual(lib.cardOf("## Resumo\n\n- **dentista** às 16h30\n- [conta](https://x.test) de luz"), {
    kind: "text",
    text: "Resumo dentista às 16h30 conta de luz",
  });
});

test("a table is its rows: label, value and a quiet note; at most four", () => {
  const card = lib.cardOf(
    "Esta semana:\n\n| Conta | Valor | Vence |\n| --- | ---: | --- |\n| Luz | **R$ 184,20** | sex |\n| Internet | R$ 119,90 | seg |\n| Condomínio | R$ 820,00 | dia 15 |\n| Água | R$ 60,00 |  |\n| Gás | R$ 40,00 | dom |",
  );
  assert.equal(card.kind, "table");
  assert.deepEqual(card.rows.slice(0, 2), [
    { label: "Luz", value: "R$ 184,20", note: "sex" },
    { label: "Internet", value: "R$ 119,90", note: "seg" },
  ]);
  assert.equal(card.rows.length, 4);
  assert.equal(card.rows[3].note, undefined);
  assert.equal(lib.cardOf("| a | b |\n| - | - |").kind, "text", "a table with no rows is only words");
});

test("a first line that is a figure is the figure, with what follows it as its aside and its words", () => {
  assert.deepEqual(lib.cardOf("# R$ 1.899 era R$ 2.159\n\nCaiu 12% na loja que você marcou. Quer que eu compre?"), {
    kind: "figure",
    figure: "R$ 1.899",
    aside: "era R$ 2.159",
    text: "Caiu 12% na loja que você marcou. Quer que eu compre?",
  });
  assert.deepEqual(lib.cardOf("**84%**\nO plano dura até hoje."), {
    kind: "figure",
    figure: "84%",
    text: "O plano dura até hoje.",
  });
  // A sentence that starts with a number, or a figure with nothing after it, is only words.
  assert.equal(lib.cardOf("3 coisas hoje: o dentista, a luz e a viagem.").kind, "text");
  assert.equal(lib.cardOf("R$ 1.899").kind, "text");
});

test("the list is read as far as the page trusts it", () => {
  assert.deepEqual(
    lib.parseToRead([item("a"), { id: "x" }, null, item("b", { at: "never" })]).map((entry: any) => entry.id),
    ["a"],
  );
  assert.deepEqual(lib.parseToRead("nope"), []);
  assert.deepEqual(lib.parseTitles({ a: "bot", b: "hand", c: "other" }), { a: "bot", b: "hand" });
  assert.deepEqual(lib.parseTitles(null), {});
  assert.equal(lib.shownCards(false), 3);
  assert.equal(lib.shownCards(true), 2);
});

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  lib.useToRead.setState({ items: [], loaded: false });
  lib.useChatTitles.setState({ titles: {}, loaded: false });
});
const reply = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));

test("reading takes the cards off the list at once, and the gateway's answer is the list", async () => {
  lib.useToRead.setState({ items: [item("a"), item("b"), item("c")], loaded: true });
  const sent: any[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sent.push([String(url), JSON.parse(String(init.body))]);
    return reply({ items: [item("c")] });
  }) as typeof fetch;
  const pending = lib.markToRead(["a", "b"]);
  assert.deepEqual(
    lib.useToRead.getState().items.map((entry: any) => entry.id),
    ["c"],
    "gone before the answer",
  );
  await pending;
  assert.deepEqual(sent, [["/api/to-read/read", { ids: ["a", "b"] }]]);
  globalThis.fetch = (async (url: string, init: RequestInit) => (
    sent.push([String(url), JSON.parse(String(init.body))]),
    reply({ items: [] })
  )) as typeof fetch;
  await lib.markToRead("all");
  assert.deepEqual(sent.at(-1), ["/api/to-read/read", { all: true }]);
  assert.deepEqual(lib.useToRead.getState().items, []);
});

test("a refused read puts the cards back, and a card that came meanwhile stays", async () => {
  lib.useToRead.setState({ items: [item("a", { at: "2026-12-12T08:00:00.000Z" }), item("b")], loaded: true });
  globalThis.fetch = (async () => {
    lib.useToRead.setState((state: any) => ({
      items: [...state.items, item("n", { at: "2026-12-12T09:00:00.000Z" })],
    }));
    return reply({ error: "no" }, 500);
  }) as typeof fetch;
  await assert.rejects(lib.markToRead("all"));
  assert.deepEqual(
    lib.useToRead.getState().items.map((entry: any) => entry.id),
    ["n", "a", "b"],
  );
});

test("a deleted chat's results are read; the list loads quietly and a gateway without the route has none", async () => {
  lib.useToRead.setState({ items: [item("a"), item("b", { threadId: "thread-a" }), item("c")], loaded: true });
  const sent: any[] = [];
  globalThis.fetch = (async (_url: string, init: RequestInit) => (
    sent.push(JSON.parse(String(init.body))),
    reply({ items: [item("c")] })
  )) as typeof fetch;
  await lib.dropToReadOf("thread-a");
  assert.deepEqual(sent, [{ ids: ["a", "b"] }]);
  lib.useToRead.setState({ items: [], loaded: false });
  globalThis.fetch = (async () => reply({}, 404)) as typeof fetch;
  await lib.loadToRead();
  assert.deepEqual([lib.useToRead.getState().items, lib.useToRead.getState().loaded], [[], true]);
});

test("a name the person gives is marked at once, and a deleted chat is forgotten", async () => {
  const calls: string[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => (
    calls.push(`${init.method} ${url}`),
    reply({ titles: {} })
  )) as typeof fetch;
  await lib.markNamedByHand("chat-1");
  assert.deepEqual(lib.useChatTitles.getState().titles, { "chat-1": "hand" });
  lib.forgetChatTitle("chat-1");
  assert.deepEqual(lib.useChatTitles.getState().titles, {});
  assert.deepEqual(calls, ["POST /api/chat-titles", "DELETE /api/chat-titles?thread=chat-1"]);
  globalThis.fetch = (async () => {
    throw new Error("offline");
  }) as typeof fetch;
  await lib.markNamedByHand("chat-2"); // never throws: the rename itself goes on
  assert.equal(lib.useChatTitles.getState().titles["chat-2"], "hand");
});
