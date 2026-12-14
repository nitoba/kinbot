// (#307) The bot's side of the dashboard in a chat: a pin it made is one line with Undo, an offer it made is Pin and No, and
// neither shows up when the gateway refused it. The tool's row says what happened, never a chat's id.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { describeCall } from "../src/lib/kinbot/toolCall.ts";
import type { TurnItem } from "../src/lib/types.ts";
import { buildOnce, entryChunk } from "./support.mts";

const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "dashboard-transcript-test",
      resolveId: (id) => (id.endsWith("virtual:dashboard-transcript") ? "\0dashboard-transcript" : undefined),
      load: (id) =>
        id === "\0dashboard-transcript"
          ? `export { buildEntries } from ${JSON.stringify(`${src}lib/transcript.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:dashboard-transcript", write: false },
});
const { buildEntries } = await import(
  `data:text/javascript;base64,${Buffer.from(entryChunk(bundle).code).toString("base64")}`
);

const bot: any = { slug: "financas", name: "Finanças", color: "orange", mainThreadId: "thread", workspaceRoot: "/b" };
const ctx = { bot, botsByThread: new Map(), tasks: [], requests: {} };
const spec = {
  root: "c",
  elements: {
    c: { type: "Card", props: { title: "Light bill" }, children: ["v"] },
    v: { type: "Stat", props: { value: "R$ 184,20" } },
  },
};
let ordinal = 0;
const call = (tool: string, output: unknown, extra: Record<string, unknown> = {}) => ({
  id: `item-${++ordinal}`,
  threadId: "thread",
  runId: "run-1",
  ordinal,
  status: "completed",
  title: null,
  type: "dynamic_tool",
  toolName: `mcp__bot__${tool}`,
  input: { threadId: "thread", spec, ask: "How much is the light bill?" },
  output: JSON.stringify(output),
  startedAt: `2026-12-13T10:0${ordinal}:00.000Z`,
  completedAt: null,
  updatedAt: `2026-12-13T10:0${ordinal}:00.000Z`,
  ...extra,
});
const build = (items: unknown[]) =>
  buildEntries(items, ctx).filter((entry: any) => entry.kind === "dash-pinned" || entry.kind === "dash-suggest");

test("a pin the bot made is one line about that card, an offer is the card's title and question", () => {
  const [pinned, offered] = build([
    call("dashboard_pin", { pinned: true, cardId: "card_abcdefgh12", keptUpToDate: true }),
    call("dashboard_suggest", { shown: true }),
  ]);
  assert.deepEqual(
    { kind: pinned.kind, cardId: pinned.cardId, title: pinned.title },
    { kind: "dash-pinned", cardId: "card_abcdefgh12", title: "Light bill" },
  );
  assert.deepEqual(
    { kind: offered.kind, title: offered.title, ask: offered.ask },
    { kind: "dash-suggest", title: "Light bill", ask: "How much is the light bill?" },
  );
});

test("nothing while it runs, nothing when the gateway refused, nothing for a spec that isn't valid", () => {
  assert.deepEqual(
    build([
      call("dashboard_pin", null, { status: "inProgress" }),
      call("dashboard_pin", { error: "The dashboard holds at most 60 cards." }),
      call("dashboard_suggest", { shown: false, note: "You said no." }),
      call("dashboard_suggest", { shown: true }, { input: { threadId: "thread", spec: { root: "x" }, ask: "?" } }),
    ]),
    [],
  );
});

test("the tool's row says what it did, without a chat's id as its chip", () => {
  for (const tool of ["dashboard_pin", "dashboard_suggest", "dashboard_card_update"]) {
    const row = describeCall(call(tool, { shown: true, cardId: "card_abcdefgh12" }) as unknown as TurnItem);
    assert.equal(row?.target, null, tool);
  }
});
