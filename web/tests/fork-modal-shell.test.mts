// fork: the shared modal shell and its phone sheet (delivery 8). The real `Modal` from ui.tsx mounted in happy-dom:
// the classes the shell stylesheet hangs on, and the behaviour the redesign must not lose (Escape, backdrop, Close,
// Back, the focus trap). The stylesheet itself is read as text: happy-dom does not lay anything out.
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
const window = domWindow(new Window({ url: "http://modal-shell.test", width: 390, height: 844 }));
for (const key of [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "Element",
  "Node",
  "Event",
  "MouseEvent",
  "KeyboardEvent",
  "localStorage",
  "requestAnimationFrame",
  "cancelAnimationFrame",
]) {
  Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
}
globalThis.getComputedStyle = window.getComputedStyle.bind(window);
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.HTMLElement.prototype.getClientRects = function (this: HTMLElement) {
  return (this.hidden ? [] : [{ width: 32, height: 32 }]) as unknown as DOMRectList;
};

const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  define: { "process.env.NODE_ENV": '"development"' },
  plugins: [
    {
      name: "fork-modal-shell-entry",
      resolveId: (id) => (id.endsWith("virtual:fork-modal-shell") ? "\0fork-modal-shell" : undefined),
      load: (id) =>
        id === "\0fork-modal-shell"
          ? `export { createElement, act } from "react";
             export { createRoot } from "react-dom/client";
             export { Modal } from ${JSON.stringify(`${src}components/ui.tsx`)};
             export { modalShape, PAGE_MODALS } from ${JSON.stringify(`${src}lib/fork/modalShape.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:fork-modal-shell", write: false },
});
const testDir = await mkdtemp(join(tmpdir(), "fork-modal-shell-"));
const testEntry = join(testDir, "components.mjs");
await writeFile(testEntry, entryChunk(bundle).code);
const {
  createElement: h,
  act,
  createRoot,
  Modal,
  modalShape,
  PAGE_MODALS,
} = await import(pathToFileURL(testEntry).href);
const css = await readFile(new URL("../src/fork.css", import.meta.url), "utf8");
after(async () => {
  for (const channel of channels) {
    channel.port1.close();
    channel.port2.close();
  }
  await window.happyDOM.close();
  await rm(testDir, { recursive: true });
});

let host, root, closed, backed;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  closed = 0;
  backed = 0;
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
const mount = (props = {}) =>
  act(async () =>
    root.render(
      h(
        Modal,
        { title: "Rename", onClose: () => closed++, className: "w-[420px] max-w-full", ...props },
        h("button", { type: "button", id: "inside" }, "Save"),
      ),
    ),
  );
const panel = () => document.querySelector("[data-bot-modal]");
const key = (name, init = {}) =>
  act(async () => {
    window.dispatchEvent(new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init }));
  });

test("the shell classes are on both layers and the caller's classes are kept", async () => {
  await mount();
  const dialog = panel();
  assert.ok(dialog?.classList.contains("kin-modal"));
  assert.ok(dialog?.parentElement?.classList.contains("kin-modal-backdrop"));
  assert.ok(
    dialog?.parentElement?.classList.contains("bot-modal-backdrop"),
    "Threebot's own rules still find the backdrop",
  );
  assert.ok(dialog?.classList.contains("w-[420px]"), "the caller's width is kept");
});

test("the modals that are whole pages keep their full-height layout", async () => {
  for (const name of PAGE_MODALS) {
    await mount({ className: `${name} w-[460px]` });
    assert.ok(panel()?.classList.contains("kin-modal-page"), name);
    assert.ok(!panel()?.classList.contains("kin-modal-sheet"), name);
  }
  assert.ok(modalShape("model-sheet w-full") === "sheet");
  assert.ok(modalShape(undefined) === "sheet");
  assert.ok(modalShape("vault-sheet-extra") === "sheet", "a class that only starts with a page name is not one");
});

test("the title, Close and Back keep their names and still work", async () => {
  await mount({ onBack: () => backed++ });
  const dialog = panel();
  assert.ok(dialog?.getAttribute("aria-modal") === "true");
  const titleId = dialog?.getAttribute("aria-labelledby");
  assert.ok(titleId && document.getElementById(titleId)?.textContent === "Rename");
  await act(async () => (document.querySelector('[aria-label="Back"]') as HTMLElement).click());
  assert.ok(backed === 1);
  await act(async () => (document.querySelector('[aria-label="Close"]') as HTMLElement).click());
  assert.ok(closed === 1);
});

test("Escape and a press on the backdrop close it; a press inside does not", async () => {
  await mount();
  await act(async () => {
    panel()?.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true }));
  });
  assert.ok(closed === 0, "inside the panel");
  await act(async () => {
    panel()?.parentElement?.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true }));
  });
  assert.ok(closed === 1, "on the backdrop");
  await key("Escape");
  assert.ok(closed === 2, "Escape");
});

test("Tab stays inside the dialog", async () => {
  await mount();
  const buttons = Array.from(panel()?.querySelectorAll("button") ?? []);
  assert.ok(buttons.length >= 2, "Close and the content");
  buttons.at(-1)?.focus();
  await key("Tab");
  assert.ok(panel()?.contains(document.activeElement), "wrapped, not left");
  assert.ok(document.activeElement === buttons[0], "to the first control");
});

test("a title-less modal still has its label and a way to close on a phone", async () => {
  await mount({ title: undefined, label: "Search" });
  assert.ok(panel()?.getAttribute("aria-label") === "Search");
  assert.ok(panel()?.querySelector(".bot-mobile-only-header [aria-label='Close']"));
});

test("the dialog shell follows the frames: 20px corners, a hairline, no rule under the head, a hairline above the footer", () => {
  assert.match(css, /\.kin-modal \{[^}]*border: 1px solid var\(--border\);[^}]*border-radius: 20px/);
  assert.match(css, /\.kin-modal > \.bot-modal-header \{[^}]*padding: 14px 14px 12px 20px;[^}]*border: 0/);
  // The boards draw the footer as a bar with a rule above it (front 1 of the design audit): every footer shares it.
  assert.match(css, /\.kin-modal \.dialog-footer \{[^}]*border-top: 1px solid var\(--border\)/);
});

test("an ordinary modal is a bottom sheet on a phone", async () => {
  await mount();
  const dialog = panel();
  assert.ok(dialog?.classList.contains("kin-modal-sheet"));
  assert.ok(!dialog?.classList.contains("kin-modal-page"));
});

test("the stylesheet makes the phone sheet: grabber, 28px top corners, the status bar and home indicator", () => {
  const phone = css.slice(css.indexOf("/* ---- Modal on a phone"));
  assert.match(phone, /@media \(max-width: 760px\), \(pointer: coarse\) and \(max-width: 1024px\)/);
  assert.match(phone, /\.kin-modal\.kin-modal-sheet \{[^}]*border-radius: 28px 28px 0 0/);
  assert.match(phone, /\.kin-modal-sheet::before \{[^}]*width: 38px;[^}]*height: 5px/, "the grabber");
  assert.match(
    phone,
    /max-height: calc\(100dvh - max\(44px, env\(safe-area-inset-top\)\)\) !important/,
    "the status bar",
  );
  assert.match(phone, /padding-bottom: env\(safe-area-inset-bottom\)/, "the home indicator");
  assert.match(phone, /height: auto !important/, "as tall as its content, not the whole screen");
  // Threebot's phone rule hides a panel's overflow; a capped sheet must scroll what doesn't fit (landscape, short phones).
  assert.match(phone, /\.kin-modal\.kin-modal-sheet \{[^}]*overflow-y: auto/, "what doesn't fit scrolls");
  assert.match(phone, /align-items: end/, "at the bottom");
  assert.ok(!/\.kin-modal-page\s*[,{:]/.test(phone), "pages are left to Threebot's phone layout");
});
