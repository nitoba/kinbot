// What the logo's bulb says, from the T3 connection and the bots' chats (lib/kinbot/markState.ts).
// Never `assert.equal` on a DOM node: a failing one prints the whole tree.
import assert from "node:assert/strict";
import { test } from "node:test";
import { anyBotWorking, FAVICON, markLabel, markState, MARK_STATUS } from "../src/lib/kinbot/markState.ts";

test("the bulb follows the T3 link first, and the work only while it is up", () => {
  assert.equal(markState({ connection: "open", offline: false, working: false }), "ok");
  assert.equal(markState({ connection: "open", offline: false, working: true }), "working");
  assert.equal(markState({ connection: "connecting", offline: false, working: false }), "reconnecting");
  assert.equal(
    markState({ connection: "connecting", offline: true, working: false }),
    "reconnecting",
    "a retry is a retry",
  );
  assert.equal(markState({ connection: "closed", offline: true, working: false }), "down");
  assert.equal(
    markState({ connection: "closed", offline: true, working: true }),
    "down",
    "no work shows through a dead link",
  );
});

test("a closed link the app has not yet called offline is still trying", () => {
  assert.equal(markState({ connection: "closed", offline: false, working: false }), "reconnecting");
});

test("the words and the favicons come from the same four states", () => {
  assert.equal(MARK_STATUS.ok, "Kinbot's engine connected", "the footer's own words");
  assert.equal(MARK_STATUS.down, "Kinbot's engine disconnected");
  assert.equal(markLabel("Kinbot", "down"), "Kinbot · Kinbot's engine disconnected");
  assert.equal(FAVICON.ok, "/favicon-32.png");
  assert.equal(FAVICON.working, "/favicon-32-working.png");
  assert.equal(FAVICON.reconnecting, "/favicon-32-reconnecting.png");
  assert.equal(FAVICON.down, "/favicon-32-down.png");
});

const bots = {
  atlas: { projectId: "p-atlas", mainThreadId: "atlas-main" },
  dev: { projectId: "p-dev", mainThreadId: "dev-main" },
  bare: { projectId: null, mainThreadId: "bare-main" },
};
const shell = (id: string, projectId: string, extra: Record<string, unknown> = {}) =>
  ({
    id,
    projectId,
    title: id,
    archivedAt: null,
    pinnedAt: null,
    updatedAt: "2026-12-06T10:00:00.000Z",
    latestVisibleMessage: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
    tags: [] as string[],
    status: "completed",
    ...extra,
  }) as never;
const RUNNING = { status: "running", activityRunStatus: "running" };

test("some bot is working when its main conversation or one of its chats runs", () => {
  assert.ok(!anyBotWorking(bots, {}), "nothing loaded, nothing working");
  assert.ok(!anyBotWorking(bots, { a: shell("atlas-main", "p-atlas") }));
  assert.ok(anyBotWorking(bots, { a: shell("atlas-main", "p-atlas", RUNNING) }));
  assert.ok(anyBotWorking(bots, { b: shell("bare-main", "p-x", RUNNING) }), "a main thread counts without its project");
  assert.ok(
    anyBotWorking(bots, { c: shell("chat-1", "p-dev", { ...RUNNING, tags: ["kinbot:chat"] }) }),
    "a Kinbot chat",
  );
});

test("what is not a bot's own conversation does not light the bulb", () => {
  const untagged = shell("t3-own", "p-dev", RUNNING);
  assert.ok(!anyBotWorking(bots, { u: untagged }), "an untagged conversation of an adopted project");
  const archived = shell("chat-2", "p-dev", {
    ...RUNNING,
    archivedAt: "2026-12-05T00:00:00.000Z",
    tags: ["kinbot:chat"],
  });
  assert.ok(!anyBotWorking(bots, { a: archived }), "an archived chat");
  const stranger = shell("chat-3", "p-else", { ...RUNNING, tags: ["kinbot:chat"] });
  assert.ok(!anyBotWorking(bots, { s: stranger }), "a chat of no bot");
  assert.ok(!anyBotWorking(bots, { f: shell("dev-main", "p-dev", { status: "failed" }) }), "a failure is not work");
});
