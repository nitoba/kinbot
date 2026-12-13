// (#301) Hold to approve, driven the way a finger and a mouse do it (`useHold` through the real HoldApprove button): letting go
// early approves nothing, the click a touch makes afterwards is dropped, a full hold approves once, and a mouse or the keyboard
// approve at once. Elements are never compared with assert.equal: a failing compare prints happy-dom's whole object graph.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, afterEach, beforeEach, test } from "node:test";
import { MessageChannel } from "node:worker_threads";
import { Window } from "happy-dom";
import { buildOnce, domWindow, entryChunk } from "./support.mts";

// React's scheduler keeps a MessageChannel open; each is closed at the end, or the test file never exits.
const channels: MessageChannel[] = [];
globalThis.MessageChannel = class extends MessageChannel {
  constructor() {
    super();
    channels.push(this);
  }
};
const window = domWindow(new Window({ url: "http://hold-approve.test", width: 390, height: 844 }));
for (const key of [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "Element",
  "Node",
  "Event",
  "MouseEvent",
  "PointerEvent",
])
  Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
// A phone: the hold is offered where a thumb can land by mistake. One test turns it into a laptop with a mouse.
let coarse = true;
window.matchMedia = ((query: string) => ({
  matches: coarse && query === "(pointer: coarse)",
  media: query,
  addEventListener: () => {},
  removeEventListener: () => {},
})) as unknown as typeof window.matchMedia;

const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  define: { "process.env.NODE_ENV": '"development"' },
  plugins: [
    {
      name: "hold-approve-entry",
      resolveId: (id) => (id.endsWith("virtual:hold-approve") ? "\0hold-approve" : undefined),
      load: (id) =>
        id === "\0hold-approve"
          ? `export { createElement, act } from "react";
             export { createRoot } from "react-dom/client";
             export { HoldApprove } from ${JSON.stringify(`${src}components/kinbot/HoldApprove.tsx`)};
             export { HOLD_MS } from ${JSON.stringify(`${src}lib/kinbot/holdToApprove.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:hold-approve", write: false },
});
const testDir = await mkdtemp(join(tmpdir(), "hold-approve-"));
const testEntry = join(testDir, "components.mjs");
await writeFile(testEntry, entryChunk(bundle).code);
const { createElement: h, act, createRoot, HoldApprove, HOLD_MS } = await import(pathToFileURL(testEntry).href);
after(async () => {
  for (const channel of channels) {
    channel.port1.close();
    channel.port2.close();
  }
  await window.happyDOM.close();
  await rm(testDir, { recursive: true });
});

let root: { render: (node: unknown) => void; unmount: () => void };
let approved = 0;
const mountButton = async () => {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      h(HoldApprove, { label: "Approve and run", disabled: false, decision: "accept", approve: () => approved++ }),
    ),
  );
};
beforeEach(async () => {
  approved = 0;
  coarse = true;
  await mountButton();
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

const button = () => document.querySelector<HTMLButtonElement>("button.kin-hold")!;
const pointer = (type: string, pointerType: "touch" | "mouse", x = 0, y = 0) =>
  act(async () => {
    button().dispatchEvent(
      new window.PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        button: 0,
        clientX: x,
        clientY: y,
        pointerType,
      }),
    );
  });
const click = () =>
  act(async () => {
    button().dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
  });
const wait = (ms: number) => act(() => new Promise((done) => setTimeout(done, ms)));

test("a finger that lets go early approves nothing, and the click its touch makes is dropped", async () => {
  assert.equal(button().textContent?.includes("Hold to approve"), true, "a phone is told to hold");
  await pointer("pointerdown", "touch");
  assert.equal(button().dataset.hold, "holding");
  await wait(HOLD_MS / 4);
  await pointer("pointerup", "touch");
  await click(); // the browser's click after the touch
  assert.equal(approved, 0);
  assert.equal(button().dataset.hold, "idle");
  assert.equal(document.querySelector('[role="status"]')?.textContent, "Hold until it fills");
  await wait(HOLD_MS + 100);
  assert.equal(approved, 0, "the hold that was let go never fires later");
});

test("a finger that slides off the button lets go of it", async () => {
  await pointer("pointerdown", "touch");
  await pointer("pointermove", "touch", 400, 400);
  assert.equal(button().dataset.hold, "idle");
  await wait(HOLD_MS + 100);
  await pointer("pointerup", "touch", 400, 400);
  await click();
  assert.equal(approved, 0);
});

test("a full hold approves once; the click after it is the touch's own", async () => {
  await pointer("pointerdown", "touch");
  await wait(HOLD_MS + 100);
  assert.equal(approved, 1);
  assert.equal(button().dataset.hold, "done");
  await pointer("pointerup", "touch");
  await click();
  assert.equal(approved, 1, "not twice");
});

test("a mouse and the keyboard approve at once", async () => {
  await pointer("pointerdown", "mouse");
  assert.equal(button().dataset.hold, "idle", "a mouse doesn't start a hold");
  await pointer("pointerup", "mouse");
  await click();
  assert.equal(approved, 1);
  await click(); // Enter or Space on the focused button is a click with no touch before it
  assert.equal(approved, 2);
});

test("with a mouse the button is every approval's, and a touch on its screen still has to hold", async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  coarse = false;
  await mountButton();
  assert.equal(button().textContent, "Approve and run", "its words once, with no hand and no hold");
  assert.ok(!button().querySelector("svg"), "no hand");
  await pointer("pointerdown", "touch");
  assert.equal(button().dataset.hold, "holding", "a finger on a touch screen laptop holds too");
  assert.equal(button().textContent?.includes("Approve and run"), false);
  await wait(HOLD_MS / 4);
  await pointer("pointerup", "touch");
  await click();
  assert.equal(approved, 0);
  await wait(HOLD_MS + 100);
  assert.equal(approved, 0);
});
