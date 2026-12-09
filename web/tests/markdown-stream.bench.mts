// Not part of the suite (`bun run test` runs `*.test.mts`): a measurement. Streams one ~20 KB reply (prose, a
// 30-row table, two code blocks, formulas) into the real message renderer in ~200 cumulative chunks, the way
// T3 sends it, and reports what rendering cost. jsdom has no layout or paint, so the numbers are parse + React
// + DOM work only, the part this change moves.
//
//   node web/tests/markdown-stream.bench.mts                      the app's RichMarkdown
//   BENCH_COMPONENT=/abs/Other.tsx node web/tests/markdown-stream.bench.mts   any module that exports RichMarkdown
//
// It also drives the store's frame batcher with the same 200 chunks arriving every 4 ms, and counts renders.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MessageChannel } from "node:worker_threads";
import { JSDOM } from "jsdom";
import { buildOnce, entryChunk } from "./support.mts";

const window = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "https://stream-bench.test",
  pretendToBeVisual: true,
}).window;
for (const key of [
  "window",
  "document",
  "navigator",
  "Element",
  "HTMLElement",
  "SVGElement",
  "DOMParser",
  "MutationObserver",
  "CSSStyleSheet",
  "getComputedStyle",
  "Node",
  "Event",
  "MouseEvent",
  "requestAnimationFrame",
  "cancelAnimationFrame",
]) {
  Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
}
const channels: MessageChannel[] = [];
(globalThis as any).MessageChannel = class extends MessageChannel {
  constructor() {
    super();
    channels.push(this);
  }
};

const src = fileURLToPath(new URL("../src/", import.meta.url));
const component = process.env.BENCH_COMPONENT ?? src + "components/RichMarkdown.tsx";
const directory = await mkdtemp(join(tmpdir(), "bot-stream-bench-"));
await symlink(fileURLToPath(new URL("../node_modules/", import.meta.url)), join(directory, "node_modules"), "dir");

const prose = (n: number) =>
  `Paragraph ${n}: the **gateway** keeps a *cumulative* copy of the reply, so every chunk repeats everything before it. ` +
  "A `Map` per thread holds the latest item, and [the docs](https://example.com/docs) explain why. " +
  "Words that keep the line long enough to wrap in a bubble. ".repeat(3) +
  "\n";

/** About 20 KB: the shapes a long answer has, in the order they usually come. */
export function reply(): string {
  const parts: string[] = ["## Findings\n"];
  for (let i = 1; i <= 8; i++) parts.push(prose(i));
  parts.push("| # | Name | Status | Latency (ms) | Notes |\n| --- | --- | --- | ---: | --- |");
  for (let i = 1; i <= 30; i++)
    parts.push(
      `| ${i} | service-${i} | ${i % 3 ? "ok" : "slow"} | ${40 + i * 7} | row ${i} with \`code\` and **bold** text |`,
    );
  parts.push("");
  for (let i = 9; i <= 14; i++) parts.push(prose(i));
  parts.push(
    "```ts\n" +
      Array.from(
        { length: 40 },
        (_, i) => `export function step${i}(input: number): number { return input * ${i} + ${i % 7}; }`,
      ).join("\n") +
      "\n```\n",
  );
  parts.push(
    "The cost is $x^2 + y^2 = z^2$ per request, and in total:\n\n$$\n\\sum_{i=1}^{n} \\frac{1}{i^2} = \\frac{\\pi^2}{6}\n$$\n",
  );
  for (let i = 15; i <= 18; i++) parts.push(prose(i));
  parts.push(
    "```python\n" +
      Array.from(
        { length: 40 },
        (_, i) => `def handler_${i}(event):\n    return {"id": ${i}, "ok": event.get("ok", True)}`,
      ).join("\n") +
      "\n```\n",
  );
  parts.push(
    ...Array.from(
      { length: 12 },
      (_, i) => `- item ${i + 1}: a short list entry with a [link](https://example.com/${i}) and \`code\``,
    ),
    "",
  );
  for (let i = 19; i <= 30; i++) parts.push(prose(i));
  return parts.join("\n");
}

const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: [
    {
      name: "stream-bench-entry",
      resolveId: (id) => (id.endsWith("virtual:stream-bench") ? "\0stream-bench" : undefined),
      load: (id) =>
        id === "\0stream-bench"
          ? `
      export { createElement } from "react";
      export { flushSync } from "react-dom";
      export { createRoot } from "react-dom/client";
      export { RichMarkdown } from ${JSON.stringify(component)};
      export { createTurnItemBatcher } from ${JSON.stringify(src + "store/turnItemBatch.ts")};`
          : undefined,
    },
  ],
  ssr: { noExternal: true, external: ["mermaid", "dompurify", "katex"] },
  build: { ssr: "virtual:stream-bench", write: false },
});
for (const output of bundle.output)
  if (output.type === "chunk") {
    await mkdir(dirname(join(directory, output.fileName)), { recursive: true });
    await writeFile(join(directory, output.fileName), output.code);
  }
const entry = entryChunk(bundle);
const {
  createElement: h,
  flushSync,
  createRoot,
  RichMarkdown,
  createTurnItemBatcher,
} = await import(pathToFileURL(join(directory, entry.fileName)).href);

const text = reply();
const CHUNKS = 200;
const cuts = Array.from({ length: CHUNKS }, (_, i) => Math.round((text.length * (i + 1)) / CHUNKS));
assert.ok(text.length > 18_000 && text.length < 24_000, `the reply is about 20 KB (${text.length})`);

const stats = (times: number[]) => {
  const sorted = times.toSorted((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];
  return { total: times.reduce((a, b) => a + b, 0), median: at(0.5), p95: at(0.95), max: sorted.at(-1)! };
};

const host = document.createElement("main");
document.body.append(host);
const root = createRoot(host);
// Warm up the module graph, KaTeX and the highlighter on a throwaway message, so the run measures chunks.
const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
flushSync(() => root.render(h(RichMarkdown, { streaming: false }, text)));
await settle(300);
flushSync(() => root.render(h(RichMarkdown, { streaming: false }, "")));

const times: number[] = [];
for (let i = 0; i < CHUNKS; i++) {
  const started = performance.now();
  flushSync(() => root.render(h(RichMarkdown, { streaming: i < CHUNKS - 1 }, text.slice(0, cuts[i]))));
  times.push(performance.now() - started);
}
await settle(200);
const render = stats(times);

// The same chunks through the store's batcher, one every 4 ms (a fast stream), with a 16 ms frame.
let applied = 0,
  lastText = "";
const batcher = createTurnItemBatcher(
  (_thread: string, items: { id: string; text: string }[]) => {
    applied++;
    lastText = items.at(-1)!.text;
  },
  (run: () => void) => {
    const timer = setTimeout(run, 16);
    return () => clearTimeout(timer);
  },
);
for (let i = 0; i < CHUNKS; i++) {
  batcher.queue("thread", { id: "reply", text: text.slice(0, cuts[i]) });
  await new Promise((resolve) => setTimeout(resolve, 4));
}
batcher.flush();
assert.equal(lastText, text, "the last chunk is applied");

const ms = (n: number) => n.toFixed(2);
console.log(
  JSON.stringify(
    {
      component: component.replace(src, "src/"),
      bytes: text.length,
      chunks: CHUNKS,
      renderTotalMs: +ms(render.total),
      renderMedianMs: +ms(render.median),
      renderP95Ms: +ms(render.p95),
      renderMaxMs: +ms(render.max),
      slowestChunk: times.indexOf(render.max) + 1,
      lastChunkMs: +ms(times.at(-1)!),
      storeUpdatesForChunks: { events: CHUNKS, applied },
    },
    null,
    2,
  ),
);

root.unmount();
for (const channel of channels) {
  channel.port1.close();
  channel.port2.close();
}
window.close();
await rm(directory, { recursive: true, force: true });
process.exit(0);
