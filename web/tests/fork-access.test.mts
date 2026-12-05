// fork: the access level table, its resolver, and which threads a new level changes.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ACCESS_LEVELS,
  ACCESS_RUNTIME_MODE,
  effectiveAccessLevel,
  effectiveRuntimeMode,
  globalRuntimeMode,
  levelOfRuntimeMode,
  levelsAbove,
  parseAccessLevel,
} from "../../shared/access-level.mts";
import { accessChanges, botOfProject, type AccessThread } from "../src/lib/fork/access.ts";
import { CHAT_TAG } from "../src/lib/fork/chats.ts";

test("each level maps to one T3 runtime mode", () => {
  assert.deepEqual(ACCESS_RUNTIME_MODE, {
    "ask-first": "approval-required",
    "auto-review": "auto",
    "full-access": "full-access",
  });
  assert.equal(new Set(Object.values(ACCESS_RUNTIME_MODE)).size, ACCESS_LEVELS.length, "no two levels share a mode");
  for (const level of ACCESS_LEVELS) assert.equal(levelOfRuntimeMode(ACCESS_RUNTIME_MODE[level]), level);
  assert.equal(levelOfRuntimeMode("auto-accept-edits"), undefined);
});

test("only the three known strings are a level", () => {
  assert.equal(parseAccessLevel("ask-first"), "ask-first");
  for (const bad of ["Ask first", "", "full", null, undefined, 1, {}, ["full-access"]]) {
    assert.equal(parseAccessLevel(bad), undefined);
  }
});

test("the bot's level wins; with none the global default applies", () => {
  assert.equal(effectiveRuntimeMode("ask-first", "full-access"), "approval-required");
  assert.equal(effectiveRuntimeMode("full-access", "auto"), "full-access");
  assert.equal(effectiveRuntimeMode(undefined, "auto"), "auto");
  assert.equal(effectiveRuntimeMode(null, "full-access"), "full-access");
  assert.equal(effectiveRuntimeMode("nonsense", "auto"), "auto", "a bad stored value follows the default");
});

test("the global setting still means auto or full access, as before levels", () => {
  assert.equal(globalRuntimeMode({ autoReview: true }), "auto");
  assert.equal(globalRuntimeMode({}), "auto");
  assert.equal(globalRuntimeMode(null), "auto");
  assert.equal(globalRuntimeMode({ autoReview: false }), "full-access");
  assert.equal(effectiveAccessLevel(undefined, "full-access"), "full-access");
  assert.equal(effectiveAccessLevel("ask-first", "full-access"), "ask-first");
});

test("the menu on an approval can only raise the level", () => {
  assert.deepEqual(levelsAbove("ask-first"), ["auto-review", "full-access"]);
  assert.deepEqual(levelsAbove("auto-review"), ["full-access"]);
  assert.deepEqual(levelsAbove("full-access"), []);
});

const bot = { projectId: "p-atlas", mainThreadId: "main" };
const thread = (id: string, extra: Partial<AccessThread> = {}): AccessThread => ({
  id,
  projectId: "p-atlas",
  title: id,
  archivedAt: null,
  pinnedAt: null,
  updatedAt: "2026-01-10T12:00:00.000Z",
  latestVisibleMessage: null,
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
  tags: [CHAT_TAG],
  runtimeMode: "auto",
  ...extra,
});

test("a new level goes to the main thread and every open chat, and to nothing else", () => {
  const threads = {
    main: thread("main", { tags: [] }),
    chatB: thread("chatB"),
    chatA: thread("chatA"),
    archived: thread("archived", { archivedAt: "2026-01-09T00:00:00.000Z" }),
    routine: thread("routine", { tags: [] }),
    sub: thread("sub", { lineage: { parentThreadId: "main", relationshipToParent: "subagent", rootThreadId: "main" } }),
    other: thread("other", { projectId: "p-dev" }),
  };
  assert.deepEqual(accessChanges(bot, threads, "ask-first", "auto"), [
    { threadId: "chatA", runtimeMode: "approval-required" },
    { threadId: "chatB", runtimeMode: "approval-required" },
    { threadId: "main", runtimeMode: "approval-required" },
  ]);
});

test("applying a level twice sends nothing the second time", () => {
  const threads = { main: thread("main", { tags: [] }), chat: thread("chat") };
  const first = accessChanges(bot, threads, "full-access", "auto");
  assert.equal(first.length, 2);
  const applied = Object.fromEntries(
    Object.entries(threads).map(([id, t]) => [
      id,
      { ...t, runtimeMode: first.find((c) => c.threadId === id)!.runtimeMode },
    ]),
  );
  assert.deepEqual(accessChanges(bot, applied, "full-access", "auto"), []);
});

test("a thread that already matches is skipped, so a retry only sends what failed", () => {
  const threads = { main: thread("main", { tags: [], runtimeMode: "full-access" }), chat: thread("chat") };
  assert.deepEqual(accessChanges(bot, threads, "full-access", "auto"), [
    { threadId: "chat", runtimeMode: "full-access" },
  ]);
});

test("clearing the level puts the bot's threads back on the global default", () => {
  const threads = {
    main: thread("main", { tags: [], runtimeMode: "approval-required" }),
    chat: thread("chat", { runtimeMode: "approval-required" }),
  };
  assert.deepEqual(
    accessChanges(bot, threads, null, "full-access").map((c) => c.runtimeMode),
    ["full-access", "full-access"],
  );
});

test("a thread's bot is the one whose project it is in", () => {
  const atlas = { ...bot, slug: "atlas", projectId: "p-atlas" } as never;
  const dev = { ...bot, slug: "dev", projectId: "p-dev" } as never;
  const bots = { atlas, dev };
  assert.equal(botOfProject(bots, "p-dev"), dev);
  assert.equal(botOfProject(bots, "p-none"), undefined);
  assert.equal(botOfProject(bots, undefined), undefined);
});
