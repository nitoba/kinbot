// fork: what the app does around a bot's access level: the confirmation the gateway asks for, and the "apply the saved
// level" the gateway gets after a chat is created or reopened. T3 and the gateway are the boundaries; the store and
// the actions are real.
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
let gatewayStatus: number;
let gatewayBodies: unknown[];
let failModeWrite: boolean;

beforeEach(() => {
  mock.restoreAll();
  events = [];
  gatewayStatus = 200;
  gatewayBodies = [];
  failModeWrite = false;
  useApp.setState({
    bots: { atlas },
    threads: {},
    archivedThreads: { old: { id: "old", projectId: "p-atlas", archivedAt: "2026-01-01T00:00:00Z" } },
    settings: { autoReview: true },
  });
  mock.method(t3, "dispatch", async (command: { type: string; threadId: string; runtimeMode?: string }) => {
    if (command.type === "thread.runtime-mode.set") {
      if (failModeWrite) throw new Error("T3 refused");
      events.push(`mode:${command.threadId}=${command.runtimeMode}`);
    } else events.push(command.type === "thread.create" ? "create" : command.type.replace("thread.", ""));
    if (command.type === "thread.create") {
      useApp.setState((state) => ({
        threads: { ...state.threads, [command.threadId]: { id: command.threadId, projectId: "p-atlas", tags: [] } },
      }));
    }
    return { sequence: 1 };
  });
  mock.method(t3, "call", async (tag: string, payload: { threadId: string }) => {
    if (tag === "orchestration.getThreadProjection") {
      const unarchived = events.includes("unarchive");
      return {
        thread: { id: payload.threadId, projectId: "p-atlas", archivedAt: unarchived ? null : "2026-01-01T00:00:00Z" },
      };
    }
    return { threads: [] };
  });
  mock.method(globalThis, "fetch", async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    if (/\/access(\/apply)?$/.test(url)) {
      events.push(`gateway:${method} ${url.replace("/api/bots/atlas", "")}`);
      if (init.body) gatewayBodies.push(JSON.parse(String(init.body)));
      return new Response(
        JSON.stringify(gatewayStatus === 200 ? { ok: true } : { error: "Full access needs your confirmation." }),
        {
          status: gatewayStatus,
          headers: { "content-type": "application/json" },
        },
      );
    }
    return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
  });
});

test("the Full access confirmation is sent only once the user confirmed, and a 409 means it is still owed", async () => {
  await setAccessLevel(atlas, "auto-review");
  await setAccessLevel(atlas, "full-access", true);
  assert.deepEqual(gatewayBodies, [{ level: "auto-review" }, { level: "full-access", confirmFullAccess: true }]);
  gatewayStatus = 409;
  await assert.rejects(setAccessLevel(atlas, "full-access"), (error: unknown) => needsConfirmation(error));
  assert.equal(needsConfirmation(new Error("nope")), false);
  assert.equal(needsConfirmation({ status: 502 }), false);
});

test("a new chat ends with the gateway applying the bot's saved level, before the chat is opened", async () => {
  const threadId = await createChat(atlas);
  assert.ok(threadId);
  const apply = events.indexOf("gateway:POST /access/apply");
  assert.ok(apply > events.indexOf("tag.set"), `applied after the tag: ${events}`);
  assert.ok(apply > events.indexOf("create"));
  assert.ok(apply < events.indexOf("visit"), `and before the chat opens: ${events}`);
  assert.equal(useApp.getState().selectedThreadId, threadId);
});

test("a chat still opens when the gateway can't apply the level right now", async () => {
  gatewayStatus = 502;
  const threadId = await createChat(atlas);
  assert.equal(useApp.getState().selectedThreadId, threadId);
});

test("a reopened chat gets the bot's mode first, then is unarchived, then the gateway applies the level again", async () => {
  await setThreadArchived("old", false);
  assert.deepEqual(events, ["mode:old=approval-required", "unarchive", "gateway:POST /access/apply"]);
});

test("a reopened chat whose mode can't be set stays archived", async () => {
  failModeWrite = true;
  await assert.rejects(setThreadArchived("old", false), /T3 refused/);
  assert.deepEqual(events, [], "not unarchived, nothing applied");
});

test("archiving a chat only archives it", async () => {
  useApp.setState({ threads: { live: { id: "live", projectId: "p-atlas" } } });
  await setThreadArchived("live", true);
  assert.deepEqual(events, ["archive"]);
});

test("a family fetch says whether it worked, and never throws", async () => {
  assert.equal(await loadThreadFamily("main"), true);
  mock.method(t3, "call", async () => {
    throw new Error("T3 down");
  });
  assert.equal(await loadThreadFamily("other"), false);
});
