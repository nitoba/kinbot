// (#297, #300) A bot's change to itself and the app it asks for are read from the recorded calls on its own tool server: the
// change by the id the gateway gave it (its Undo reads the gateway), the app card by its words and, once connected, by the
// message the page sent with an id made from the card's. That message is never a bubble: the card says it. "What I did"
// lists the change with its sentence and the change's id, and the call is not a plain tool row.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildOnce, entryChunk } from "./support.mts";

const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "change-connect-test",
      resolveId: (id) => (id.endsWith("virtual:change-connect") ? "\0change-connect" : undefined),
      load: (id) =>
        id === "\0change-connect"
          ? `export { buildEntries } from ${JSON.stringify(`${src}lib/transcript.ts`)};
export { collectEvidence } from ${JSON.stringify(`${src}lib/kinbot/whatIDid.ts`)};
export { blockAnchors } from ${JSON.stringify(`${src}lib/kinbot/whatIDidPlace.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:change-connect", write: false },
});
const { buildEntries, collectEvidence, blockAnchors } = await import(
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
  startedAt: `2026-12-13T09:1${ordinal}:00.000Z`,
  completedAt: null,
  updatedAt: `2026-12-13T09:1${ordinal}:00.000Z`,
  ...extra,
});
const tool = (name: string, input: unknown, output: string, extra: Record<string, unknown> = {}) =>
  base("dynamic_tool", { toolName: `mcp__bot__${name}`, input, output, ...extra });
const person = (text: string, messageId: string) =>
  base("user_message", { messageId, text, createdBy: "user", creationSource: "web", attachments: [] });
const build = (items: unknown[]) => buildEntries(items, ctx).filter((entry: any) => entry.kind !== "date");
const CHANGE = '{"changed":true,"changeId":"chg_0123456789abcdef","note":"…"}';

test("a change the gateway recorded is one sentence, read by its id", () => {
  ordinal = 0;
  const [entry] = build([
    tool(
      "self_change_instructions",
      {
        text: "…",
        summary: "Ajustei minhas instruções",
        detail: "Resumir e-mails do banco em até 3 linhas.",
        threadId: "t",
      },
      CHANGE,
    ),
  ]);
  assert.equal(entry.kind, "self-change");
  assert.equal(entry.subject, "instructions");
  assert.equal(entry.changeId, "chg_0123456789abcdef");
  assert.equal(entry.summary, "Ajustei minhas instruções");
  assert.equal(entry.detail, "Resumir e-mails do banco em até 3 linhas.");
});

test("a change that wasn't made (refused, still running, nothing to change) shows nothing", () => {
  ordinal = 0;
  const entries = build([
    tool("self_change_skill", { name: "x", summary: "Fixed it" }, "name must be lower case", { status: "failed" }),
    tool("self_change_skill", { name: "x", summary: "Fixing it" }, "", { status: "inProgress" }),
    tool("self_change_setting", { setting: "color", summary: "Recoloured" }, '{"changed":false}'),
  ]);
  assert.deepEqual(
    entries.map((entry: any) => entry.kind),
    [],
  );
});

test("the app card waits, then reads as connected from the hidden message the page sent", () => {
  ordinal = 0;
  const ask = tool("app_connect", { app: "Gmail", why: "Para ler os e-mails do banco." }, '{"shown":true}');
  const [waiting] = build([ask]);
  assert.equal(waiting.kind, "app-connect");
  assert.equal(waiting.app, "Gmail");
  assert.equal(waiting.connected, null);
  assert.equal(waiting.moved, false);
  const entries = build([ask, person("Conectei o Gmail. Pode continuar o que eu pedi.", `app-connected:${ask.id}`)]);
  assert.deepEqual(
    entries.map((entry: any) => entry.kind),
    ["app-connect"],
    "the message that carries the request on is not a bubble",
  );
  assert.equal(entries[0].connected.messageId, `app-connected:${ask.id}`);
});

test("writing something else instead of connecting closes the app card", () => {
  ordinal = 0;
  const ask = tool("app_connect", { app: "Gmail", why: "" }, '{"shown":true}');
  const entries = build([ask, person("deixa, eu colo aqui", "m-2")]);
  assert.equal(entries[0].kind, "app-connect");
  assert.equal(entries[0].moved, true);
});

test("What I did lists the change with its sentence and id; the app request is not a row", () => {
  ordinal = 0;
  const items = [
    tool(
      "self_change_skill",
      { name: "notas-fiscais", text: "…", summary: "Corrigi a habilidade Notas fiscais" },
      CHANGE,
    ),
    tool("app_connect", { app: "Gmail", why: "" }, '{"shown":true}'),
  ];
  const evidence = collectEvidence(items, "run-1", { workspaceRoot: "/bots/atlas" });
  assert.equal(evidence.tools.length, 1);
  assert.equal(evidence.tools[0].label, "Corrigi a habilidade Notas fiscais");
  assert.deepEqual(evidence.tools[0].change, { id: "chg_0123456789abcdef", subject: "skill" });
});

test("a change made before the bot wrote anything goes under its first words, inside its turn", () => {
  ordinal = 0;
  const entries = build([
    person("Corrige a nota", "m-1"),
    tool("self_change_skill", { name: "notas", text: "…", summary: "Corrigi a habilidade" }, CHANGE),
    base("assistant_message", { messageId: "a-1", text: "Pronto." }),
  ]);
  assert.deepEqual(
    entries.map((entry: any) => entry.kind),
    ["user", "bot", "self-change"],
  );
});

test("What I did goes after a change the chat drew under the bot's words", () => {
  ordinal = 0;
  const items = [
    person("Corrige a nota", "m-1"),
    tool("self_change_skill", { name: "notas", text: "…", summary: "Corrigi a habilidade" }, CHANGE),
    base("assistant_message", { messageId: "a-1", text: "Pronto." }),
  ];
  const shown = build(items).map((entry: any) => ({
    id: entry.id,
    ordinal: items.find((item) => item.id === entry.id)!.ordinal,
    runId: entry.runId ?? null,
  }));
  const turns = new Map([["run-1", { evidence: {}, answer: "Pronto." }]]);
  const anchors = blockAnchors(turns, new Map([["run-1", items]]), shown);
  assert.deepEqual(
    [...anchors.keys()],
    [items[1]!.id],
    "the block follows the change card, the last thing of the turn",
  );
});
