// fork: the conversation gets one Browser card per run that used T3's browser, where its first call is; the calls
// themselves stay hidden, as every tool call does (#119).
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
      name: "browser-transcript-test",
      resolveId: (id) => (id.endsWith("virtual:browser-transcript") ? "\0browser-transcript" : undefined),
      load: (id) =>
        id === "\0browser-transcript"
          ? `export { buildEntries } from ${JSON.stringify(`${src}lib/transcript.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:browser-transcript", write: false },
});
const { buildEntries } = await import(
  `data:text/javascript;base64,${Buffer.from(entryChunk(bundle).code).toString("base64")}`
);

const item = (ordinal: number, runId: string, tool: string, extra: Record<string, unknown> = {}) => ({
  id: `item-${ordinal}`,
  threadId: "thread",
  runId,
  ordinal,
  status: "completed",
  title: null,
  type: "dynamic_tool",
  toolName: `mcp__t3-code__preview_${tool}`,
  input: {},
  startedAt: "2026-12-08T10:44:00.000Z",
  completedAt: null,
  updatedAt: "2026-12-08T10:45:00.000Z",
  parentItemId: null,
  ...extra,
});
const ctx = { bot: { slug: "a", name: "Atlas" }, botsByThread: new Map(), tasks: [], requests: {} };

test("one card per run, placed at its first browser call, even when that call failed", () => {
  const items = [
    item(1, "run-1", "navigate", { status: "failed" }),
    item(2, "run-1", "act", { input: { action: "click", x: 1, y: 1 } }),
    item(3, "run-2", "act", { input: { action: "scroll", deltaY: 10 } }),
    item(4, "run-2", "status"),
  ];
  const cards = buildEntries(items, ctx).filter((entry: { kind: string }) => entry.kind === "browser");
  assert.deepEqual(
    cards.map((card: { id: string; runId: string }) => [card.id, card.runId]),
    [
      ["item-1", "run-1"],
      ["item-3", "run-2"],
    ],
  );
});

test("a run that never used the browser has no card, and neither does T3's other tools", () => {
  const items = [item(1, "run-1", "act"), { ...item(2, "run-1", "act"), toolName: "mcp__t3-code__html_render" }];
  assert.equal(
    buildEntries([items[1]], ctx).some((entry: { kind: string }) => entry.kind === "browser"),
    false,
  );
  assert.equal(buildEntries([], ctx).length, 0);
});
