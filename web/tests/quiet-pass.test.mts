// a routine run that ends with "(pass)" is a quiet pass: nothing to report, so it is no news. The store knows
// which runs those are (`quietRoutinePass`); these are Kinbot's own readers of "unread", which ask it: a chat's dot,
// the bot's one status, All chats. A report that merely ends in the word, and a failure, are still news.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { ChatShell } from "../src/lib/kinbot/allChats.ts";
import type { Bot } from "../src/lib/types.ts";
import { moduleEnv } from "./harness.mts";

// These modules pull in the avatar's activity rules, which need Vite's resolution: they are bundled like the UI is.
const env = await moduleEnv<{
  allChats: typeof import("../src/lib/kinbot/allChats.ts");
  chats: typeof import("../src/lib/kinbot/chats.ts");
  status: typeof import("../src/lib/kinbot/chatStatus.ts");
  sidebar: typeof import("../src/lib/kinbot/sidebar.ts");
}>(
  "quiet-pass",
  (path) => `export * as allChats from ${path("lib/kinbot/allChats.ts")};
             export * as chats from ${path("lib/kinbot/chats.ts")};
             export * as status from ${path("lib/kinbot/chatStatus.ts")};
             export * as sidebar from ${path("lib/kinbot/sidebar.ts")};`,
);
after(() => env.close());
const { allChatRows } = env.mod.allChats;
const { CHAT_TAG } = env.mod.chats;
const { chatLive } = env.mod.status;
const { rosterOf, rosterState, rostersOf } = env.mod.sidebar;

const NOW = Date.parse("2026-01-10T15:00:00.000Z");
const at = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();
const atlas = { slug: "atlas", name: "Atlas", projectId: "p-atlas", mainThreadId: "atlas-main" } as Bot;
// A routine ran at 14:00 and finished; the person last looked at 12:00.
const finished = (extra: Partial<ChatShell> = {}): ChatShell => ({
  id: "atlas-main",
  projectId: "p-atlas",
  title: "Main",
  status: "completed",
  archivedAt: null,
  pinnedAt: null,
  updatedAt: at(1),
  latestRunId: "run-1",
  latestRunCompletedAt: at(1),
  lastVisitedAt: at(3),
  latestVisibleMessage: { id: "m", role: "assistant", text: "Nothing new. (pass)", updatedAt: at(1) },
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "atlas-main" },
  tags: [],
  ...extra,
});
const isQuiet = () => true;

test("a chat's unread dot is not lit by a quiet pass, and is by anything else", () => {
  const thread = finished();
  assert.equal(chatLive(thread).unread, true);
  assert.equal(chatLive(thread, undefined, false).unread, true);
  assert.equal(chatLive(thread, undefined, true).unread, false);
});

test("a quiet pass never changes what a chat is doing: a failure or a waiting request still shows", () => {
  assert.equal(chatLive(finished({ status: "failed", activityRunStatus: "failed" }), undefined, true).kind, "failed");
  const waiting = chatLive(
    finished({ pendingRuntimeRequest: { id: "r", kind: "command", blocking: true } }),
    undefined,
    true,
  );
  assert.equal(waiting.kind, "approval");
});

test("a bot whose last run was a quiet pass is ready, not unread", () => {
  const threads = { "atlas-main": finished() };
  assert.equal(rosterState(rosterOf(atlas, threads, null, NOW)), "unread");
  const roster = rosterOf(atlas, threads, null, NOW, isQuiet);
  assert.equal(roster.unread, 0);
  assert.notEqual(rosterState(roster), "unread");
});

test("the answer is asked per thread: only the chat whose run was quiet stops counting", () => {
  const side = finished({ id: "atlas-side", title: "Side", tags: [CHAT_TAG], latestRunId: "run-2" });
  const threads = { "atlas-main": finished(), "atlas-side": side };
  const roster = rosterOf(atlas, threads, null, NOW, (thread) => thread.id === "atlas-main");
  assert.equal(roster.unread, 1, "the side chat's reply is still news");
  const all = rostersOf([atlas], threads, { slug: null, threadId: null }, NOW, (thread) => thread.id === "atlas-main");
  assert.equal(all.atlas.unread, 1);
});

const unreadRows = (quiet?: (thread: never) => boolean) =>
  allChatRows([atlas], { "atlas-main": finished() }, {}, quiet as never).map((row) => row.unread);

test("All chats does not mark a quiet pass unread, and keeps the rest", () => {
  assert.deepEqual(unreadRows(), [true]);
  assert.deepEqual(unreadRows(isQuiet), [false]);
});
