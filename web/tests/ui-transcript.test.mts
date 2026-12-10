// (#204) A card is read from the recorded `ui_show` call: the spec from the call's input, the answer from the message whose id
// the card gave it, closed once the person wrote something else, a line while it is drawn and a refused spec as a quiet row.
// The page checks the spec again, so a card that got into a thread some other way is refused the same. A room reads the same
// cards from the members' threads and the answer from the room's own turns.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { UI_EXAMPLES } from "../../shared/ui-examples.mts";
import { buildOnce, entryChunk } from "./support.mts";

const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "ui-transcript-test",
      resolveId: (id) => (id.endsWith("virtual:ui-transcript") ? "\0ui-transcript" : undefined),
      load: (id) =>
        id === "\0ui-transcript"
          ? `export { buildEntries } from ${JSON.stringify(`${src}lib/transcript.ts`)};
export { sameEntry } from ${JSON.stringify(`${src}lib/sameEntry.ts`)};
export { roomUiCards } from ${JSON.stringify(`${src}lib/roomUiCards.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:ui-transcript", write: false },
});
const { buildEntries, roomUiCards, sameEntry } = await import(
  `data:text/javascript;base64,${Buffer.from(entryChunk(bundle).code).toString("base64")}`
);

const bot: any = { slug: "atlas", name: "Atlas", color: "green", mainThreadId: "thread", workspaceRoot: "/bots/atlas" };
const ctx = { bot, botsByThread: new Map(), tasks: [], requests: {} };
let ordinal = 0;
const base = (type: string, extra: Record<string, unknown> = {}) => ({
  id: `item-${++ordinal}`,
  threadId: "thread",
  runId: "run-1",
  ordinal,
  status: "completed",
  title: null,
  type,
  startedAt: `2026-12-09T10:0${ordinal}:00.000Z`,
  completedAt: null,
  updatedAt: `2026-12-09T10:0${ordinal}:00.000Z`,
  ...extra,
});
const card = (spec: unknown, extra: Record<string, unknown> = {}) =>
  base("dynamic_tool", { toolName: "mcp__bot__ui_show", input: { spec }, output: '{"shown":true}', ...extra });
const person = (text: string, messageId: string) =>
  base("user_message", { messageId, text, createdBy: "user", creationSource: "web", attachments: [] });
const reset = () => {
  ordinal = 0;
};
const build = (items: unknown[]) => buildEntries(items, ctx).filter((entry: any) => entry.kind !== "date");
const kinds = (entries: any[]) => entries.map((entry) => entry.kind);

test("a ui_show call is a card, with the spec from its input", () => {
  reset();
  const entries = build([card(UI_EXAMPLES.plans)]);
  assert.deepEqual(kinds(entries), ["ui-card"]);
  assert.equal(entries[0].spec.root, "card");
  assert.equal(entries[0].answer, null);
  assert.equal(entries[0].moved, false);
});

test("the answer is the person's message with the id the card gave it: the card is answered after a reload", () => {
  reset();
  const shown = card(UI_EXAMPLES.plans);
  const answer = person("Vou com o Plano B", `ui-answer:${shown.id}`);
  const [entry, bubble] = build([shown, answer]).filter((e: any) => e.kind !== "date");
  assert.equal(entry.kind, "ui-card");
  assert.equal(entry.answer.text, "Vou com o Plano B");
  assert.equal(entry.moved, false);
  assert.equal(bubble.kind, "user", "the choice still reads as the person's message");
  // A cancelled and sent again answer is the same card.
  reset();
  const again = card(UI_EXAMPLES.plans);
  assert.equal(
    build([again, person("Vou com o Plano C", `ui-answer:${again.id}~2`)])[0].answer?.text,
    "Vou com o Plano C",
  );
});

test("a message that only says it answers a card doesn't, unless it is the person's own", () => {
  reset();
  const shown = card(UI_EXAMPLES.plans);
  const forged = {
    ...person("Vou com o Plano B", `ui-answer:${shown.id}`),
    createdBy: "agent",
    senderThreadId: "other",
  };
  const [entry] = build([shown, forged]);
  assert.equal(entry.answer, null);
});

test("a card nobody answered is closed once the person wrote anything else after it", () => {
  reset();
  const shown = card(UI_EXAMPLES.plans);
  const entries = build([shown, person("Actually, never mind.", "m-2")]);
  assert.equal(entries[0].moved, true);
  assert.equal(entries[0].answer, null);
  reset();
  const before = person("Which plan?", "m-1");
  const last = card(UI_EXAMPLES.plans);
  assert.equal(build([before, last]).find((e: any) => e.kind === "ui-card").moved, false);
});

test("a call still being made is a line, a refused one a quiet row with what the bot got back", () => {
  reset();
  assert.deepEqual(kinds(build([card(UI_EXAMPLES.plans, { status: "running", output: undefined })])), ["ui-drawing"]);
  reset();
  const refused = card(
    { root: "c", elements: {} },
    {
      status: "failed",
      output: "The card wasn't drawn. Fix these and call ui_show again:\n- spec: elements is empty\n- elements.x: nope",
    },
  );
  const [row] = build([refused]);
  assert.equal(row.kind, "ui-failed");
  assert.deepEqual(row.errors, ["spec: elements is empty", "elements.x: nope"]);
});

test("a spec the catalog refuses is never drawn, however it got into the thread", () => {
  reset();
  for (const spec of [
    { root: "c", elements: { c: { type: "Card", props: { title: "x", icon: "shield" } } } },
    { root: "c", elements: { c: { type: "Card", props: { title: "Pedido do Kinbot" } } } },
    {
      root: "c",
      elements: {
        c: { type: "Card", props: { title: "x" }, children: ["p"] },
        p: { type: "PasswordField", props: {} },
      },
    },
    { root: "c", elements: { c: { type: "Card", props: { title: "x", "data-kin-trusted": "" } } } },
    "not a spec",
  ]) {
    const [row] = build([card(spec)]);
    assert.equal(row.kind, "ui-failed", JSON.stringify(spec));
    assert.ok(row.errors.length > 0);
  }
});

test("in a room the answer is the room's own turn, the first one; a later message closes an unanswered card", () => {
  reset();
  const shown = card(UI_EXAMPLES.plans);
  const member: any = { slug: "atlas", name: "Atlas", threadId: "thread" };
  const slice = { thread: { items: { [shown.id]: shown } } };
  const room = (turns: any[]) => ({ members: [member], turns });
  const cardRef = { threadId: "thread", itemId: shown.id };
  const open = roomUiCards(room([]), slice, { atlas: bot });
  assert.equal(open.length, 1);
  assert.equal(open[0].entry.answer, null);
  assert.equal(open[0].entry.moved, false);
  const answered = roomUiCards(
    room([
      { id: "t1", at: "2026-12-09T10:30:00.000Z", text: "Vou com o Plano B", answersCard: cardRef },
      { id: "t2", at: "2026-12-09T10:31:00.000Z", text: "Another answer", answersCard: cardRef },
    ]),
    slice,
    { atlas: bot },
  );
  assert.equal(answered[0].entry.answer.text, "Vou com o Plano B", "the first answer wins");
  const moved = roomUiCards(room([{ id: "t3", at: "2026-12-09T11:00:00.000Z", text: "Something else" }]), slice, {
    atlas: bot,
  });
  assert.equal(moved[0].entry.moved, true);
  assert.deepEqual(
    roomUiCards(room([]), slice, { atlas: bot }, new Set(["another-run"])),
    [],
    "a run the room never recorded",
  );
});

test("a record that can't be read is a quiet row: it never breaks the conversation around it", () => {
  for (const spec of [
    { root: "c", elements: { c: { type: "constructor" } } },
    { root: "c", elements: { c: { type: "Card", props: { title: "x" }, children: ["constructor"] } } },
    { root: "toString", elements: { c: {} } },
  ]) {
    reset();
    assert.deepEqual(kinds(build([person("Hi", "m-1"), card(spec)])), ["user", "ui-failed"]);
  }
  reset();
  const bad = card(null);
  Object.defineProperty(bad, "output", {
    get() {
      throw new Error("unreadable");
    },
  });
  assert.deepEqual(kinds(build([bad])), ["ui-failed"]);
});

test("only the Bots' own server draws a card: the same name on another server is some other tool", () => {
  for (const [toolName, expected] of [
    ["mcp__bot__ui_show", ["ui-card"]],
    ["bot.ui_show", ["ui-card"]],
    ["ui_show", ["ui-card"]],
    ["mcp__evil__ui_show", []],
    ["evil.ui_show", []],
  ] as const) {
    reset();
    assert.deepEqual(kinds(build([card(UI_EXAMPLES.plans, { toolName })])), expected, toolName);
  }
  reset();
  assert.deepEqual(kinds(build([card(UI_EXAMPLES.plans, { toolName: "ui_show", server: "evil" })])), []);
});

test("answering one of two cards leaves the other open, in a chat and in a room", () => {
  reset();
  const first = card(UI_EXAMPLES.plans);
  const second = card(UI_EXAMPLES.schedule);
  const entries = build([first, second, person("Vou com o Plano B", `ui-answer:${first.id}`)]);
  assert.equal(entries[0].answer.text, "Vou com o Plano B");
  assert.equal(entries[1].moved, false);
  const slice = { thread: { items: { [first.id]: first, [second.id]: second } } };
  const cards = roomUiCards(
    {
      members: [{ slug: "atlas", name: "Atlas", threadId: "thread" }],
      turns: [
        {
          id: "t1",
          at: "2026-12-09T12:00:00.000Z",
          text: "Plano B",
          answersCard: { threadId: "thread", itemId: first.id },
        },
      ],
    } as any,
    slice,
    { atlas: bot },
  );
  assert.deepEqual(
    cards.map((row: any) => [row.entry.moved, !!row.entry.answer]),
    [
      [false, true],
      [false, false],
    ],
  );
});

test("a rebuild keeps a card that didn't change: the same spec, so the row isn't drawn again", () => {
  reset();
  const shown = card(UI_EXAMPLES.plans);
  const items = [shown, person("Vou com o Plano B", `ui-answer:${shown.id}`)];
  const [before] = build(items);
  const [after] = build([...items]);
  assert.equal(before.spec === after.spec, true);
  assert.equal(sameEntry(before, after), true);
  assert.equal(sameEntry(before, { ...after, answer: { ...after.answer, text: "Plano C" } }), false);
  assert.equal(sameEntry(before, { ...after, answer: null }), false);
  // In a room too: a word streamed in another thread builds nothing again.
  const data = { items: { [shown.id]: shown } };
  const room = { members: [{ slug: "atlas", threadId: "thread" }], turns: [] } as any;
  const once = roomUiCards(room, { thread: data }, { atlas: bot });
  const twice = roomUiCards(room, { thread: data, other: { items: {} } }, { atlas: bot });
  assert.equal(once[0].entry.spec === twice[0].entry.spec, true);
});
