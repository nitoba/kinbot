// fork: the hook that keeps each root's thread family loaded, rendered. React replays an effect (cleanup, then setup)
// in StrictMode and on a remount; every setup must get a live loader, not the one the cleanup stopped.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, afterEach, test } from "node:test";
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
const window = domWindow(new Window({ url: "http://family-loader.test" }));
for (const key of [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "Element",
  "Node",
  "Event",
  "localStorage",
  "requestAnimationFrame",
  "cancelAnimationFrame",
]) {
  Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  define: { "process.env.NODE_ENV": '"development"' },
  plugins: [
    {
      name: "fork-family-loader-entry",
      resolveId: (id) => (id.endsWith("virtual:fork-family-loader") ? "\0fork-family-loader" : undefined),
      load: (id) =>
        id === "\0fork-family-loader"
          ? `export { createElement, act, StrictMode } from "react";
             export { createRoot } from "react-dom/client";
             export { useFamilyLoader } from ${JSON.stringify(`${src}lib/fork/useFamilyLoader.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:fork-family-loader", write: false },
});
const entry = entryChunk(bundle);
const testDir = await mkdtemp(join(tmpdir(), "fork-family-loader-"));
const testEntry = join(testDir, "components.mjs");
await writeFile(testEntry, entry.code);
const { createElement: h, act, StrictMode, createRoot, useFamilyLoader } = await import(pathToFileURL(testEntry).href);
after(async () => {
  for (const channel of channels) {
    channel.port1.close();
    channel.port2.close();
  }
  await window.happyDOM.close();
  await rm(testDir, { recursive: true });
});

const quick = () => 1; // the wait after a failure, so the test doesn't sit for seconds
const settle = (ms = 30) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)));
let root;
afterEach(async () => {
  await act(async () => root?.unmount());
  document.body.replaceChildren();
});
function mount(element) {
  const host = document.createElement("main");
  document.body.append(host);
  root = createRoot(host);
  return act(async () => root.render(element));
}

test("after React replays the effect (StrictMode), a failed root is still retried until it arrives", async () => {
  const calls = [];
  let bUp = false;
  const load = async (id) => (calls.push(id), id !== "b" || bUp);
  const Probe = ({ ids, open }) => (useFamilyLoader(load, open, ids, quick), null);
  await mount(h(StrictMode, null, h(Probe, { ids: "a\nb", open: true })));
  await settle();
  const failedTries = calls.filter((id) => id === "b").length;
  assert.ok(failedTries >= 2, `b was tried again after failing: ${calls}`);
  bUp = true;
  await settle();
  const lastB = calls.lastIndexOf("b");
  await settle();
  assert.equal(calls.lastIndexOf("b"), lastB, "b arrived, so no more tries");
  assert.ok(calls.length > failedTries, "b's retry ran on the loader the replay created");
});

test("a stopped loader is never reused: unmounting ends the retries, a new mount starts live ones", async () => {
  const calls = [];
  const load = async (id) => (calls.push(id), false);
  const Probe = ({ ids }) => (useFamilyLoader(load, true, ids, quick), null);
  await mount(h(Probe, { ids: "a" }));
  await settle();
  assert.ok(calls.length >= 2, "retrying while mounted");
  await act(async () => root.unmount());
  await settle();
  const stopped = calls.length;
  await settle();
  assert.equal(calls.length, stopped, "no retries after the cleanup");
  await mount(h(Probe, { ids: "a" }));
  await settle();
  assert.ok(calls.length > stopped, "a fresh mount retries again");
});

test("a dropped connection forgets what was loaded and the next one loads it again", async () => {
  const calls = [];
  const load = async (id) => (calls.push(id), true);
  const Probe = ({ open }) => (useFamilyLoader(load, open, "a", quick), null);
  await mount(h(Probe, { open: true }));
  await settle();
  assert.deepEqual(calls, ["a"]);
  await act(async () => root.render(h(Probe, { open: false })));
  await act(async () => root.render(h(Probe, { open: true })));
  await settle();
  assert.deepEqual(calls, ["a", "a"]);
});
