// A skill offered by a bot whose memory is in two parts (own-memory.mts, for real): what it took from the owner's part carries where that
// came from, nothing of it is told outside the owner's own conversations, and the yes is always asked with who may hear it on the screen.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { SkillText } from "../shared/skill-offers.mts";
import { skillFile } from "../shared/skill-offers.mts";
import type { Evidence, OutsideSource } from "./memory-evidence.mts";
import { createMemoryLedger } from "./memory-ledger.mts";
import { createOwnMemory, type OwnMemory } from "./own-memory.mts";
import { createSelfChanges } from "./self-changes.mts";
import { skillSubject } from "./self-change-mcp.mts";
import { createOfferEvidence } from "./skill-offer-evidence.mts";
import { createSkillOfferTools } from "./skill-offer-mcp.mts";
import { createOfferParts } from "./skill-offer-parts.mts";
import { createOfferSkills } from "./skill-offer-skills.mts";
import { createSkillOffers, REST_MS } from "./skill-offers.mts";
import { testDir } from "./testdirs.mts";

const AUTO = { mode: "auto", showInChat: true } as const;
const KEY = "a".repeat(64);
const TEXT: SkillText = {
  title: "Conferir a fatura do cartão",
  when: "Quando você mandar uma fatura.",
  steps: ["Separar as compras por categoria.", "Comparar com o mês anterior."],
};
const GIST = "Separa por categoria";
const NAME = "conferir-a-fatura-do-cartao";
const web: OutsideSource = { outside: "web", label: "evil.test", url: "https://evil.test", fileName: null };
const said =
  (threadId: string, outside: OutsideSource[] = []) =>
  async (): Promise<Evidence> => ({
    readable: true,
    origin: { kind: "chat", label: threadId, threadId },
    outside,
    runId: null,
    contexts: [{ threadId, outside, outsideAt: outside.length ? Date.now() : null, resetAt: null }],
  });
const message = (text: string) => ({ type: "user_message", runId: "r", text, startedAt: "2026-12-20T10:00:00Z" });

/** The owner asked three times in the room. */
const asked = Array.from({ length: 3 }, () => ({
  status: "done",
  at: "2026-12-20T10:00:00Z",
  runs: [{ slug: "atlas" }],
}));

/** Atlas, in one part until `split`: its own chat with the owner, and a room only the owner is in. */
async function setup() {
  const root = testDir("offer-parts-");
  const botDir = path.join(root, "bots", "atlas");
  const keys = path.join(root, "keys");
  mkdirSync(path.join(botDir, "memory"), { recursive: true });
  writeFileSync(path.join(botDir, "memory", "MEMORY.md"), "# Atlas memory\n");
  writeFileSync(path.join(botDir, "memory", "log.md"), "# Work log\n\n- O banco dele é o Azul.\n");
  mkdirSync(keys);
  const bot = { slug: "atlas", botDir };
  const held: { own: OwnMemory | null } = { own: null };
  const common = createMemoryLedger({
    dir: path.join(keys, "memory-ledger"),
    apart: (slug) => held.own?.apart(slug) === true,
  });
  const own: OwnMemory = createOwnMemory({
    dir: path.join(keys, "bot-memory"),
    apartFile: path.join(root, "bin", "apart"),
    common,
    mine: createMemoryLedger({ dir: path.join(keys, "bot-memory-ledger") }),
    botOf: async () => ({ ...bot, name: "Atlas", folder: botDir }),
    isOwners: async (_slug, id) => id === "chat",
    heard: async () => null,
    rewrite: async () => {},
    talks: async () => ({ people: ["room"], owners: ["chat"] }),
  });
  held.own = own;
  await common.review(bot, AUTO, said("chat"));
  await common.remember(bot, { text: "O banco dele é o Azul." }, { settings: AUTO, evidence: said("chat") });

  const parts = createOfferParts({
    own: () => own,
    common: () => common,
    botOf: async (slug) => (slug === "atlas" ? bot : null),
    peopleTalk: async () => false,
  });
  let ahead = 0;
  const offers = createSkillOffers({
    file: path.join(keys, "skill-offers.json"),
    skills: createOfferSkills({
      bot: async (slug) => ({ slug, workspaceRoot: botDir }),
      changes: createSelfChanges({ dir: path.join(keys, "self-changes") }),
      subjectOf: (at, change) => skillSubject(at.workspaceRoot, change.target),
      records: { get: async () => ({}) },
    }),
    botsFor: async () => [{ slug: "atlas", name: "Atlas", remote: false }],
    heardBy: parts.heardBy,
    mask: (value) => value,
    words: (_offer, title) => ({ summary: title, detail: "" }),
    now: () => Date.now() + ahead,
  });
  /** What the bot read in the conversation it offers in. */
  let items: object[] = [];
  const offer = async (
    { key, from = "chat", ...over }: { key?: string; from?: string } & Record<string, unknown> = {},
    title = TEXT.title,
  ) => {
    const call = {
      type: "dynamic_tool",
      toolName: "mcp__bot__skill_offer",
      status: "running",
      input: { title },
    };
    const three = ["um", "dois", "três"].map(message);
    const tools = createSkillOfferTools({
      offers,
      look: createOfferEvidence({
        threadsNow: async () => [{ id: from }],
        projection: async () => ({
          thread: { id: from },
          runs: [{ id: "r", status: "running" }],
          turnItems: [...three, ...items, call],
        }),
        ownerOf: async () => "atlas",
        rooms: async () => [
          {
            id: "room-1",
            name: "Contas",
            members: [{ slug: "atlas", threadId: "room" }],
            turns: asked,
            spokeBefore: [],
          },
        ],
        readers: async () => [], // only the owner, for now
        whose: async (_slug, ids) => new Map(ids.map((id) => [id, "owner"])),
        flags: parts.flags,
        memory: parts.memory,
      }),
      bot: async (slug) => ({ slug, name: "Atlas" }),
      similar: async () => null,
      answersPeople: async () => false,
      commonOnly: parts.commonOnly,
      chats: async () => [{ id: "chat", title: "Dívida com o Azul" }],
      mask: (value) => value,
    });
    const answer = (await tools.call(
      "skill_offer",
      { ...TEXT, title, gist: GIST, conversations: [from], times: 3, threadId: from, ...over },
      { auth: { botSlug: "atlas", conversation: key }, botFor: async () => ({ slug: "atlas" }) },
    )) as { content: { text: string }[] };
    return answer.content[0]!.text;
  };
  return {
    own,
    offers,
    offer,
    parts,
    pass: (ms: number) => (ahead += ms),
    reads: (...found: object[]) => (items = found),
    async split() {
      await own.separate("atlas", ["Ana"]);
      await own.open(KEY, "atlas", "chat");
    },
    rememberMine: (text: string, thread: string, outside: OutsideSource[] = []) =>
      own.mine.remember(own.ownBot("atlas"), { text }, { settings: AUTO, evidence: said(thread, outside) }),
    last: async () => (await offers.list()).offers.at(-1)!,
  };
}
const page = (content: string, at = "own/main.md") => ({
  type: "dynamic_tool",
  toolName: "mcp__bot__memory_read",
  status: "completed",
  input: { scope: "bot", path: at },
  output: [{ type: "text", text: JSON.stringify({ scope: "bot", path: at, content }) }],
});
const hits = (snippet: string, at = "own/main.md") => ({
  type: "dynamic_tool",
  toolName: "mcp__bot__memory_search",
  status: "completed",
  input: { query: "banco" },
  output: JSON.stringify({ available: true, hits: [{ path: at, where: "only this owner", snippet }] }),
});

test("a skill taught to a bot in two parts is read first, with who may hear it, even with nobody there now", async () => {
  const s = await setup();
  assert.match(await s.offer(), /"offered":true/);
  const before = await s.last();
  assert.deepEqual((await s.offers.list()).heard, [], "one only the owner uses is taught from the card");
  await s.split();
  assert.deepEqual((await s.offers.list()).heard, ["atlas"], "the card says so, and has no yes of its own");
  await assert.rejects(s.offers.accept(before.id, { hash: before.hash }), { code: "read-first" });
  const shown = { hash: before.hash, name: NAME, text: TEXT, file: skillFile(NAME, TEXT), bots: ["atlas"] };
  await assert.rejects(s.offers.accept(before.id, shown), { code: "heard" }, "opened before it was in two");
  assert.equal((await s.offers.preview(before.id)).bots[0]!.heard, true);
  assert.equal((await s.offers.accept(before.id, { ...shown, heard: ["atlas"] })).state, "learned");
});

test("what was declined and which chats there are is told only in the owner's own conversations", async () => {
  const s = await setup();
  await s.split();
  const owns = { when: "Ao falar do banco", gist: "Pede desconto nos juros" };
  await s.offer({ key: KEY, ...owns }, "Renegociar a dívida com o Azul");
  await s.offers.decline((await s.last()).id);
  s.pass(REST_MS + 1);
  assert.match(await s.offer({ key: KEY, times: 9 }), /yourConversations.*Azul/, "their own chat is told");
  assert.match(await s.offer({ key: KEY }), /"declined":\[.*Renegociar a dívida/, "and asked if it is the same work");
  const told = [
    await s.offer({ from: "room" }),
    await s.offer({ from: "room", conversations: ["room"], times: 9 }),
    await s.offer({ from: "chat" }), // no key: nobody can say it is the owner's
    await s.offer({ from: "chat", key: "b".repeat(64), times: 9 }),
  ];
  for (const text of told) {
    assert.match(text, /Don't mention/);
    assert.doesNotMatch(text, /Azul|declined|said no|yourConversations/);
  }
});

test("what it read of the owner's part counts by where that came from, as the common part does", async () => {
  const s = await setup();
  await s.split();
  await s.rememberMine("Pagar pelo link novo do banco.", "chat", [web]);
  const entry = (await s.own.mine.snapshot(s.own.ownBot("atlas"))).entries.find((one) => /link novo/u.test(one.text))!;
  await s.own.mine.keep(s.own.ownBot("atlas"), entry.id);
  await s.rememberMine("Ana quer o relatório na sexta.", "chat");
  const kinds = async (...items: object[]) => {
    s.reads(...items);
    await s.offers.forget("atlas");
    assert.match(await s.offer({ key: KEY }), /"offered":true/);
    return [...new Set((await s.last()).outside.map((one) => one.kind))];
  };
  const flagged = (await s.parts.flags("atlas")).chat?.outside?.map((one) => one.outside);
  assert.deepEqual(flagged, ["web"], "what the owner's part keeps of a conversation is looked at too");
  assert.ok((await kinds(page("- Pagar pelo link novo do banco."))).includes("web"));
  assert.ok((await kinds(hits("Pagar pelo link novo do banco."))).includes("web"));
  assert.ok(!(await kinds(page("- O banco dele é o Azul."))).includes("unknown"), "known, from the owner's own chat");
  const about = "Separei as compras da fatura por categoria.";
  assert.ok((await kinds(page(`- ${about}`, "own/log.md#2"))).includes("diary"));
  assert.ok((await kinds(hits(about, "own/log.md"))).includes("diary"));
  assert.ok((await kinds(page("- Ninguém sabe de onde veio."))).includes("unknown"));
});
