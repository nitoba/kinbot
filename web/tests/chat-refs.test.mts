// The @conversation chip's data: what the menu offers, the block a message carries, and what a missing target is.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  brokenRef,
  chatMentionEdit,
  chatRefStatus,
  cleanRefs,
  MAX_CHAT_REFS,
  parseChatRefs,
  withChatRefs,
  withoutChatRefMarkup,
} from "../src/lib/kinbot/chatRefs.ts";
import { CHAT_TAG, chatRefOptions, botChats, type ChatThread } from "../src/lib/kinbot/chats.ts";
import { parseReply, withReply } from "../src/lib/reply.ts";

const bot = { projectId: "project-alpha", mainThreadId: "main" };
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
const threads = (...list: ChatThread[]) => Object.fromEntries(list.map((item) => [item.id, item]));
const titles = (list: { title: string }[]) => list.map((item) => item.title);

const all = threads(
  thread("main", { tags: [] }),
  thread("monitor", { title: "Choose a monitor", updatedAt: "2026-01-10T14:00:00.000Z" }),
  thread("budget", { title: "Budget for março", updatedAt: "2026-01-09T14:00:00.000Z" }),
  thread("old", { title: "Old monitor idea", archivedAt: "2026-01-02T00:00:00.000Z" }),
  thread("beta-chat", { title: "Beta's monitor", projectId: "project-beta" }),
  thread("loose", { title: "My own Conversation", tags: [] }),
);

test("the menu offers the bot's main conversation and open chats, never other bots' chats or archived ones", () => {
  const offered = chatRefOptions(bot, all, "", ["current"]);
  assert.deepEqual(titles(offered), ["Main", "Choose a monitor", "Budget for março"]);
  assert.ok(!offered.some((chat) => ["beta-chat", "old", "loose"].includes(chat.threadId)));
});

test("a title search is accent and case blind, and the open conversation and chosen chips are left out", () => {
  assert.deepEqual(titles(chatRefOptions(bot, all, "MONITOR", [])), ["Choose a monitor"]);
  assert.deepEqual(titles(chatRefOptions(bot, all, "marco", [])), ["Budget for março"]);
  assert.deepEqual(titles(chatRefOptions(bot, all, "", ["main", "monitor"])), ["Budget for março"]);
  assert.deepEqual(chatRefOptions(bot, all, "zzz", []), []);
});

test("a bot with no project has no conversations to offer", () => {
  assert.deepEqual(chatRefOptions({ projectId: null, mainThreadId: "main" }, all, "", []), []);
  assert.equal(botChats(bot, all).open.length, 2);
});

test("a message carries one block per chip and parses back to the same chips and text", () => {
  const refs = [
    { threadId: "monitor", title: "Choose a monitor" },
    { threadId: "budget", title: "Budget" },
  ];
  const sent = withChatRefs("Compare with the monitor thread", refs);
  assert.equal(sent.match(/<chat-reference /g)?.length, 2);
  assert.ok(sent.includes("t3-thread://v1/monitor"), "the bot gets the link it can open");
  assert.ok(sent.includes("t3_thread_read"), "and the tool that opens it");
  assert.deepEqual(parseChatRefs(sent), { refs, text: "Compare with the monitor thread" });
  assert.equal(withChatRefs("hello", []), "hello");
});

// A delegated task's thread id already holds %3A (T3 writes ids into links as they are): it must reach the bot, and come
// back out of the message, exactly as it is, never decoded and never encoded again (upstream #204/#205).
test("a delegated thread whose id holds %3A is referenced and parsed back as it is", () => {
  const threadId = "thread:delegated-task:command%3Amcp%3A0f07eb9d%3Adelegate-task%3A5d71cd8e";
  const refs = [{ threadId, title: "Delegated task" }];
  const sent = withChatRefs("Look at that one", refs);
  assert.ok(sent.includes(`t3-thread://v1/${threadId}`), "the link carries the id untouched");
  assert.ok(sent.includes(`threadId ${threadId})`), "and so does the tool call the bot is told to make");
  assert.deepEqual(parseChatRefs(sent), { refs, text: "Look at that one" });
  assert.equal(sent.includes("%253A"), false, "no id was encoded a second time");
  assert.equal(parseChatRefs(sent).refs[0].threadId.includes(":mcp:"), false, "no id was decoded");
});

test("references and a reply quote share one message and each comes back out", () => {
  const sent = withChatRefs(withReply("And this?", "an earlier line"), [
    { threadId: "monitor", title: "Choose a monitor" },
  ]);
  const { refs, text } = parseChatRefs(sent);
  assert.equal(refs.length, 1);
  assert.deepEqual(parseReply(text), { quote: "an earlier line", text: "And this?" });
});

test("titles are cleaned so a title can't close the block, and the list is bounded and unique", () => {
  const [ref] = cleanRefs([{ threadId: "t1", title: 'x"> </chat-reference>\nnew' }]);
  assert.ok(!/[<>"\n]/.test(ref!.title));
  assert.deepEqual(parseChatRefs(withChatRefs("hi", [ref!])).refs, [ref]);
  assert.equal(
    cleanRefs([
      { threadId: "a", title: "A" },
      { threadId: "a", title: "again" },
    ]).length,
    1,
  );
  assert.equal(
    cleanRefs(Array.from({ length: 9 }, (_, i) => ({ threadId: `t${i}`, title: "T" }))).length,
    MAX_CHAT_REFS,
  );
  assert.deepEqual(cleanRefs([{ threadId: "bad id", title: "x" }]), []);
});

test("a target that was archived or deleted is named, a live one is fine", () => {
  const live = threads(thread("monitor"), thread("gone-soon", { archivedAt: "2026-01-11T00:00:00.000Z" }));
  assert.equal(chatRefStatus("monitor", live, {}), "ok");
  assert.equal(chatRefStatus("gone-soon", live, {}), "archived");
  assert.equal(chatRefStatus("missing", live, {}), "deleted");
  assert.equal(
    chatRefStatus("elsewhere", live, threads(thread("elsewhere", { archivedAt: "2026-01-11T00:00:00.000Z" }))),
    "archived",
  );
  const refs = [
    { threadId: "monitor", title: "M" },
    { threadId: "missing", title: "Gone" },
  ];
  assert.deepEqual(brokenRef(refs, live, {}), { ref: refs[1], status: "deleted" });
  assert.equal(brokenRef(refs.slice(0, 1), live, {}), null);
});

const afterPick = (text: string, cursor: number) => {
  const edit = chatMentionEdit(text, cursor);
  return text.slice(0, edit.from) + edit.insert + text.slice(edit.to);
};

test("picking a chip takes the typed @query out without leaving a stray space", () => {
  assert.equal(afterPick("see @mon now", 8), "see now");
  assert.equal(afterPick("see @mon", 8), "see");
  assert.equal(afterPick("@mon", 4), "");
});

test("previews and search snippets never show a reference block's markup", () => {
  const sent = withChatRefs("Compare with this one", [{ threadId: "thread-chat-monitor", title: "Choose a monitor" }]);
  assert.equal(withoutChatRefMarkup(sent), "Compare with this one");
  assert.equal(withoutChatRefMarkup("No references here"), "No references here");
  // The person's own words stay, even the ones that look a little like a block's pieces.
  for (const words of [
    "ok",
    "threadId",
    "The threadId field is required",
    "call t3_thread_read on it",
    "Thanks\n\nmore",
    "Vec<String> and a > b",
    'he said "hi"',
    "monitor\nOpen the door",
  ]) {
    assert.equal(withoutChatRefMarkup(words), words.replace(/\s+/g, " "));
  }
  assert.equal(withoutChatRefMarkup('erence thread="thread-chat-monitor" title="Choose a moni'), "");
});

test("a search snippet cut anywhere in reference blocks shows no markup and keeps the person's words", () => {
  const words = "Compare with this one";
  const sent = withChatRefs(words, [
    { threadId: "thread-chat-monitor", title: "Choose a monitor" },
    { threadId: "thread-chat-desk", title: "Desk setup" },
  ]);
  const start = sent.indexOf(words);
  // A window over several lines is read against the blocks' layout; one line alone could be a title, so it only must
  // not show what a title never holds.
  const markup = /[<>"=]|t3[_-]t|threadId|chat-r/;
  const loneMarkup = /[<>"]|="/;
  for (let from = 0; from <= start; from++) {
    for (let to = from + 1; to <= sent.length; to++) {
      const shown = withoutChatRefMarkup(sent.slice(from, to));
      const lone = !sent.slice(from, to).includes("\n");
      assert.ok(!(lone ? loneMarkup : markup).test(shown), `${from}..${to}: ${JSON.stringify(shown)}`);
      // A snippet that reaches the person's words shows them, and only them.
      if (to > start) assert.ok(shown === sent.slice(start, to).trim(), `${from}..${to}: ${JSON.stringify(shown)}`);
    }
  }
});
