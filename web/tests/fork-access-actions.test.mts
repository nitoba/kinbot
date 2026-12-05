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
const { useApp, loadThreadFamily, t3, createChat, setThreadArchived, setAccessLevel, needsConfirmation } = await import(
  `data:text/javascript;base64,${Buffer.from(entry.code).toString("base64")}`
);

const atlas = { slug: "atlas", name: "Atlas", projectId: "p-atlas", mainThreadId: "main", accessLevel: "ask-first" };
let events: string[];
let gateway: { status: number; body: unknown };
let gatewayBodies: unknown[];

beforeEach(() => {
  mock.restoreAll();
  events = [];
  gateway = { status: 200, body: { ok: true } };
  gatewayBodies = [];
  useApp.setState({
    bots: { atlas },
    threads: {},
    archivedThreads: {
      old: { id: "old", projectId: "p-atlas", archivedAt: "2026-01-01T00:00:00Z", tags: ["kinbot:chat"] },
      // A thread of the same project that is not one of Kinbot's chats (an adopted bot's own T3 conversation).
      plain: { id: "plain", projectId: "p-atlas", archivedAt: "2026-01-01T00:00:00Z", tags: [] },
    },
    selectedThreadId: null,
    settings: { autoReview: true },
  });
  mock.method(t3, "dispatch", async (command: { type: string; threadId: string }) => {
    events.push(`t3:${command.type}`);
    return { sequence: 1 };
  });
  mock.method(t3, "call", async (tag: string, payload: { threadId: string }) => {
    if (tag === "orchestration.getThreadProjection") {
      const reopened = events.includes("gateway:POST /chats/old/reopen") || events.includes("t3:thread.unarchive");
      return {
        thread: { id: payload.threadId, projectId: "p-atlas", archivedAt: reopened ? null : "2026-01-01T00:00:00Z" },
      };
    }
    return { threads: [] };
  });
  mock.method(globalThis, "fetch", async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const match = /^\/api\/bots\/atlas(\/access|\/chats(?:\/[^/]+\/reopen)?)$/.exec(url);
    if (!match) return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
    events.push(`gateway:${method} ${match[1]}`);
    if (init.body) gatewayBodies.push(JSON.parse(String(init.body)));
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
  assert.deepEqual(gatewayBodies, [{ modelSelection: null }]);
  assert.equal(useApp.getState().selectedThreadId, "new-chat");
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
