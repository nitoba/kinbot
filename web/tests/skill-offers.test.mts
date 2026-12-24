// (section 51) What a bot offers to learn, on the page: the chat finds the card by the id the gateway gave, never by the bot's own
// words; the card says where it came from, how often and since when only what the gateway worked out; and "See first" sends the very
// file it drew.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { skillFile } from "../../shared/skill-offers.mts";
import { buildOnce, entryChunk } from "./support.mts";

const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "skill-offers-test",
      resolveId: (id) => (id.endsWith("virtual:skill-offers") ? "\0skill-offers" : undefined),
      load: (id) =>
        id === "\0skill-offers"
          ? `export { buildEntries } from ${JSON.stringify(`${src}lib/transcript.ts`)};
export { collectEvidence } from ${JSON.stringify(`${src}lib/kinbot/whatIDid.ts`)};
export { withOffer, botLine } from ${JSON.stringify(`${src}lib/kinbot/chatStatus.ts`)};
export { setLocale } from ${JSON.stringify(`${src}lib/i18n.ts`)};
export * from ${JSON.stringify(`${src}lib/kinbot/skillOffers.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:skill-offers", write: false },
});
const page = await import(`data:text/javascript;base64,${Buffer.from(entryChunk(bundle).code).toString("base64")}`);
page.setLocale("pt-BR");

const ID = "0ffe4000-0000-4000-8000-000000000001";
const item = (output: string, extra: Record<string, unknown> = {}) => ({
  id: "item-1",
  threadId: "thread",
  runId: "run-1",
  ordinal: 1,
  status: "completed",
  title: null,
  type: "dynamic_tool",
  toolName: "mcp__bot__skill_offer",
  input: { title: "Conferir a fatura" },
  output,
  startedAt: "2026-12-24T09:10:00.000Z",
  completedAt: null,
  updatedAt: "2026-12-24T09:10:00.000Z",
  ...extra,
});
const bot = { slug: "atlas", name: "Atlas", color: "green", mainThreadId: "thread", workspaceRoot: "/bots/atlas" };
const entries = (items: unknown[]) =>
  page
    .buildEntries(items, { bot, botsByThread: new Map(), tasks: [], requests: {} })
    .filter((entry: { kind: string }) => entry.kind !== "date");

const offer = {
  id: ID,
  bot: { slug: "atlas", name: "Atlas" },
  state: "open",
  text: { title: "Conferir a fatura", when: "Ao receber uma fatura", steps: ["Ler."] },
  gist: "",
  hash: "h",
  times: 3,
  since: "2026-12-02T10:00:00Z",
  sources: [
    { threadId: "a", title: "Fatura de outubro" },
    { threadId: "b", title: "Fatura de novembro" },
    { threadId: "thread", title: "Fatura de dezembro" },
  ],
  outside: [],
};

test("the chat shows the offer the gateway made, and nothing for one it refused or another server's tool", () => {
  assert.deepEqual(
    entries([item(`{"offered":true,"offerId":"${ID}"}`)]).map((entry: any) => [entry.kind, entry.offerId]),
    [["skill-offer", ID]],
  );
  const instructions = { toolName: "mcp__bot__self_change_instructions" };
  assert.deepEqual(
    entries([item(`{"changed":false,"waiting":true,"offerId":"${ID}"}`, instructions)]).map((entry: any) => entry.kind),
    ["skill-offer"],
    "a change that waits is its card, never a change that was made",
  );
  assert.deepEqual(entries([item('{"offered":false,"note":"…"}')]), []);
  assert.equal(
    entries([item(`{"offerId":"${ID}"}`, { toolName: "mcp__other__skill_offer" })]).some(
      (entry: any) => entry.kind === "skill-offer",
    ),
    false,
  );
});

test("the card's words are true: how often, since when, and from where", () => {
  const december = new Date("2026-12-24T12:00:00Z");
  assert.match(page.askedLine(offer, december), /3 vezes este mês\./);
  assert.match(page.askedLine(offer, new Date("2027-01-15T12:00:00Z")), /3 vezes\. /, "not this month any more");
  assert.match(page.askedLine({ ...offer, since: null }, december), /3 vezes\. /, "not said when it isn't known");
  assert.equal(page.sourcesLine(offer, "thread"), "De 3 conversas: Fatura de outubro, Fatura de novembro e esta");
  assert.doesNotMatch(page.sourcesLine(offer, null), /esta$/);
  assert.equal(page.sourcesLine({ ...offer, sources: [offer.sources[2]] }, "thread"), "Desta conversa");
  assert.equal(
    page.outsideList({
      ...offer,
      outside: [
        { kind: "web", label: "evil.test" },
        { kind: "person", label: "" },
      ],
    }),
    "Pode ter vindo de: uma página (evil.test) e palavras de outra pessoa.",
  );
});

test("what it learned reads as a sentence only when the title starts with a verb", () => {
  assert.equal(page.learnedTitle("Conferir a fatura do cartão"), "Aprendi a conferir a fatura do cartão");
  assert.equal(page.learnedTitle("Fatura do cartão"), "Aprendi “Fatura do cartão”");
});

test("a chat with an offer says so, unless something more pressing waits there", () => {
  const quiet = { kind: null, unread: false, line: null };
  assert.equal(page.withOffer(quiet).line, "Quer aprender algo");
  assert.equal(page.withOffer({ ...quiet, kind: "approval", line: "x" }).kind, "approval");
  assert.equal(page.botLine({ thread: page.withOffer(quiet) }, "thread").tone, "waiting");
});

test("a yes from See first carries the file as it was drawn, and one from the card only what was offered", async () => {
  const sent: any[] = [];
  const before = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    sent.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify({ offer: { ...offer, state: "learned" } }), {
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  try {
    const text = { ...offer.text, steps: ["Ler tudo."] };
    await page.teachOffer(offer, {
      name: "conferir-a-fatura",
      text,
      bots: ["atlas", "financas"],
      heard: ["atlas"],
      mode: "new",
    });
    await page.learnOffer(offer);
  } finally {
    globalThis.fetch = before;
  }
  assert.equal(sent[0].body.file, skillFile("conferir-a-fatura", { ...offer.text, steps: ["Ler tudo."] }));
  assert.deepEqual(sent[0].body.bots, ["atlas", "financas"]);
  assert.deepEqual(sent[0].body.heard, ["atlas"], "who the page said may hear it");
  assert.deepEqual(sent[1].body, { hash: "h" });
});

test("Undo of instructions that changed since has words of its own", () => {
  assert.match(page.offerError({ code: "stale-instructions" }), /As instruções mudaram depois.*aba Instruções/);
  assert.match(page.offerError({ code: "stale" }), /A habilidade mudou/);
  assert.match(page.offerError({ code: "waiting" }), /Responda a ela primeiro/);
});
