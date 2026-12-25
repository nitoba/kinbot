// The reserve model in a conversation (#423): the gateway's note that goes on with a stopped answer is a card and never a bubble,
// the plan's own error says nothing twice, and the cards sit in the order things happened.
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { continueId, NOTE_PREFIX, type PlanProvider, type ReserveEvent } from "../../shared/reserve.mts";
import { candidatesFor, otherCompany, planLine, plansOf } from "../src/lib/kinbot/reserveModel.ts";
import { setLocale } from "../src/lib/i18n.ts";
import { buildOnce, entryChunk } from "./support.mts";

const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "reserve-transcript-entry",
      resolveId: (id) => (id.endsWith("virtual:reserve-transcript") ? "\0reserve-transcript" : undefined),
      load: (id) =>
        id === "\0reserve-transcript"
          ? `export { buildEntries } from ${JSON.stringify(`${src}lib/transcript.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:reserve-transcript", write: false },
});
const entry = entryChunk(bundle);
assert.ok(entry, "test bundle has an entry point");
const { buildEntries } = await import(`data:text/javascript;base64,${Buffer.from(entry.code).toString("base64")}`);

const at = (minute: number) => new Date(Date.UTC(2026, 11, 24, 13, minute)).toISOString();
const OPUS = { instanceId: "claude", model: "opus" };
const GPT = { instanceId: "codex", model: "gpt" };
const item = (ordinal: number, more: object) => ({
  id: `i${ordinal}`,
  ordinal,
  runId: "r1",
  status: "completed",
  startedAt: at(ordinal),
  updatedAt: at(ordinal),
  ...more,
});
const ctx = (reserve: ReserveEvent[], more: object = {}) =>
  ({
    bot: { slug: "atlas", name: "Atlas", workspaceRoot: "/x" },
    botsByThread: new Map(),
    tasks: [],
    requests: {},
    reserve,
    ...more,
  }) as never;
const kinds = (items: object[], reserve: ReserveEvent[], more?: object) =>
  buildEntries(items as never, ctx(reserve, more)).flatMap((one: { kind: string }) =>
    one.kind === "date" ? [] : [one.kind],
  );

test("a switch before a message is one card before it, and T3's line about the model isn't said again", () => {
  const event: ReserveEvent = {
    id: "e",
    at: Date.parse(at(2)) - 1000,
    kind: "switched",
    from: OPUS,
    to: GPT,
    why: { kind: "percent", percent: 90 },
    renewsAt: null,
  };
  const items = [
    item(1, { type: "assistant_message", text: "Separei 3 hotéis." }),
    item(2, { type: "user_message", messageId: "m2", text: "E cachorro?", createdBy: "user", creationSource: "web" }),
  ];
  const modelSwitches = new Map([["m2", "Opus → GPT-5"]]);
  assert.deepEqual(kinds(items, [event], { modelSwitches }), ["bot", "reserve", "user"]);
  assert.deepEqual(kinds(items, [], { modelSwitches }), ["bot", "model-switch", "user"]);
});

test("a stopped answer: the error and the gateway's note leave, the card stays", () => {
  const items = [
    item(1, { type: "user_message", messageId: "m1", text: "Oi", createdBy: "user", creationSource: "web" }),
    item(2, { type: "error", failure: { message: "You've hit your limit" } }),
    item(4, {
      type: "user_message",
      messageId: continueId("r1"),
      text: "[Kinbot] …",
      createdBy: "agent",
      creationSource: "server",
      runId: "r2",
    }),
    item(5, { type: "assistant_message", text: "Olá!", runId: "r2" }),
  ];
  const event: ReserveEvent = {
    id: "e",
    at: Date.parse(at(3)),
    kind: "switched",
    runId: "r1",
    from: OPUS,
    to: GPT,
    why: { kind: "stopped" },
    renewsAt: null,
  };
  assert.deepEqual(kinds(items, [event]), ["user", "reserve", "bot"]);
  assert.deepEqual(kinds(items.slice(0, 2), []), ["user", "error"], "a limit nobody handles is said as before");
  const waiting: ReserveEvent = {
    id: "w",
    at: Date.parse(at(3)),
    kind: "waiting",
    from: OPUS,
    to: GPT,
    until: null,
    runId: "r1",
  };
  assert.deepEqual(kinds(items.slice(0, 2), [waiting]), ["user", "reserve"]);
});

const said = (text: string) => [
  item(1, {
    type: "user_message",
    messageId: `${NOTE_PREFIX}r1`,
    text: "[Kinbot] …",
    createdBy: "agent",
    creationSource: "server",
    runId: "r2",
  }),
  item(2, { type: "assistant_message", text, runId: "r2" }),
];
test("the note a model that took over is told never shows, nor its 'ok'; what it answers besides that does", () => {
  assert.deepEqual(kinds(said("ok"), []), []);
  assert.deepEqual(kinds(said("Dois aceitam."), []), ["bot"]);
});

test("a card that waits for an answer stays open when the answer goes on: only a person's words close it", () => {
  const card = item(1, {
    type: "dynamic_tool",
    toolName: "mcp__bot__location_ask",
    input: {},
    output: '{"shown":true}',
  });
  const offer = item(2, {
    type: "dynamic_tool",
    toolName: "mcp__bot__skill_offer",
    input: { title: "Conferir a fatura" },
    output: JSON.stringify({ offered: true, offerId: "01234567-89ab-cdef-0123-456789abcdef" }),
  });
  const moved = (createdBy: string, messageId: string) => {
    const last = {
      type: "user_message",
      messageId,
      text: "Continue",
      createdBy,
      creationSource: "server",
      runId: "r2",
    };
    const entries = buildEntries([card, offer, item(3, last)] as never, ctx([])) as { kind: string; moved?: boolean }[];
    assert.ok(entries.some((one) => one.kind === "skill-offer"));
    return !!entries.find((one) => one.kind === "location-ask")!.moved;
  };
  assert.equal(moved("agent", continueId("r1")), false);
  assert.equal(moved("agent", `${NOTE_PREFIX}r1`), false);
  assert.equal(moved("user", "m2"), true);
});

const window = (percent: number) => ({ windows: [{ id: "x", usedPercent: percent }] });
const plans: PlanProvider[] = [
  {
    instanceId: "claude",
    driver: "claudeAgent",
    displayName: "Claude",
    models: [{ slug: "opus" }, { slug: "sonnet" }],
    usageLimits: window(62),
  },
  {
    instanceId: "codex",
    driver: "codex",
    displayName: "Codex",
    models: [{ slug: "gpt", name: "GPT-5" }],
    usageLimits: window(41),
  },
  {
    instanceId: "google",
    driver: "opencode",
    displayName: "Gemini",
    auth: { type: "apiKey" },
    models: [{ slug: "pro" }],
  },
];

test("what the settings say: the other company, a reserve near its end, one that is gone", () => {
  setLocale("pt-BR");
  const how = { covered: null, at: 90 } as const;
  assert.equal(planLine(plans[0]!, { model: GPT }, plans, how).text, "As conversas passam a ir também para a OpenAI.");
  const full = plans.with(1, { ...plans[1]!, usageLimits: window(93) });
  assert.equal(planLine(plans[0]!, { model: GPT }, full, how).tone, "warn");
  assert.deepEqual(planLine(plans[0]!, { model: { instanceId: "codex", model: "old" } }, plans, how).fix, "other");
  assert.match(planLine(plans[0]!, { model: GPT }, plans, { ...how, covered: ["claude"] }).text, /isolados/u);
  assert.equal(otherCompany(plans[0], { model: OPUS }, plans), null);
  assert.deepEqual(
    plansOf(plans, { on: true, at: 90, plans: {}, bots: {} }).map((plan) => plan.instanceId),
    ["claude", "codex"],
  );
});

test("one model of each account to choose, the plan's own last and never the model in use", () => {
  const list = candidatesFor(plans[0], null, plans, null, OPUS);
  assert.deepEqual(
    list.map((one) => one.choice.model.model),
    ["gpt", "pro", "sonnet"],
  );
  assert.equal(list[0]!.line, "Codex, 41% usado");
  assert.deepEqual(
    list.map((one) => one.paid),
    [false, true, false],
  );
  assert.deepEqual(
    candidatesFor(plans[0], null, plans, ["claude"], OPUS).map((one) => one.blocked),
    [true, true, false],
  );
});
