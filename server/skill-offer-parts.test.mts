// A skill offered by a bot whose memory is in two parts (own-memory.mts, for real): what it took from the owner's part carries where that
// came from, nothing of it is told outside the owner's own conversations, and the yes is always asked with who may hear it on the screen.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import type { SkillText } from "../shared/skill-offers.mts";
import { skillFile } from "../shared/skill-offers.mts";
import type { Evidence, OutsideSource } from "./memory-evidence.mts";
import { createMemoryLedger } from "./memory-ledger.mts";
import { createOwnMemory, type OwnMemory } from "./own-memory.mts";
import { instructionsProblem } from "./instructions.mts";
import { MANAGED_END, MANAGED_START } from "./bot-template.mts";
import { createSelfChanges } from "./self-changes.mts";
import { createSelfChangeTools, skillSubject, type SubjectOf } from "./self-change-mcp.mts";
import { createInstructionsAsk } from "./skill-offer-instructions.mts";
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

const recordedAs = (tool: string, input: object) => ({
  type: "dynamic_tool",
  toolName: `mcp__bot__${tool}`,
  status: "running",
  input,
});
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
    peopleTalk: async () => talks,
  });
  let ahead = 0;
  const changes = createSelfChanges({ dir: path.join(keys, "self-changes") });
  const instructions = { text: "Be brief." };
  const agents = path.join(root, "agents");
  mkdirSync(agents);
  writeFileSync(path.join(agents, "AGENTS.md"), `${MANAGED_START}\n${"m".repeat(22_000)}\n${MANAGED_END}\n`);
  const subjectOf: SubjectOf = (at, change) =>
    change.kind === "instructions"
      ? {
          read: async () => instructions.text,
          write: async (value) => void (instructions.text = value ?? ""),
          problem: (value) => instructionsProblem({ kind: "agents", botDir: agents }, value),
        }
      : skillSubject(at.workspaceRoot, change.target);
  let talks = false;
  const make = () =>
    createSkillOffers({
      file: path.join(keys, "skill-offers.json"),
      skills: createOfferSkills({
        bot: async (slug) => ({ slug, workspaceRoot: botDir }),
        changes,
        subjectOf,
        records: { get: async () => ({}) },
      }),
      botsFor: async () => [{ slug: "atlas", name: "Atlas", remote: false }],
      heardBy: parts.heardBy,
      mask: (value) => value.replaceAll("hunter2", "•"),
      words: (_offer, title) => ({ summary: title, detail: "" }),
      now: () => Date.now() + ahead,
    });
  const offers = make();
  /** What the bot read in the conversation it offers in. */
  let items: object[] = [];
  let user: object = {};
  const world = (from: string, call: object) => ({
    look: createOfferEvidence({
      threadsNow: async () => [{ id: from }],
      projection: async () => ({
        thread: { id: from },
        runs: [{ id: "r", status: "running" }],
        turnItems: [...["um", "dois", "três"].map(message), ...items, { ...message("faz isso"), ...user }, call],
      }),
      ownerOf: async () => "atlas",
      rooms: async () => [
        { id: "room-1", name: "Contas", members: [{ slug: "atlas", threadId: "room" }], turns: asked, spokeBefore: [] },
      ],
      readers: async () => [], // only the owner, for now
      whose: async (_slug, ids) => new Map(ids.map((id) => [id, id === "helper" ? "people" : "owner"])),
      flags: parts.flags,
      memory: parts.memory,
    }),
    bot: async (slug: string) => ({ slug, name: "Atlas" }),
    answersPeople: async () => false,
    commonOnly: parts.commonOnly,
  });
  const offer = async (
    { key, from = "chat", ...over }: { key?: string; from?: string } & Record<string, unknown> = {},
    title = TEXT.title,
  ) => {
    const tools = createSkillOfferTools({
      offers,
      ...world(from, recordedAs("skill_offer", { title })),
      similar: async () => null,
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
  /** The bot changes itself. */
  const change = async (
    tool: string,
    args: Record<string, unknown>,
    { key, from = "chat" }: { key?: string; from?: string } = {},
  ) => {
    const tools = createSelfChangeTools({
      changes,
      bot: async ({ slug }) => ({ slug, workspaceRoot: botDir }),
      subjectOf,
      asksFirst: parts.heardBy,
      instruct: createInstructionsAsk({ offers, ...world(from, recordedAs(tool, args)) }),
    });
    const answer = (await tools.call(
      tool,
      { summary: "Changed how I work", threadId: from, ...args },
      { auth: { botSlug: "atlas", conversation: key }, botFor: async () => ({ slug: "atlas" }) },
    )) as { content: { text: string }[] };
    return answer.content[0]!.text;
  };
  return {
    own,
    offers,
    reopened: make,
    offer,
    parts,
    change,
    instructions,
    skill: (name: string) => readFile(path.join(botDir, ".claude/skills", name, "SKILL.md"), "utf8").catch(() => null),
    othersTalk: () => (talks = true),
    answering: (what: object) => (user = what),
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

const FILE = "---\nname: bills\ndescription: Bills\n---\n\nRead them.\n";

test("a bot only its owner reaches changes itself as before; one others reach writes nothing by itself", async () => {
  const s = await setup();
  assert.match(await s.change("self_change_skill", { name: "bills", text: FILE }), /"changed":true/);
  assert.match(await s.change("self_change_instructions", { text: "Be kind." }), /"changed":true/);
  assert.deepEqual([await s.skill("bills"), s.instructions.text], [FILE, "Be kind."]);
  for (const reach of [s.othersTalk, s.split]) {
    await reach();
    const told = await s.change("self_change_skill", { name: "other", text: FILE }, { key: KEY });
    assert.match(told, /"changed":false.*asked: true.*Skills window/);
    assert.equal(await s.skill("other"), null);
    assert.match(await s.change("self_change_instructions", { text: "Be loud." }, { key: KEY }), /"waiting":true/);
    assert.equal(s.instructions.text, "Be kind.");
  }
  assert.match(
    await s.change("self_change_skill", { name: "bills", remove: true }),
    /"changed":true/,
    "removing is direct",
  );
  assert.equal(await s.skill("bills"), null);
});

test("what the owner asked for skips the waits and an old no, and takes the place of what waits", async () => {
  const s = await setup();
  await s.split();
  await s.offer({ key: KEY });
  await s.offers.decline((await s.last()).id);
  await s.offers.setOffers("atlas", false);
  assert.match(await s.offer({ key: KEY }), /"offered":false/);
  const asks = { key: KEY, asked: true, conversations: undefined, times: undefined };
  assert.match(await s.offer(asks), /"offered":true/);
  const first = await s.last();
  assert.deepEqual([first.asked, first.times, first.sources.length], [true, 1, 1]);
  assert.match(await s.offer({ ...asks, gist: "De outro jeito" }), /"offered":true/);
  const open = (await s.offers.list()).offers.filter((one) => one.state === "open");
  assert.deepEqual(
    open.map((one) => one.gist),
    ["De outro jeito"],
  );
  await assert.rejects(s.offers.accept(first.id, { hash: first.hash }), { code: "answered" });
  assert.match(await s.offer({ ...asks, steps: ["Rode !`ls`"] }), /no commands.*Skills window/);
});

test("asked for counts only in a conversation proved to be the owner's, answering what they typed", async () => {
  const s = await setup();
  await s.split();
  const asks = { asked: true };
  const refused = /can't tell that this conversation is your owner's alone.*Skills window/;
  assert.match(await s.offer({ ...asks }), refused, "no key");
  assert.match(await s.offer({ ...asks, key: KEY, from: "room" }), refused, "a room, the owner alone in it too");
  assert.match(await s.offer({ ...asks, key: KEY, from: "helper" }), refused, "a helper of somebody's chat");
  for (const other of [{ createdBy: "agent" }, { scheduledTaskId: "task" }]) {
    s.answering(other);
    assert.match(await s.offer({ ...asks, key: KEY }), refused, "not what the owner typed");
  }
  assert.deepEqual((await s.offers.list()).offers, []);
});

test("new instructions wait for a yes to every line, are written once, and Undo takes them back", async () => {
  const s = await setup();
  await s.split();
  const text = "Be brief.\nUse the new price list.";
  s.reads(page("- Uma linha que ninguém julgou."));
  assert.match(await s.change("self_change_instructions", { text }, { key: KEY }), /"offerId"/);
  const card = await s.last();
  assert.deepEqual(card.instructions, { diff: [{ op: "+", text: "Use the new price list." }] });
  assert.equal("change" in card, false, "the whole texts stay here");
  assert.deepEqual(
    card.outside.map((one) => one.kind),
    ["unknown"],
  );
  await assert.rejects(s.offers.accept(card.id, { hash: card.hash }), { code: "heard" });
  assert.equal((await s.reopened().list()).offers.length, 1, "it is there after a restart");
  const yes = { hash: card.hash, heard: ["atlas"] };
  s.instructions.text = "Changed by the owner.";
  await assert.rejects(s.offers.accept(card.id, yes), { code: "instructions" });
  assert.equal(s.instructions.text, "Changed by the owner.", "nothing is written over");
  s.instructions.text = "Be brief.";
  assert.equal((await s.offers.accept(card.id, yes)).state, "learned");
  assert.equal(s.instructions.text, text);
  await s.offers.undo(card.id);
  assert.equal(s.instructions.text, "Be brief.");

  assert.match(
    await s.change("self_change_instructions", { text: "Be brief.\n\n" }, { key: KEY }),
    /already how it is/,
  );

  // It holds no skill back, and a skill's "no" isn't one to it.
  await s.change("self_change_instructions", { text: "Be quick." }, { key: KEY });
  assert.match(await s.offer({ key: KEY }), /"offered":true/);
  assert.match(
    await s.change("self_change_instructions", { text: "Be loud." }, { from: "room" }),
    /waits for the owner/,
  );
  assert.match(
    await s.change("self_change_instructions", { text: "Be loud." }, { from: "helper" }),
    /Instructions tab/,
  );
  assert.match(
    await s.change("self_change_instructions", { text: "The code is hunter2" }, { key: KEY }),
    /belong in the Vault/,
  );
  assert.match(await s.change("self_change_instructions", { text: "a\u200bb" }, { key: KEY }), /nobody can see/);
  assert.match(await s.change("self_change_instructions", { text: "x\n".repeat(601) }, { key: KEY }), /600 lines/);
});

test("instructions that couldn't be saved make no card, and the bot is told the limit", async () => {
  const s = await setup();
  await s.split();
  const ask = (text: string) => s.change("self_change_instructions", { text }, { key: KEY });
  assert.match(await ask("x".repeat(12_001)), /limited to 12,000 characters/);
  // Under it in characters, and over what the whole file may weigh with the managed block.
  assert.match(await ask("é".repeat(6_000)), /the limit is 32,000/);
  assert.deepEqual((await s.offers.list()).offers, []);
  assert.match(await ask("x".repeat(9_000)), /"waiting":true/);
});

test("a no to a change of the instructions rests for a day, unless the owner asks for one themselves", async () => {
  const s = await setup();
  await s.split();
  const ask = (over: object = {}, where: object = { key: KEY }, text = "Be loud.") =>
    s.change("self_change_instructions", { text, ...over }, where);
  await ask();
  const first = await s.last();
  await s.offers.decline(first.id);
  assert.match(await ask(), /said no to a change/);
  const room = await ask({ asked: true }, { from: "room" });
  assert.match(room, /can't be asked for today/);
  assert.doesNotMatch(room, /said no/, "a room isn't told what the owner answered");
  s.answering({ createdBy: "agent" });
  assert.match(await ask({ asked: true }), /said no to a change/, "not what they typed");
  s.answering({});
  assert.match(await ask({ asked: true }), /"waiting":true/);
  // Changing one's mind about the first doesn't leave two to answer.
  await assert.rejects(s.offers.reopen(first.id), { code: "waiting" });
  const second = (await s.offers.list()).offers.find((one) => one.state === "open")!;
  await s.offers.decline(second.id);
  assert.equal((await s.offers.reopen(second.id)).state, "open");
  await s.offers.decline(second.id);
  s.pass(86_400_001);
  assert.match(await ask(), /"waiting":true/);
});

test("of two skills of a bot only one waits, and Undo of instructions changed since says what stayed", async () => {
  const s = await setup();
  await s.offer();
  const first = await s.last();
  await s.offers.decline(first.id);
  s.pass(REST_MS + 1);
  await s.offer({ asked: true, when: "Ao falar do banco", gist: "Pede desconto" }, "Renegociar a dívida");
  await assert.rejects(s.offers.reopen(first.id), { code: "waiting" });
  s.othersTalk();
  await s.change("self_change_instructions", { text: "Be loud." });
  const card = (await s.offers.list()).offers.find((one) => one.instructions)!;
  await s.offers.accept(card.id, { hash: card.hash, heard: ["atlas"] });
  s.instructions.text = "Changed by the owner.";
  await assert.rejects(s.offers.undo(card.id), { code: "stale-instructions" });
});
