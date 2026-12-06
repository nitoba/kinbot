// fork: which threads are a bot's chats, how they group, and how a new chat is named.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  botChats,
  chatActivity,
  CHAT_TAG,
  groupChats,
  isBotChat,
  NEW_CHAT_TITLE,
  titleFromMessage,
  type ChatThread,
} from "../src/lib/fork/chats.ts";

const bot = { projectId: "project-alpha", mainThreadId: "main" };
const NOW = Date.parse("2026-01-10T15:00:00.000Z");
const at = (iso: string) => ({ updatedAt: iso });
const thread = (id: string, extra: Partial<ChatThread> = {}): ChatThread => ({
  id,
  projectId: "project-alpha",
  title: id,
  archivedAt: null,
  pinnedAt: null,
  updatedAt: "2026-01-10T12:00:00.000Z",
  latestVisibleMessage: null,
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
  tags: [CHAT_TAG],
  ...extra,
});

test("only tagged top-level threads of the bot's own project are chats", () => {
  assert.ok(isBotChat(bot, thread("chat")));
  assert.equal(isBotChat(bot, thread("main")), false, "the main conversation is listed apart");
  assert.equal(isBotChat(bot, thread("room", { tags: [] })), false, "Threebot's room and routine threads are untagged");
  assert.equal(isBotChat(bot, thread("other", { projectId: "project-beta" })), false);
  assert.equal(
    isBotChat(
      bot,
      thread("sub", { lineage: { parentThreadId: "main", relationshipToParent: "subagent", rootThreadId: "main" } }),
    ),
    false,
  );
  assert.equal(
    isBotChat(
      bot,
      thread("side", {
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "side", sideChat: true },
      }),
    ),
    false,
  );
  assert.equal(isBotChat({ projectId: null, mainThreadId: "main" }, thread("chat")), false);
});

test("the main conversation, open chats and archived chats come apart", () => {
  const threads = {
    main: thread("main", { tags: [] }),
    a: thread("a", {
      latestVisibleMessage: {
        id: "m",
        role: "assistant",
        text: "  Picked   3 monitors\n",
        updatedAt: "2026-01-10T14:00:00.000Z",
      },
    }),
    b: thread("b", { archivedAt: "2026-01-09T00:00:00.000Z" }),
  };
  const { main, open, archived } = botChats(bot, threads);
  assert.deepEqual(main && { title: main.title, main: main.main }, { title: "Main", main: true });
  assert.deepEqual(
    open.map((chat) => [chat.threadId, chat.preview, chat.at]),
    [["a", "Picked 3 monitors", "2026-01-10T14:00:00.000Z"]],
  );
  assert.deepEqual(
    archived.map((chat) => chat.threadId),
    ["b"],
  );
});

test("chats group by Pinned, Today, This week and Earlier, newest first", () => {
  const { main, open } = botChats(bot, {
    main: thread("main", { tags: [] }),
    today2: thread("today2", at("2026-01-10T13:00:00.000Z")),
    today1: thread("today1", at("2026-01-10T09:00:00.000Z")),
    week: thread("week", at("2026-01-06T10:00:00.000Z")),
    old: thread("old", at("2025-12-20T10:00:00.000Z")),
    pin: thread("pin", { ...at("2025-11-01T10:00:00.000Z"), pinnedAt: "2025-11-01T10:00:00.000Z" }),
  });
  const groups = groupChats(main, open, NOW);
  assert.deepEqual(
    groups.map((group) => [group.id, group.chats.map((chat) => chat.threadId)]),
    [
      ["pinned", ["main", "pin"]],
      ["today", ["today2", "today1"]],
      ["week", ["week"]],
      ["earlier", ["old"]],
    ],
  );
  assert.deepEqual(groupChats(null, [], NOW), [], "empty groups are left out");
});

test("a new chat is named from its first message", () => {
  assert.equal(titleFromMessage(""), NEW_CHAT_TITLE);
  assert.equal(titleFromMessage("  Compare   VPS providers\n"), "Compare VPS providers");
  const long = titleFromMessage("Rewrite the README for the open-source release with install steps and screenshots");
  assert.ok(long.length <= 48 && long.endsWith("…"), long);
});

// Real T3 sends `latestVisibleMessage: null` on every shell and moves `updatedAt` for metadata writes and gateway restarts.
test("a real T3 shell takes its words and time from the gateway's preview, never from updatedAt", () => {
  const restart = "2026-01-10T14:59:00.000Z";
  const real = (id: string, extra: Partial<ChatThread> = {}) =>
    thread(id, { updatedAt: restart, createdAt: "2026-01-02T09:00:00.000Z", ...extra });
  const threads = {
    main: real("main", {
      tags: [],
      latestUserMessageAt: "2026-01-03T10:00:00.000Z",
      latestRunCompletedAt: "2026-01-03T10:01:00.000Z",
    }),
    talked: real("talked", {
      latestUserMessageAt: "2026-01-04T10:00:00.000Z",
      latestRunCompletedAt: "2026-01-04T10:02:00.000Z",
    }),
    loading: real("loading", { latestUserMessageAt: "2026-01-05T10:00:00.000Z" }),
    fresh: real("fresh", { latestUserMessageAt: null, latestRunCompletedAt: null }),
  };
  const previews = {
    main: { text: "Backups are green.", at: "2026-01-03T10:01:00.000Z" },
    talked: { text: "Picked   3 monitors", at: "2026-01-04T10:02:00.000Z" },
  };
  const { main, open } = botChats(bot, threads, previews);
  assert.deepEqual(main && [main.preview, main.at, main.empty], [
    "Backups are green.",
    "2026-01-03T10:01:00.000Z",
    false,
  ]);
  assert.deepEqual(
    open.map((chat) => [chat.threadId, chat.preview, chat.at, chat.empty]),
    [
      ["talked", "Picked 3 monitors", "2026-01-04T10:02:00.000Z", false],
      ["loading", "", "2026-01-05T10:00:00.000Z", false],
      ["fresh", "", "2026-01-02T09:00:00.000Z", true],
    ],
  );
  assert.ok(
    groupChats(main, open, NOW).every((group) => group.id !== "today"),
    "a gateway restart doesn't move quiet chats into Today",
  );
});

test("a chat's activity is its newest message or run, and updatedAt only when it has nothing else", () => {
  const base = { updatedAt: "2026-01-10T14:59:00.000Z" };
  assert.equal(chatActivity(base), base.updatedAt);
  assert.equal(chatActivity({ ...base, createdAt: "2026-01-01T00:00:00.000Z" }), "2026-01-01T00:00:00.000Z");
  assert.equal(
    chatActivity(
      { ...base, latestUserMessageAt: "2026-01-04T10:00:00.000Z", latestRunCompletedAt: "2026-01-04T09:00:00.000Z" },
      { at: "2026-01-04T10:05:00.000Z" },
    ),
    "2026-01-04T10:05:00.000Z",
  );
  assert.equal(
    chatActivity({ ...base, latestUserMessageAt: "2026-01-06T10:00:00.000Z" }, { at: null }),
    "2026-01-06T10:00:00.000Z",
  );
});
