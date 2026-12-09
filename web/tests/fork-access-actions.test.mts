// fork: what the app does around a bot's access level: the confirmation the gateway asks for, and a chat that is
// created or reopened by the gateway (which puts it at the bot's level first). T3 and the gateway are the boundaries;
// the store and the actions are real.
import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildOnce, entryChunk } from "./support.mts";

const file = (path: string) => JSON.stringify(fileURLToPath(new URL(path, import.meta.url)));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "fork-access-actions-entry",
      resolveId: (id) => (id.endsWith("virtual:fork-access-actions") ? "\0fork-access-actions" : undefined),
      load: (id) =>
        id === "\0fork-access-actions"
          ? `export { useApp } from ${file("../src/store.ts")};
             export { loadThreadFamily } from ${file("../src/store/threadsSlice.ts")};
             export { t3 } from ${file("../src/lib/t3.ts")};
             export { sendMessage, flushPendingOutbox } from ${file("../src/store/threadsSlice.ts")};
             export { createChat, setThreadArchived } from ${file("../src/lib/fork/chatActions.ts")};
             export { setAccessLevel, needsConfirmation } from ${file("../src/lib/fork/accessActions.ts")};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:fork-access-actions", write: false },
});
const entry = entryChunk(bundle);
assert.ok(entry, "test bundle has an entry point");
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} } as unknown as Storage;
const {
  useApp,
  loadThreadFamily,
  t3,
  createChat,
  setThreadArchived,
  setAccessLevel,
  needsConfirmation,
  sendMessage,
  flushPendingOutbox,
} = await import(`data:text/javascript;base64,${Buffer.from(entry.code).toString("base64")}`);

const atlas = { slug: "atlas", name: "Atlas", projectId: "p-atlas", mainThreadId: "main", accessLevel: "ask-first" };
let events: string[];
let gateway: { status: number; body: unknown };
let gatewayBodies: unknown[];
/** What the gateway answers to a chat creation, in turn (the last one repeats); `fetch` failing is `"lost"`. */
let creations: Array<{ status: number; body: unknown } | "lost">;
let creationBodies: Array<{ threadId?: string }>;
let messages: Array<{ threadId: string; messageId: string; mode: string | undefined }>;
let dispatchFails: boolean;
/** Threads whose repair the gateway refuses (502), whatever the rest answers. */
let refusedEnsures: Set<string>;
let hungEnsures: Set<string>;

beforeEach(() => {
  mock.restoreAll();
  events = [];
  gateway = { status: 200, body: { ok: true } };
  gatewayBodies = [];
  creations = [];
  creationBodies = [];
  messages = [];
  dispatchFails = false;
  refusedEnsures = new Set();
  hungEnsures = new Set();
  useApp.setState({
    bots: { atlas },
    threads: {
      main: { id: "main", projectId: "p-atlas", runtimeMode: "approval-required" },
      chat: { id: "chat", projectId: "p-atlas", tags: ["kinbot:chat"], runtimeMode: "approval-required" },
      // The user's own T3 conversation in the bot's project: not the bot's.
      mine: { id: "mine", projectId: "p-atlas", tags: [], runtimeMode: "full-access" },
    },
    connection: "open",
    offline: false,
    archivedThreads: {
      old: { id: "old", projectId: "p-atlas", archivedAt: "2026-01-01T00:00:00Z", tags: ["kinbot:chat"] },
      // A thread of the same project that is not one of Kinbot's chats (an adopted bot's own T3 conversation).
      plain: { id: "plain", projectId: "p-atlas", archivedAt: "2026-01-01T00:00:00Z", tags: [] },
      // The bot's main conversation, archived.
      "old-main": { id: "old-main", projectId: "p-atlas", archivedAt: "2026-01-01T00:00:00Z" },
    },
    selectedThreadId: null,
    settings: { autoReview: true },
  });
  mock.method(t3, "dispatch", async (command: { type: string; threadId: string; messageId?: string }) => {
    events.push(`t3:${command.type}`);
    if (command.type === "message.dispatch") {
      messages.push({
        threadId: command.threadId,
        messageId: command.messageId!,
        mode: useApp.getState().threads[command.threadId]?.runtimeMode,
      });
      if (dispatchFails) throw new Error("T3 down");
    }
    return { sequence: 1 };
  });
  mock.method(t3, "call", async (tag: string, payload: { threadId: string }) => {
    if (tag === "orchestration.getThreadProjection") {
      const reopened =
        events.some((event) => event.startsWith("gateway:POST /chats/") && event.endsWith("/reopen")) ||
        events.includes("t3:thread.unarchive");
      return {
        thread: { id: payload.threadId, projectId: "p-atlas", archivedAt: reopened ? null : "2026-01-01T00:00:00Z" },
      };
    }
    return { threads: [] };
  });
  mock.method(globalThis, "fetch", async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const byId = /^\/api\/access\/threads\/([^/]+)\/ensure$/.exec(url);
    if (byId) {
      // The gateway finds the thread's bot itself: "far" is one of atlas's chats this device hasn't loaded.
      events.push(`gateway:${method} /threads/${byId[1]}/ensure`);
      if (refusedEnsures.has(byId[1])) return Response.json({ error: "T3 refused" }, { status: 502 });
      return Response.json({ ok: true, runtimeMode: byId[1] === "far" ? "approval-required" : null });
    }
    const match = /^\/api\/bots\/atlas(\/access|\/chats(?:\/[^/]+\/(?:reopen|ensure))?)$/.exec(url);
    if (!match) return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
    events.push(`gateway:${method} ${match[1]}`);
    if (init.body) gatewayBodies.push(JSON.parse(String(init.body)));
    if (match[1] === "/chats" && creations.length) {
      creationBodies.push(JSON.parse(String(init.body)));
      const answer = creations.length > 1 ? creations.shift()! : creations[0];
      if (answer === "lost") throw new TypeError("network error");
      return Response.json(answer.body, { status: answer.status });
    }
    if (match[1].endsWith("/ensure") && hungEnsures.has(match[1].split("/")[2])) {
      // The bot's queue is busy (a room send that hasn't answered): the gateway never replies, the page gives up.
      return new Promise<Response>((_, reject) =>
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true }),
      );
    }
    if (match[1].endsWith("/ensure") && refusedEnsures.has(match[1].split("/")[2])) {
      return Response.json({ error: "T3 refused" }, { status: 502 });
    }
    if (match[1].endsWith("/ensure") && gateway.status === 200) {
      // The gateway repaired the thread: T3's shell stream now shows the bot's mode.
      const threadId = match[1].split("/")[2];
      useApp.setState((state) => ({
        threads: { ...state.threads, [threadId]: { ...state.threads[threadId], runtimeMode: "approval-required" } },
      }));
      return Response.json({ ok: true, runtimeMode: "approval-required" });
    }
    if (gateway.status === 200 && match[1] === "/chats") {
      // The shell stream brings the new thread, as T3 does once the gateway created it.
      useApp.setState((state) => ({
        threads: { ...state.threads, "new-chat": { id: "new-chat", projectId: "p-atlas", tags: ["kinbot:chat"] } },
      }));
      return Response.json({ threadId: "new-chat" }, { status: 201 });
    }
    return Response.json(gateway.body, { status: gateway.status });
  });
});

test("the Full access confirmation is sent only once the user confirmed, and only the access route's own 409 asks for it", async () => {
  await setAccessLevel(atlas, "auto-review");
  await setAccessLevel(atlas, "full-access", true);
  assert.deepEqual(gatewayBodies, [{ level: "auto-review" }, { level: "full-access", confirmFullAccess: true }]);
  gateway = { status: 409, body: { error: "Full access needs your confirmation.", code: "confirm-full-access" } };
  await assert.rejects(setAccessLevel(atlas, "full-access"), (error: unknown) => needsConfirmation(error));
  gateway = { status: 409, body: { error: "This address now points to a different T3 Code environment" } };
  await assert.rejects(setAccessLevel(atlas, "full-access"), (error: unknown) => !needsConfirmation(error));
  assert.equal(needsConfirmation(new Error("nope")), false);
  assert.equal(needsConfirmation({ status: 502 }), false);
  assert.equal(needsConfirmation({ status: 409 }), false, "a 409 with no code is some other conflict");
  assert.equal(needsConfirmation({ status: 409, code: "other" }), false);
  assert.equal(needsConfirmation({ status: 409, code: "confirm-full-access" }), true);
});

test("a new chat is made by the gateway alone, then opened; this page writes no mode and no thread of its own", async () => {
  const threadId = await createChat(atlas);
  assert.equal(threadId, "new-chat");
  assert.deepEqual(
    events,
    ["gateway:POST /chats", "t3:thread.visit"],
    "the gateway call, then only the visit that opening a chat always sends: no create, no tag, no mode from here",
  );
  assert.equal(gatewayBodies.length, 1);
  assert.deepEqual(
    Object.keys(gatewayBodies[0] as object).toSorted(),
    ["modelSelection", "threadId"],
    "the id the page chose rides along",
  );
  assert.equal(useApp.getState().selectedThreadId, "new-chat");
});

test("a new chat asks for the bot's default model and effort, not the model its main chat is using now (#71)", async () => {
  const idle = { instanceId: "p", model: "idle" };
  const deep = { instanceId: "p", model: "deep", options: [{ id: "effort", value: "high" }] };
  const big = { instanceId: "p", model: "big" };
  useApp.setState((state) => ({
    projects: { ...state.projects, "p-atlas": { id: "p-atlas", defaultModelSelection: deep } },
    threads: { ...state.threads, main: { id: "main", projectId: "p-atlas", modelSelection: big } },
  }));
  await createChat(atlas);
  assert.deepEqual(
    (gatewayBodies.at(-1) as { modelSelection: unknown }).modelSelection,
    deep,
    "the bot's default, with its effort",
  );
  useApp.setState((state) => ({ projects: { ...state.projects, "p-atlas": { id: "p-atlas" } } }));
  await createChat({ ...atlas, model: idle });
  assert.deepEqual(
    (gatewayBodies.at(-1) as { modelSelection: unknown }).modelSelection,
    idle,
    "without a project default, what the bot was made with",
  );
});

test("a chat the gateway couldn't create is not opened, and the failure is the one the gateway gave", async () => {
  gateway = { status: 502, body: { error: "T3 did not answer thread.create in 15000 ms" } };
  await assert.rejects(createChat(atlas), /T3 did not answer thread.create/);
  assert.equal(useApp.getState().selectedThreadId, null);
  assert.deepEqual(events, ["gateway:POST /chats"]);
});

test("a reopened chat is reopened by the gateway (mode first, then unarchive), and the page only reads it back", async () => {
  await setThreadArchived("old", false);
  assert.deepEqual(events, ["gateway:POST /chats/old/reopen"], "no mode write and no unarchive from this page");
  assert.equal(useApp.getState().archivedThreads.old, undefined, "read back as reopened");
});

test("a reopened chat whose mode can't be set stays archived and the failure surfaces", async () => {
  gateway = { status: 502, body: { error: "T3 refused" } };
  await assert.rejects(setThreadArchived("old", false), /T3 refused/);
  assert.deepEqual(events, ["gateway:POST /chats/old/reopen"], "nothing else was done to it");
  assert.ok(useApp.getState().archivedThreads.old, "still archived here");
});

test("the bot's main conversation is reopened by the gateway too, never unarchived from the sidebar directly", async () => {
  useApp.setState({ bots: { atlas: { ...atlas, mainThreadId: "old-main" } } });
  await setThreadArchived("old-main", false);
  assert.deepEqual(events, ["gateway:POST /chats/old-main/reopen"], "mode first, then unarchive, both by the gateway");
  assert.equal(useApp.getState().archivedThreads["old-main"], undefined);
});

test("a thread that isn't one of Kinbot's chats is unarchived as before, with no mode change", async () => {
  await setThreadArchived("plain", false);
  assert.deepEqual(events, ["t3:thread.unarchive"]);
});

test("archiving a chat only archives it", async () => {
  useApp.setState({ threads: { live: { id: "live", projectId: "p-atlas" } } });
  await setThreadArchived("live", true);
  assert.deepEqual(events, ["t3:thread.archive"]);
});

test("a family fetch says whether it worked, and never throws", async () => {
  assert.equal(await loadThreadFamily("main"), true);
  mock.method(t3, "call", async () => {
    throw new Error("T3 down");
  });
  assert.equal(await loadThreadFamily("other"), false);
});

test("a chat creation whose answer was lost is retried under the same id, until the gateway answers for good", async () => {
  creations = ["lost", { status: 201, body: { threadId: "new-chat" } }];
  await assert.rejects(createChat(atlas), /network error/);
  useApp.setState((state) => ({
    threads: { ...state.threads, "new-chat": { id: "new-chat", projectId: "p-atlas", tags: ["kinbot:chat"] } },
  }));
  assert.equal(await createChat(atlas), "new-chat");
  assert.equal(creationBodies.length, 2);
  assert.ok(creationBodies[0].threadId, "the page picked the id before it asked");
  assert.equal(creationBodies[1].threadId, creationBodies[0].threadId, "the retry named the same chat");
  creations = [{ status: 201, body: { threadId: "new-chat" } }];
  await createChat(atlas);
  assert.notEqual(creationBodies[2].threadId, creationBodies[0].threadId, "a finished creation is not reused");
});

test("a chat creation the gateway named in its error is retried under that id, and a refusal starts over", async () => {
  creations = [{ status: 502, body: { error: "T3 refused", threadId: "server-picked-id" } }];
  await assert.rejects(createChat(atlas), /T3 refused/);
  creations = [{ status: 400, body: { error: "threadId must be 8 to 64 letters, digits or dashes." } }];
  await assert.rejects(createChat(atlas), /must be 8 to 64/);
  assert.equal(creationBodies[1].threadId, "server-picked-id", "the id from the error was sent back");
  await assert.rejects(createChat(atlas), /must be 8 to 64/);
  assert.notEqual(creationBodies[2].threadId, "server-picked-id", "a 4xx made nothing: the next try is a new chat");
});

test("a message to a thread whose mode drifted waits for the gateway to repair it, then goes out under its own id", async () => {
  useApp.setState((state) => ({
    threads: { ...state.threads, main: { ...state.threads.main, runtimeMode: "full-access" } },
  }));
  await sendMessage("atlas", "hello", [], "main", "message-1");
  assert.deepEqual(events, ["gateway:POST /chats/main/ensure", "t3:message.dispatch"], "repair first, then the send");
  assert.deepEqual(messages, [{ threadId: "main", messageId: "message-1", mode: "approval-required" }]);
});

test("a message to a chat at the bot's mode is sent without asking the gateway", async () => {
  await sendMessage("atlas", "hello", [], "main", "message-1");
  await sendMessage("atlas", "hello", [], "chat", "message-2");
  assert.deepEqual(events, ["t3:message.dispatch", "t3:message.dispatch"]);
});

test("a drifted chat is repaired first too, and a thread that isn't the bot's is never touched", async () => {
  useApp.setState((state) => ({
    threads: { ...state.threads, chat: { ...state.threads.chat, runtimeMode: "auto" } },
  }));
  await sendMessage("atlas", "hello", [], "chat", "message-1");
  await sendMessage("atlas", "hello", [], "mine", "message-2"); // full-access, the user's own thread in atlas's project
  assert.deepEqual(events, ["gateway:POST /chats/chat/ensure", "t3:message.dispatch", "t3:message.dispatch"]);
});

test("when the gateway can't repair the thread nothing is sent, and the retry sends the same message id", async () => {
  useApp.setState((state) => ({
    threads: { ...state.threads, main: { ...state.threads.main, runtimeMode: "full-access" } },
  }));
  gateway = { status: 502, body: { error: "T3 refused" } };
  await assert.rejects(
    sendMessage("atlas", "hello", [], "main", "message-1"),
    /isn't applied to this chat yet.*T3 refused/,
  );
  assert.deepEqual(events, ["gateway:POST /chats/main/ensure"], "no message.dispatch");
  assert.deepEqual(messages, []);
  gateway = { status: 200, body: { ok: true } };
  await sendMessage("atlas", "hello", [], "main", "message-1");
  assert.deepEqual(messages, [{ threadId: "main", messageId: "message-1", mode: "approval-required" }]);
});

test("a message queued while offline is repaired first when the outbox flushes, and stays queued when it can't be", async () => {
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
  Object.defineProperty(globalThis, "window", { configurable: true, value: globalThis }); // toast schedules its own dismissal
  useApp.setState((state) => ({
    offline: true,
    threads: { ...state.threads, main: { ...state.threads.main, runtimeMode: "full-access" } },
  }));
  await sendMessage("atlas", "later", [], "main", "queued-1");
  assert.deepEqual(events, [], "offline: nothing went anywhere");
  useApp.setState({ offline: false });
  gateway = { status: 502, body: { error: "T3 refused" } };
  assert.equal(await flushPendingOutbox(), 0);
  assert.deepEqual(messages, [], "not sent at the wrong mode");
  assert.match(String(useApp.getState().toast ?? ""), /isn't applied to this chat yet/);
  assert.ok(store.get("threebot.outbox.v1")?.includes("queued-1"), "still queued, with its id");
  gateway = { status: 200, body: { ok: true } };
  assert.equal(await flushPendingOutbox(), 1);
  assert.deepEqual(messages, [{ threadId: "main", messageId: "queued-1", mode: "approval-required" }]);
  assert.equal(store.get("threebot.outbox.v1"), undefined);
});

function useOutboxStorage() {
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    },
  });
  Object.defineProperty(globalThis, "window", { configurable: true, value: globalThis }); // toast schedules its own dismissal
  return store;
}
const settle = async () => {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
};
const queued = (store: Map<string, string>) =>
  (JSON.parse(store.get("threebot.outbox.v1") ?? "[]") as Array<{ id: string }>).map((item) => item.id);

test("a replayed message always asks the gateway first, even when the cached level and thread agree; a live send keeps comparing", async () => {
  const store = useOutboxStorage();
  // After a reconnect: the cache says Full access on both the roster and the thread, the gateway saved Ask first.
  useApp.setState((state) => ({
    bots: { atlas: { ...atlas, accessLevel: "full-access" } },
    threads: { ...state.threads, main: { ...state.threads.main, runtimeMode: "full-access" } },
  }));
  await sendMessage("atlas", "live", [], "main", "live-1");
  assert.deepEqual(
    events,
    ["t3:message.dispatch"],
    "a live send compares fresh state: nothing differs, nothing to repair",
  );
  events.length = 0;
  useApp.setState({ offline: true });
  await sendMessage("atlas", "later", [], "main", "queued-1");
  useApp.setState({ offline: false });
  assert.equal(await flushPendingOutbox(), 1);
  assert.deepEqual(events, ["gateway:POST /chats/main/ensure", "t3:message.dispatch"], "ensure before the dispatch");
  assert.deepEqual(queued(store), []);
  // A thread that isn't the bot's is still never touched on replay.
  events.length = 0;
  useApp.setState({ offline: true });
  await sendMessage("atlas", "mine", [], "mine", "queued-2");
  useApp.setState({ offline: false });
  assert.equal(await flushPendingOutbox(), 1);
  assert.deepEqual(events, ["t3:message.dispatch"]);
});

test("a replayed message to a chat this device hasn't loaded still asks the gateway, which knows whose it is", async () => {
  const store = useOutboxStorage();
  useApp.setState({ offline: true });
  await sendMessage("atlas", "later", [], "far", "far-1");
  await sendMessage("atlas", "later", [], "elsewhere", "elsewhere-1");
  useApp.setState({ offline: false });
  refusedEnsures = new Set(["far"]);
  assert.equal(await flushPendingOutbox(), 1, "the thread no bot owns went out");
  assert.deepEqual(
    messages.map((message) => message.messageId),
    ["elsewhere-1"],
    "the bot's chat wasn't sent before the gateway put it at the bot's level",
  );
  assert.deepEqual(queued(store), ["far-1"], "held, with its id");
  refusedEnsures = new Set();
  assert.equal(await flushPendingOutbox(), 1);
  assert.deepEqual(
    events.filter((event) => event.startsWith("gateway:")),
    ["gateway:POST /threads/far/ensure", "gateway:POST /threads/elsewhere/ensure", "gateway:POST /threads/far/ensure"],
  );
  assert.deepEqual(
    messages.map((message) => message.messageId),
    ["elsewhere-1", "far-1"],
  );
  assert.deepEqual(queued(store), []);
});

test("a held outbox entry doesn't block other threads, keeps its place and id, and is sent once after the repair works", async () => {
  const store = useOutboxStorage();
  useApp.setState({ offline: true });
  await sendMessage("atlas", "a1", [], "main", "a-1");
  await sendMessage("atlas", "b1", [], "chat", "b-1");
  await sendMessage("atlas", "a2", [], "main", "a-2");
  useApp.setState({ offline: false });
  refusedEnsures = new Set(["main"]);
  assert.equal(await flushPendingOutbox(), 1, "thread B drained");
  assert.deepEqual(
    messages.map((message) => message.messageId),
    ["b-1"],
    "nothing reached thread A at the wrong mode",
  );
  assert.deepEqual(queued(store), ["a-1", "a-2"], "A's entries stayed, in order, with their ids");
  assert.match(String(useApp.getState().toast ?? ""), /isn't applied to this chat yet/);
  refusedEnsures = new Set();
  assert.equal(await flushPendingOutbox(), 2);
  assert.deepEqual(
    messages.map((message) => message.messageId),
    ["b-1", "a-1", "a-2"],
    "A sent once each, in order, under its own ids",
  );
  assert.deepEqual(queued(store), []);
});

test("an ensure the gateway never answers holds only its own thread: the outbox pass ends and other threads drain", async () => {
  const store = useOutboxStorage();
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  mock.method(AbortSignal, "timeout", () => timeout(20));
  useApp.setState({ offline: true });
  await sendMessage("atlas", "a1", [], "main", "a-1");
  await sendMessage("atlas", "b1", [], "chat", "b-1");
  useApp.setState({ offline: false });
  hungEnsures = new Set(["main"]);
  assert.equal(await flushPendingOutbox(), 1, "the pass finished and thread B drained");
  assert.deepEqual(
    messages.map((message) => message.messageId),
    ["b-1"],
  );
  assert.deepEqual(queued(store), ["a-1"], "A's message is held with its id, not sent");
  hungEnsures = new Set();
  assert.equal(await flushPendingOutbox(), 1, "once the gateway answers, A goes out");
  assert.deepEqual(queued(store), []);
});

test("a held entry is retried by itself with a backoff, until the gateway applies the level", async () => {
  const store = useOutboxStorage();
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    useApp.setState({ offline: true });
    await sendMessage("atlas", "a1", [], "main", "a-1");
    useApp.setState({ offline: false });
    refusedEnsures = new Set(["main"]);
    assert.equal(await flushPendingOutbox(), 0);
    const attempts = () => events.filter((event) => event === "gateway:POST /chats/main/ensure").length;
    assert.equal(attempts(), 1);
    mock.timers.tick(4_999);
    await settle();
    assert.equal(attempts(), 1, "not before the first delay");
    mock.timers.tick(1);
    await settle();
    assert.equal(attempts(), 2, "after 5 s");
    mock.timers.tick(9_999);
    await settle();
    assert.equal(attempts(), 2, "the next wait is longer");
    mock.timers.tick(1);
    await settle();
    assert.equal(attempts(), 3, "after 10 s more");
    refusedEnsures = new Set();
    mock.timers.tick(20_000);
    await settle();
    assert.deepEqual(
      messages.map((message) => message.messageId),
      ["a-1"],
      "sent once, under its own id",
    );
    assert.deepEqual(queued(store), []);
    mock.timers.tick(120_000);
    await settle();
    assert.equal(messages.length, 1, "and no retry is left");
  } finally {
    mock.timers.reset();
  }
});
