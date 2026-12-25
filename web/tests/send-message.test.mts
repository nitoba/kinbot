import assert from "node:assert/strict";
import { buildOnce, entryChunk } from "./support.mts";
import { beforeEach, mock, test } from "node:test";
import { fileURLToPath } from "node:url";

// Bundle the real store with the app's compiler, including its TypeScript-only syntax.
const storeUrl = fileURLToPath(new URL("../src/store.ts", import.meta.url));
const threadsUrl = fileURLToPath(new URL("../src/store/threadsSlice.ts", import.meta.url));
const t3Url = fileURLToPath(new URL("../src/lib/t3.ts", import.meta.url));
const authUrl = fileURLToPath(new URL("../src/store/authSlice.ts", import.meta.url));
const reserveUrl = fileURLToPath(new URL("../src/lib/kinbot/reserve.ts", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "send-message-test-entry",
      resolveId: (id) => (id.endsWith("virtual:send-message-test") ? "\0send-message-test" : undefined),
      load: (id) =>
        id === "\0send-message-test"
          ? `export { sendMessage, useApp } from ${JSON.stringify(storeUrl)}; export { flushPendingOutbox } from ${JSON.stringify(threadsUrl)}; export { t3 } from ${JSON.stringify(t3Url)}; export { useReserve } from ${JSON.stringify(reserveUrl)}; export { watchWaits } from ${JSON.stringify(authUrl)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:send-message-test", write: false },
});
const entry = entryChunk(bundle);
assert.ok(entry, "test bundle has an entry point");
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} } as unknown as Storage;
const { sendMessage, flushPendingOutbox, useApp, useReserve, watchWaits, t3 } = await import(
  `data:text/javascript;base64,${Buffer.from(entry.code).toString("base64")}`
);

beforeEach(() => {
  mock.restoreAll();
  useApp.setState({ bots: { roka: { slug: "roka", mainThreadId: "main" } }, threads: {} });
});

function captureDispatch() {
  return mock.method(t3, "dispatch", async () => ({ sequence: 1 }));
}

function assertSteeringCommand(dispatch, threadId, text, attachments = []) {
  assert.equal(dispatch.mock.callCount(), 1);
  const { messageId, commandId, ...command } = dispatch.mock.calls[0].arguments[0];
  assert.match(messageId, /^[\da-f-]{36}$/i);
  assert.equal(commandId, messageId, "the same message keeps one idempotent T3 command identity");
  assert.deepEqual(command, {
    type: "message.dispatch",
    threadId,
    text,
    attachments,
    createdBy: "user",
    creationSource: "web",
    // T3 resolves this intent against the live run, overriding saved T3 defaults.
    deliveryIntent: "steer",
    dispatchMode: { type: "start_immediately" },
  });
}

for (const status of ["preparing", "starting", "running", "waiting", "completed", "idle"]) {
  test(`main thread sends with explicit steering intent when ${status}`, async () => {
    const active = !["completed", "idle"].includes(status);
    useApp.setState({ threads: { main: { status, activeRunId: active ? "run-main" : null } } });
    const dispatch = captureDispatch();
    await sendMessage("roka", "Change direction");
    assertSteeringCommand(dispatch, "main", "Change direction");
  });
}

test("steering intent also covers a run that starts before the browser shell updates", async () => {
  const dispatch = captureDispatch();
  await sendMessage("roka", "Continue");
  assertSteeringCommand(dispatch, "main", "Continue");
});

for (const activeRunId of ["run-child", null]) {
  test(`explicit subagent target sends to the child (${activeRunId ? "active" : "idle"})`, async () => {
    const childId = "thread:delegated-task:child";
    useApp.setState({
      threads: {
        main: { activeRunId: "run-main", modelSelection: { options: [{ id: "effort", value: "ultrathink" }] } },
        [childId]: { activeRunId, modelSelection: { options: [] } },
      },
    });
    const dispatch = captureDispatch();
    await sendMessage("roka", "Focus on this", [], childId);
    assertSteeringCommand(dispatch, childId, "Focus on this");
  });
}

test("attachment-only steering preserves wire attachments and the target's Ultrathink setting", async () => {
  useApp.setState({
    threads: {
      main: { activeRunId: "run-main", modelSelection: { options: [{ id: "effort", value: "ultrathink" }] } },
    },
  });
  const attachment = { type: "image", id: "upload-1", name: "screen.png", mimeType: "image/png", sizeBytes: 123 };
  const dispatch = captureDispatch();
  await sendMessage("roka", "", [{ ...attachment, previewUrl: "blob:local-preview" }]);
  assertSteeringCommand(dispatch, "main", "", [attachment]);
});

test("text steering retains Ultrathink", async () => {
  useApp.setState({ threads: { main: { modelSelection: { options: [{ id: "effort", value: "ultrathink" }] } } } });
  const dispatch = captureDispatch();
  await sendMessage("roka", "Think through this");
  assertSteeringCommand(dispatch, "main", "Ultrathink: Think through this");
});

test("a reconnect delivers queued messages once, including messages queued during a send", async () => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { setTimeout: () => 0, clearTimeout: () => {} },
  });
  const saved = new Map<string, string>();
  mock.method(localStorage, "getItem", (key: string) => saved.get(key) ?? null);
  mock.method(localStorage, "setItem", (key: string, value: string) => {
    saved.set(key, value);
  });
  mock.method(localStorage, "removeItem", (key: string) => {
    saved.delete(key);
  });
  // a replayed message to a bot's thread asks the gateway to put it at the bot's level first.
  const ensured: string[] = [];
  mock.method(
    globalThis,
    "fetch",
    async (url: string) => (ensured.push(url), Response.json({ ok: true, runtimeMode: "auto" })),
  );
  const dispatch = mock.method(t3, "dispatch", async ({ text }: { commandId: string; text: string }) => {
    if (text === "first") {
      useApp.setState({ offline: true });
      await sendMessage("roka", "second", [], "main", "message-2");
      useApp.setState({ offline: false });
    }
    return { sequence: 1 };
  });
  useApp.setState({ offline: true, connection: "closed" });
  await sendMessage("roka", "first", [], "main", "message-1");
  assert.equal(await flushPendingOutbox(), 0);
  assert.equal(dispatch.mock.callCount(), 0);
  useApp.setState({ offline: false, connection: "open" });
  await Promise.all([flushPendingOutbox(), flushPendingOutbox()]);
  assert.deepEqual(
    dispatch.mock.calls.map(({ arguments: [command] }) => [command.commandId, command.text]),
    [
      ["message-1", "first"],
      ["message-2", "second"],
    ],
  );
  assert.equal(await flushPendingOutbox(), 0);
  assert.deepEqual(
    ensured,
    ["/api/bots/roka/chats/main/ensure", "/api/bots/roka/chats/main/ensure"],
    "each replayed message was put at the bot's level first",
  );
  if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
  else Reflect.deleteProperty(globalThis, "window");
});

const answer = (status: number, code?: string) =>
  mock.method(globalThis, "fetch", async () => Response.json({ error: "no", code }, { status }));
test("(#423) a message the gateway holds isn't sent; one it can't be asked about is, unless it would spend money", async () => {
  const google = { instanceId: "google", model: "pro" };
  const view = (limit?: object, on = true) => ({
    settings: { on, at: 90, plans: { claude: { model: google, ...(limit ? { limit } : {}) } }, bots: {} },
    threads: { main: { bot: "roka", events: [], on: { from: { instanceId: "claude", model: "opus" }, to: google } } },
    runs: [],
  });
  const dispatch = captureDispatch();
  useReserve.setState({ view: view() });
  answer(409, "reserve-hold");
  await assert.rejects(sendMessage("roka", "Continue"), { name: "AccessNotApplied" });
  answer(500);
  await sendMessage("roka", "Continue");
  assert.equal(dispatch.mock.callCount(), 1);
  useReserve.setState({ view: view({ amount: 50, currency: "BRL" }) });
  await assert.rejects(sendMessage("roka", "Continue"));
  assert.equal(dispatch.mock.callCount(), 1);
  // Turned off, with the note of what was done still owed: the gateway is asked first all the same.
  const asked = answer(200);
  useReserve.setState({
    view: { ...view(undefined, false), threads: { main: { bot: "roka", events: [], owes: true } } },
  });
  await sendMessage("roka", "Continue");
  assert.equal(asked.mock.callCount(), 1);
  const sent = dispatch.mock.callCount();
  answer(500);
  await assert.rejects(sendMessage("roka", "Continue"), { name: "AccessNotApplied" }, "not without that note");
  assert.equal(dispatch.mock.callCount(), sent);
  useReserve.setState({ view: null });
});

test("(#423) a thread whose message waits is put right whoever speaks first, T3 or the gateway", () => {
  const stop = watchWaits();
  const failed = { id: "main", status: "failed", latestRunId: "r1", lastErrorClass: "usage_limit", lastError: "limit" };
  const status = () => useApp.getState().threads.main.status;
  useApp.setState({ threads: { main: failed } });
  assert.equal(status(), "failed");
  const waiting = { until: null, runId: "r1" };
  useReserve.setState({ view: { threads: { main: { bot: "roka", events: [], waiting } } } });
  assert.equal(status(), "plan-wait");
  useApp.setState({ threads: { main: { ...useApp.getState().threads.main, ...failed } } });
  assert.equal(status(), "plan-wait", "T3 says failed again");
  useReserve.setState({ view: null });
  assert.equal(status(), "failed");
  assert.equal(useApp.getState().threads.main.lastErrorClass, "usage_limit");
  stop();
});
