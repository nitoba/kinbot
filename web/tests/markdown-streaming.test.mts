import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { MessageChannel } from "node:worker_threads";
import { JSDOM } from "jsdom";
import { buildOnce, entryChunk } from "./support.mts";
import { fileURLToPath } from "node:url";

// The real renderer while a reply streams in: Streamdown with Kinbot's plugins. jsdom has no layout, so these
// assertions verify content, structure and safety, not how the fade looks. A DOM node is compared with
// `assert.ok(a === b)`: a failing `assert.equal` on elements prints the whole document.
const window = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "https://markdown-streaming.test",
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
Object.defineProperty(window.SVGElement.prototype, "getComputedTextLength", {
  configurable: true,
  value() {
    return (this.textContent ?? "").length * 8;
  },
});
Object.defineProperty(window.SVGElement.prototype, "getBBox", {
  configurable: true,
  value() {
    return { x: 0, y: 0, width: Math.max(16, (this.textContent ?? "").length * 8), height: 20 };
  },
});
const channels = [];
globalThis.MessageChannel = class extends MessageChannel {
  constructor() {
    super();
    channels.push(this);
  }
};
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const src = fileURLToPath(new URL("../src/", import.meta.url));
const directory = await mkdtemp(join(tmpdir(), "bot-markdown-streaming-"));
await symlink(fileURLToPath(new URL("../node_modules/", import.meta.url)), join(directory, "node_modules"), "dir");
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  define: { "process.env.NODE_ENV": '"development"' },
  plugins: [
    {
      name: "markdown-streaming-test-entry",
      resolveId: (id) => (id.endsWith("virtual:markdown-streaming-tests") ? "\0markdown-streaming-tests" : undefined),
      load: (id) =>
        id === "\0markdown-streaming-tests"
          ? `
      export { createElement, act } from "react";
      export { createRoot } from "react-dom/client";
      export { RichMarkdown } from ${JSON.stringify(src + "components/RichMarkdown.tsx")};`
          : undefined,
    },
  ],
  ssr: { noExternal: true, external: ["mermaid", "dompurify", "katex"] },
  build: { ssr: "virtual:markdown-streaming-tests", write: false },
});
for (const output of bundle.output)
  if (output.type === "chunk") {
    await mkdir(dirname(join(directory, output.fileName)), { recursive: true });
    await writeFile(join(directory, output.fileName), output.code);
  }
const entry = entryChunk(bundle);
assert.ok(entry);
const {
  createElement: h,
  act,
  createRoot,
  RichMarkdown,
} = await import(pathToFileURL(join(directory, entry.fileName)).href);
let root, host, copied;
beforeEach(() => {
  copied = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (text) => copied.push(text) },
  });
  Object.defineProperty(window, "isSecureContext", { configurable: true, value: true });
  host = document.createElement("main");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  document.documentElement.classList.remove("dark");
});
after(async () => {
  for (const channel of channels) {
    channel.port1.close();
    channel.port2.close();
  }
  window.close();
  await rm(directory, { recursive: true, force: true });
});
const render = async (text, props = {}) => {
  await act(async () => root.render(h(RichMarkdown, props, text)));
  // The first formula loads KaTeX and shows its source until then.
  if (document.querySelector(".rich-math-literal")) await waitFor(() => !document.querySelector(".rich-math-literal"));
};
const waitFor = async (predicate) => {
  const deadline = Date.now() + 7000;
  while (!predicate()) {
    if (Date.now() > deadline) assert.fail("Expected renderer state did not appear.");
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
  }
};

const blocks = () =>
  [...document.querySelectorAll(".md-body > *")].map((block) => block.textContent.replace(/\s+/g, " ").trim());
const live = (text) => render(text, { streaming: true });
const html = () => document.querySelector(".md-body")?.innerHTML ?? "";

test("an unfinished reply reads as formatted text, not as raw Markdown syntax", async () => {
  await live("Here is **bold that has not closed");
  assert.equal(document.querySelector("strong")?.textContent, "bold that has not closed");
  await live("Run `npm test");
  assert.equal(document.querySelector("code")?.textContent, "npm test");
  await live("```ts\nconst answer = 4");
  assert.ok(document.querySelector(".md-code-block"), "an open fence is already a code block");
  assert.match(document.querySelector(".md-code-block pre").textContent, /const answer = 4/);
  assert.ok(!/```/.test(document.body.textContent), "the fence marks are not shown");
});

test("an unfinished link shows its words and an unfinished image shows nothing broken", async () => {
  await live("Read [the docs](https://exam");
  assert.ok(!document.querySelector("a"), "no link until its address is complete");
  assert.match(document.body.textContent, /Read the docs/);
  assert.ok(!/streamdown:/.test(html()), "no placeholder address leaks");
  await live("Look ![a chart](https://example.com/c.p");
  assert.ok(!document.querySelector("img"));
  await live("Read [the docs](https://example.com/docs) now");
  assert.equal(document.querySelector("a").getAttribute("href"), "https://example.com/docs");
});

test("new words fade in and a caret follows only while the reply streams", async () => {
  await live("First paragraph.\n\nSecond words arrive");
  assert.ok(document.querySelectorAll("[data-sd-animate]").length >= 3, "words are wrapped for the fade");
  assert.match(document.querySelector(".md-body").getAttribute("style") ?? "", /--streamdown-caret/);
  await render("First paragraph.\n\nSecond words arrive", { streaming: false });
  assert.equal(document.querySelectorAll("[data-sd-animate]").length, 0, "a finished reply has no animated words");
  assert.ok(!/--streamdown-caret/.test(document.querySelector(".md-body").getAttribute("style") ?? ""), "and no caret");
  assert.equal(document.querySelector(".md-body").textContent, "First paragraph.Second words arrive");
});

test("a message that was never streamed renders once, with no animation or caret", async () => {
  await render("Hello **there**.\n\n```ts\nconst a = 1;\n```", {});
  assert.equal(document.querySelectorAll("[data-sd-animate]").length, 0);
  assert.ok(!/--streamdown-caret/.test(document.querySelector(".md-body").getAttribute("style") ?? ""));
  assert.equal(document.querySelector("strong").textContent, "there");
});

test("blocks that are done are not rebuilt while later ones stream in, and the end does not remount them", async () => {
  await live("First paragraph.\n\n```ts\nconst a = 1;\n```\n\nThird");
  const paragraph = document.querySelector(".md-body > p"),
    code = document.querySelector(".md-code-block");
  assert.ok(paragraph && code);
  await live("First paragraph.\n\n```ts\nconst a = 1;\n```\n\nThird paragraph keeps growing");
  assert.ok(document.querySelector(".md-body > p") === paragraph, "the first paragraph is the same element");
  assert.ok(document.querySelector(".md-code-block") === code, "so is the code block");
  await render("First paragraph.\n\n```ts\nconst a = 1;\n```\n\nThird paragraph keeps growing", { streaming: false });
  assert.ok(
    document.querySelector(".md-code-block") === code,
    "a finished reply keeps its code block (no flash back to plain)",
  );
});

test("formulas render while the words around them fade in", async () => {
  await live("The cost is $x^2+1$ for each request, then more words");
  await waitFor(() => !document.querySelector(".rich-math-literal"));
  assert.equal(document.querySelector(".rich-math annotation")?.textContent, "x^2+1");
  assert.ok(document.querySelectorAll("[data-sd-animate]").length > 0);
});

test("a bot cannot put HTML, scripts or unsafe addresses on the page, streaming or not", async () => {
  for (const streaming of [true, false]) {
    await render(
      "<script>alert(1)</script>\n\n<div onclick=x>box</div>\n\nText <b>b</b> <img src=x onerror=alert(1)> [bad](javascript:alert(1)) [mail](mailto:a@b.co) ![pixel](data:image/png;base64,AAAA) [ok](https://example.com)",
      { streaming },
    );
    assert.ok(!document.querySelector(".md-body :is(script, div, img)"), `no HTML elements (streaming ${streaming})`);
    const hrefs = [...document.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    assert.ok(!hrefs.some((href) => /^javascript:/i.test(href ?? "")), "no javascript: link");
    assert.deepEqual(hrefs.filter(Boolean).toSorted(), ["https://example.com", "mailto:a@b.co"]);
  }
});

test("bot names and thread links still become links while streaming", async () => {
  await render("Ask @Atlas about it", {
    streaming: true,
    bots: [{ slug: "atlas", name: "Atlas" }],
    components: { a: ({ href, children }) => h("a", { "data-test-href": href }, children) },
  });
  assert.equal(document.querySelector("a[data-test-href]")?.getAttribute("data-test-href"), "bot:atlas");
});

test("the reply grows chunk by chunk to the same page a one-shot render gives", async () => {
  const text =
    "# Title\n\nSome *emphasis* and a [link](https://example.com).\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n- one\n- two\n\n```py\nprint(1)\n```\n\nDone.";
  for (let end = 1; end <= text.length; end += 7) await live(text.slice(0, end));
  await render(text, { streaming: false });
  const streamed = blocks();
  await act(async () => root.unmount());
  document.body.replaceChildren();
  host = document.createElement("main");
  document.body.append(host);
  root = createRoot(host);
  await render(text, {});
  assert.deepEqual(streamed, blocks());
  assert.equal(streamed.length, 6, "heading, paragraph, table, list, code, last line");
});

test("a reply that has ended shows exactly what the bot wrote, with nothing repaired", async () => {
  for (const text of [
    "Rode em todos os *.ts do projeto",
    "usa **kwargs aqui",
    "chama _private agora",
    "lista [a, b",
    "use if x <y",
  ]) {
    await live(text.slice(0, -3));
    await live(text);
    await render(text, { streaming: false });
    assert.equal(document.querySelector(".md-body").textContent, text);
  }
});

test("a formula with a blank line in it is whole again once the reply ends", async () => {
  const text = "Antes \\[\nx^2\n\n+ y\n\\] depois";
  await live(text);
  await render(text, { streaming: false });
  const streamed = html();
  await act(async () => root.unmount());
  document.body.replaceChildren();
  host = document.createElement("main");
  document.body.append(host);
  root = createRoot(host);
  await render(text, {});
  assert.equal(streamed, html());
});

test("a reply that lands in one piece is not held back word by word", async () => {
  await live("palavra ".repeat(400));
  const delays = [...document.querySelectorAll("[data-sd-animate]")]
    .map((word) => /--sd-delay:\s*(\d+)/.exec(word.getAttribute("style") ?? "")?.[1])
    .filter((delay) => delay && delay !== "0");
  assert.equal(delays.length, 0);
});
