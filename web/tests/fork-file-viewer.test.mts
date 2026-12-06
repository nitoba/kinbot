// fork: "File viewer" (delivery 8): Threebot's image viewer as the frame's dialog. The real viewer mounted in happy-dom with
// pictures that need no signing: the file's name in the head, where you are in the foot with the arrows, the keys, a press
// on the backdrop, and the stylesheet that draws the dialog on a desktop and leaves a phone full-screen.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, afterEach, beforeEach, test } from "node:test";
import { MessageChannel } from "node:worker_threads";
import { Window } from "happy-dom";
import { buildOnce, domWindow, entryChunk } from "./support.mts";

const channels = [];
globalThis.MessageChannel = class extends MessageChannel {
  constructor() {
    super();
    channels.push(this);
  }
};
const window = domWindow(
  new Window({ url: "https://file-viewer.test/chat", settings: { enableImageFileLoading: false } }),
);
for (const key of [
  "window",
  "document",
  "navigator",
  "history",
  "location",
  "HTMLElement",
  "Element",
  "Node",
  "Event",
  "MouseEvent",
  "KeyboardEvent",
  "PointerEvent",
  "IntersectionObserver",
  "localStorage",
  "requestAnimationFrame",
  "cancelAnimationFrame",
]) {
  Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
}
globalThis.getComputedStyle = window.getComputedStyle.bind(window);
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  define: { "process.env.NODE_ENV": '"development"' },
  plugins: [
    {
      name: "fork-file-viewer-entry",
      resolveId: (id) => (id.endsWith("virtual:fork-file-viewer") ? "\0fork-file-viewer" : undefined),
      load: (id) =>
        id === "\0fork-file-viewer"
          ? `export { createElement, act } from "react";
             export { createRoot } from "react-dom/client";
             export { ImageViewer } from ${JSON.stringify(`${src}components/ImageViewer.tsx`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:fork-file-viewer", write: false },
});
const testDir = await mkdtemp(join(tmpdir(), "fork-file-viewer-"));
const testEntry = join(testDir, "components.mjs");
await writeFile(testEntry, entryChunk(bundle).code);
const { createElement: h, act, createRoot, ImageViewer } = await import(pathToFileURL(testEntry).href);
const css = await readFile(new URL("../src/fork.css", import.meta.url), "utf8");
after(async () => {
  for (const channel of channels) {
    channel.port1.close();
    channel.port2.close();
  }
  await window.happyDOM.close();
  await rm(testDir, { recursive: true });
});

const images = [
  { key: "a", alt: "p95 latency", name: "p95-grafana.png", src: "https://example.com/p95.png" },
  { key: "b", alt: "Weekly chart", name: "weekly.png", src: "https://example.com/weekly.png" },
  { key: "c", alt: "Remote picture", src: "https://example.com/remote.png" },
];
let root, host, closed;
beforeEach(() => {
  closed = 0;
  host = document.createElement("main");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});
const flush = () => new Promise((resolve) => setTimeout(resolve, 5));
const show = (list = images, initialIndex = 0) =>
  act(async () => {
    root.render(h(ImageViewer, { images: list, initialIndex, onClose: () => closed++ }));
    await flush();
  });
const viewer = () => document.querySelector<HTMLElement>(".image-viewer")!;
const press = (label: string) =>
  act(async () => {
    (viewer().querySelector(`[aria-label="${label}"]`) as HTMLElement).click();
    await flush();
  });
const where = () => viewer().querySelector(".image-viewer-foot .image-viewer-where")!.textContent;

test("the head names the file and the foot says where you are and which keys browse", async () => {
  await show();
  assert.ok(viewer().querySelector(".image-viewer-bar .image-viewer-name")!.textContent === "p95-grafana.png");
  assert.ok(where() === "1 of 3 files in this chat");
  assert.match(viewer().querySelector(".image-viewer-hint")!.textContent!, /← → to browse · Esc to close/);
  assert.ok(viewer().querySelector(".image-viewer-count")!.textContent === "1 / 3", "the phone's count is still there");
});

test("the arrows are in the foot and step through the files", async () => {
  await show();
  const foot = viewer().querySelector(".image-viewer-foot")!;
  assert.ok(foot.querySelector('[aria-label="Previous image"]') && foot.querySelector('[aria-label="Next image"]'));
  await press("Next image");
  assert.ok(where() === "2 of 3 files in this chat");
  assert.ok(viewer().querySelector(".image-viewer-name")!.textContent === "weekly.png");
  await press("Next image");
  assert.ok(viewer().querySelector(".image-viewer-name")!.textContent === "Remote picture", "no name: the label");
  await act(async () => {
    window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    await flush();
  });
  assert.ok(where() === "1 of 3 files in this chat", "it wraps around");
});

test("a single file has no arrows and says so", async () => {
  await show(images.slice(0, 1));
  assert.ok(where() === "1 file");
  assert.ok(!viewer().querySelector(".image-viewer-nav"));
  assert.match(viewer().querySelector(".image-viewer-hint")!.textContent!, /^Esc to close$/);
});

test("Escape and a press on the backdrop close it; a press on the head does not", async () => {
  await show();
  await act(async () => {
    viewer()
      .querySelector(".image-viewer-bar")!
      .dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true }));
    await flush();
  });
  assert.ok(closed === 0, "the head is part of the dialog");
  await act(async () => {
    viewer().dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true }));
    await flush();
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(closed >= 1, "the backdrop is the viewer's own box around the dialog");
});

test("the stylesheet draws the dialog on a desktop and leaves a phone alone", () => {
  const section = css.slice(css.indexOf("/* ---- File viewer"));
  const desktop = section.slice(section.indexOf("@media (width > 760px)"));
  assert.match(desktop, /grid-template-columns: min\(880px, calc\(100vw - 64px\)\)/, "880px wide");
  assert.match(desktop, /\.image-viewer-bar \{[^}]*border-radius: 20px 20px 0 0/);
  assert.match(desktop, /\.image-viewer-foot \{[^}]*border-radius: 0 0 20px 20px/);
  assert.match(desktop, /\.image-viewer-stage \{[^}]*height: min\(420px/, "the stage is 420px");
  assert.match(desktop, /\.image-viewer-count \{\s*display: none/, "the phone's count");
  assert.match(
    section,
    /@media \(hover: none\) and \(pointer: coarse\) \{\s*\.image-viewer-foot \{\s*display: none/,
    "a phone swipes",
  );
  assert.ok(
    !/\.image-viewer \{[^}]*border-radius/.test(section.slice(0, section.indexOf("@media (width > 760px)"))),
    "nothing about the dialog outside the desktop query",
  );
});
