// fork: the context meter's actions against the real store (#65): one click is one `/compact` and one new chat, however
// fast the second click comes, and a summary is never sent into a turn that is running.
import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildOnce, entryChunk } from "./support.mts";

const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "fork-context-actions-entry",
      resolveId: (id) => (id.endsWith("virtual:context-actions") ? "\0context-actions" : undefined),
      load: (id) =>
        id === "\0context-actions"
          ? `export { useApp, compactThread } from ${JSON.stringify(`${src}store.ts`)};
             export { summarizeChat, startFreshFrom, useContextInFlight } from ${JSON.stringify(`${src}lib/fork/contextActions.ts`)};
             export { t3 } from ${JSON.stringify(`${src}lib/t3.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:context-actions", write: false },
});
const entry = entryChunk(bundle);
assert.ok(entry, "test bundle has an entry point");
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} } as unknown as Storage;
const { useApp, compactThread, summarizeChat, startFreshFrom, useContextInFlight, t3 } = await import(
  `data:text/javascript;base64,${Buffer.from(entry.code).toString("base64")}`
);

const bot = { slug: "roka", name: "Roka", mainThreadId: "main", projectId: "p1" };
const live = (runs: Record<string, unknown> = {}) => ({ items: {}, runs, requests: {}, subagents: {}, loaded: true });

beforeEach(() => {
  mock.restoreAll();
  useApp.setState({ bots: { roka: bot }, threads: {}, threadData: { main: live() }, toasts: [] });
  useContextInFlight.setState({ summarize: {}, fresh: {} });
});

test("a double click on Summarize sends one /compact, also after the first send returned and before T3 echoes it", async () => {
  let release: (() => void) | undefined;
  const dispatch = mock.method(t3, "dispatch", () => new Promise<void>((resolve) => (release = resolve)));
  const first = summarizeChat("main");
  const second = summarizeChat("main");
  assert.equal(useContextInFlight.getState().summarize.main, true, "the popover and the strip both see it");
  for (let tick = 0; dispatch.mock.callCount() === 0 && tick < 100; tick++) await new Promise((r) => setTimeout(r, 5));
  release?.();
  assert.deepEqual(await Promise.all([first, second]), [true, false]);
  assert.equal(useContextInFlight.getState().summarize.main, undefined);
  // the send returned, the stream hasn't brought the /compact item back yet
  await compactThread("main");
  assert.equal(dispatch.mock.callCount(), 1);
});

test("a summary is not sent while a turn runs", async () => {
  useApp.setState({ threadData: { busy: live({ r1: { id: "r1", status: "running" } }) } });
  const dispatch = mock.method(t3, "dispatch", async () => ({}));
  await assert.rejects(compactThread("busy"), /finishes/);
  assert.equal(dispatch.mock.callCount(), 0);
});

test("a double click on New chat makes one chat", async () => {
  const asked: string[] = [];
  mock.method(globalThis, "fetch", (url: string) => (asked.push(String(url)), new Promise(() => {})));
  void startFreshFrom(bot, "main");
  assert.equal(await startFreshFrom(bot, "main"), null);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(asked.filter((url) => url.includes("chat")).length, 1, asked.join(", "));
  assert.equal(useContextInFlight.getState().fresh.main, true);
});
