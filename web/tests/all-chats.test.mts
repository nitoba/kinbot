// What the All chats list shows: whose chats, which filters keep them, how they group, what a search finds and
// what each bulk action does to a selection.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  allChatRows,
  applyFilters,
  bulkPlan,
  bulkSummary,
  chatResults,
  DEFAULT_FILTERS,
  freezeLayout,
  groupRows,
  isFiltered,
  listKey,
  previewMessages,
  rangeBetween,
  rowTime,
  runBulk,
  searchRows,
  stepCursor,
  subtitle,
  type AllChatRow,
  type ChatShell,
} from "../src/lib/kinbot/allChats.ts";
import { programLines, programMessage } from "../../server/room-preamble.mts";
import { foldHits } from "../src/lib/kinbot/chatSearch.ts";
import { CHAT_TAG } from "../src/lib/kinbot/chats.ts";
import type { Bot } from "../src/lib/types.ts";

const NOW = Date.parse("2026-01-10T15:00:00.000Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const bot = (slug: string, extra: Partial<Bot> = {}) =>
  ({
    slug,
    name: slug[0]!.toUpperCase() + slug.slice(1),
    projectId: `p-${slug}`,
    mainThreadId: `${slug}-main`,
    ...extra,
  }) as Bot;
const atlas = bot("atlas");
const dev = bot("dev");
const shell = (id: string, projectId: string, extra: Partial<ChatShell> = {}): ChatShell => ({
  id,
  projectId,
  title: id,
  archivedAt: null,
  pinnedAt: null,
  updatedAt: ago(HOUR),
  latestVisibleMessage: null,
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
  tags: [CHAT_TAG],
  ...extra,
});
const threads = (...list: ChatShell[]) => Object.fromEntries(list.map((thread) => [thread.id, thread]));

const world = threads(
  shell("atlas-main", "p-atlas", { title: "Main", tags: [] }),
  shell("monitor", "p-atlas", { title: "Choose a monitor", updatedAt: ago(2 * HOUR) }),
  shell("vps", "p-atlas", { title: "Compare VPS providers", updatedAt: ago(DAY + HOUR), status: "running" }),
  shell("old", "p-atlas", { title: "Black Friday", updatedAt: ago(20 * DAY), archivedAt: ago(19 * DAY) }),
  shell("dev-main", "p-dev", { title: "Main", tags: [] }),
  shell("login", "p-dev", {
    title: "Login refactor",
    updatedAt: ago(3 * DAY),
    pendingRuntimeRequest: { id: "r", kind: "command", blocking: true },
  }),
  // Not chats: a routine, a side chat, a subagent of the main conversation and an untagged thread.
  shell("routine", "p-atlas", { title: "Daily digest", tags: [] }),
  shell("side", "p-atlas", {
    title: "Side",
    lineage: { parentThreadId: "monitor", relationshipToParent: "side", rootThreadId: "monitor", sideChat: true },
  }),
  shell("sub", "p-dev", {
    title: "Subagent",
    lineage: { parentThreadId: "dev-main", relationshipToParent: "subagent", rootThreadId: "dev-main" },
  }),
);
const rows = allChatRows([atlas, dev], world);
const titles = (list: readonly AllChatRow[]) => list.map((row) => row.title);
const rowById = (id: string) => rows.find((row) => row.threadId === id)!;
const rowsById = (...ids: string[]) => ids.map(rowById);
const onlyWith = (filters: Partial<typeof DEFAULT_FILTERS>) =>
  applyFilters(rows, { ...DEFAULT_FILTERS, ...filters }, NOW);
const previewItem = (ordinal: number, type: string, text: string) => ({ id: `i${ordinal}`, ordinal, type, text });

test("every bot's main conversation and chats are listed; routines, side chats and subagents are not", () => {
  assert.deepEqual(rows.map((row) => `${row.slug}:${row.threadId}`).toSorted(), [
    "atlas:atlas-main",
    "atlas:monitor",
    "atlas:old",
    "atlas:vps",
    "dev:dev-main",
    "dev:login",
  ]);
});

test("a row says what the chat is doing: running, waiting on an approval, nothing", () => {
  assert.equal(rowById("vps").state, "running");
  assert.equal(rowById("login").state, "approval");
  assert.equal(rowById("monitor").state, null);
  assert.equal(rowById("monitor").empty, true, "no message yet");
});

test("the default filters show open chats, newest first", () => {
  assert.equal(isFiltered(DEFAULT_FILTERS), false);
  const open = applyFilters(rows, DEFAULT_FILTERS, NOW);
  assert.deepEqual(titles(open), ["Main", "Main", "Choose a monitor", "Compare VPS providers", "Login refactor"]);
});

test("filters narrow by bot, by state, by period and sort by title", () => {
  assert.deepEqual(
    onlyWith({ bots: ["dev"] }).map((row) => row.slug),
    ["dev", "dev"],
  );
  assert.deepEqual(titles(onlyWith({ state: "archived" })), ["Black Friday"]);
  assert.equal(onlyWith({ state: "all" }).length, 6);
  assert.deepEqual(
    titles(onlyWith({ period: "today" })),
    ["Main", "Main", "Choose a monitor"],
    "the last day's activity",
  );
  assert.deepEqual(titles(onlyWith({ state: "all", sort: "title" })), [
    "Black Friday",
    "Choose a monitor",
    "Compare VPS providers",
    "Login refactor",
    "Main",
    "Main",
  ]);
  assert.ok(isFiltered({ ...DEFAULT_FILTERS, bots: ["dev"] }));
});

test("open chats group by Today, Yesterday, This week and Earlier; archived ones by month", () => {
  const open = applyFilters(rows, { ...DEFAULT_FILTERS, state: "all" }, NOW);
  const groups = groupRows(open, DEFAULT_FILTERS, NOW);
  assert.deepEqual(
    groups.map((group) => [group.label, titles(group.rows)]),
    [
      ["Today", ["Main", "Main", "Choose a monitor"]],
      ["Yesterday", ["Compare VPS providers"]],
      ["This week", ["Login refactor"]],
      ["Earlier", ["Black Friday"]],
    ],
  );
  const archived = groupRows(
    applyFilters(rows, { ...DEFAULT_FILTERS, state: "archived" }, NOW),
    { ...DEFAULT_FILTERS, state: "archived" },
    NOW,
  );
  assert.match(archived[0]!.label, /^Archived · /);
  assert.deepEqual(groupRows([], DEFAULT_FILTERS, NOW), []);
});

test("a search keeps the chats whose title matches or that T3 found text in", () => {
  const all = applyFilters(rows, { ...DEFAULT_FILTERS, state: "all" }, NOW);
  const hits = foldHits([
    { threadId: "login", projectId: "p-dev", snippet: "Which session library?" },
    { threadId: "login", projectId: "p-dev", snippet: "session cookies" },
    { threadId: "gone", projectId: "p-dev", snippet: "a routine's message" },
  ]);
  const found = searchRows(all, "session", hits);
  assert.deepEqual(
    found.map((item) => [item.row.threadId, item.count, item.titleMatch]),
    [["login", 2, false]],
  );
  assert.deepEqual(found[0]!.snippets, ["Which session library?", "session cookies"]);
  const byTitle = searchRows(all, "monitor", []);
  assert.deepEqual(
    byTitle.map((item) => [item.row.threadId, item.titleMatch, item.count]),
    [["monitor", true, 0]],
  );
  assert.deepEqual(searchRows(all, "kubernetes", []), []);
});

test("the subtitle counts chats, or says how many results a search found", () => {
  assert.equal(subtitle(rows, null), "5 chats across 2 bots · 1 archived");
  assert.equal(
    subtitle(rows, { query: "pool", results: 7, chats: 4, archived: true }),
    "7 results in 4 chats · archived included",
  );
  assert.equal(
    subtitle(rows, { query: "pool", results: 1, chats: 1, archived: false }),
    "1 result in 1 chat · archived not searched",
  );
  assert.equal(
    subtitle(rows, { query: "pool", results: 1, chats: 1, archived: true, capped: true }),
    "1 result in 1 chat · archived included · more may match",
    "T3 stopped at its limit: the shown count stays exact, and the subtitle says there may be more",
  );
});

test("the arrow keys walk the shown order and stop at its ends", () => {
  const order = ["a", "b", "c"];
  assert.equal(stepCursor(order, null, "next"), "a");
  assert.equal(stepCursor(order, null, "previous"), "c");
  assert.equal(stepCursor(order, "b", "next"), "c");
  assert.equal(stepCursor(order, "c", "next"), "c");
  assert.equal(stepCursor(order, "a", "previous"), "a");
  assert.equal(stepCursor([], "a", "next"), null);
  assert.deepEqual(rangeBetween(order, "c", "a"), ["a", "b", "c"]);
});

test("bulk actions only touch what they can: no main conversation archived, only archived chats deleted", () => {
  const plan = bulkPlan(rowsById("atlas-main", "monitor", "vps", "old"));
  assert.deepEqual(
    plan.archive.map((row) => row.threadId),
    ["monitor", "vps"],
  );
  assert.deepEqual(
    plan.reopen.map((row) => row.threadId),
    ["old"],
  );
  assert.deepEqual(
    plan.remove.map((row) => row.threadId),
    ["old"],
  );
  assert.equal(plan.unpin, false);
  assert.equal(
    bulkPlan([{ ...rowById("monitor")[0]!, pinned: true }]).unpin,
    true,
    "everything pinned: the action unpins",
  );
});

test("a bulk run reports what was done and what failed, and one failure doesn't stop the rest", async () => {
  const result = await runBulk(["a", "b", "c", "d"], async (id) => {
    if (id === "b") throw new Error("T3 refused");
  });
  assert.deepEqual(result.done.toSorted(), ["a", "c", "d"]);
  assert.deepEqual(result.failed, [{ threadId: "b", message: "T3 refused" }]);
  const verb = { past: "Archived", base: "archive" };
  assert.equal(bulkSummary(verb, 4, result), "Archived 3 of 4 chats. 1 couldn't be done.");
  assert.equal(bulkSummary(verb, 3, { done: ["a", "b", "c"], failed: [] }), "Archived 3 chats");
  assert.equal(bulkSummary(verb, 1, { done: ["a"], failed: [] }), "Archived 1 chat");
  assert.equal(
    bulkSummary(verb, 2, {
      done: [],
      failed: [
        { threadId: "a", message: "x" },
        { threadId: "b", message: "x" },
      ],
    }),
    "Couldn't archive 2 chats",
  );
});

test("while the pointer is over the list a new reply updates its row but doesn't move it", () => {
  const open = applyFilters(rows, DEFAULT_FILTERS, NOW);
  const before = groupRows(open, DEFAULT_FILTERS, NOW);
  // The Login refactor chat gets a reply now, and a brand new chat appears.
  const fresh = open.map((row) =>
    row.threadId === "login" ? { ...row, at: ago(1000), preview: "Which session library?" } : row,
  );
  const added: AllChatRow = { ...fresh[0]!, threadId: "new", title: "New chat" };
  const frozen = freezeLayout(before, [...fresh, added]);
  assert.deepEqual(
    frozen.map((group) => [group.label, titles(group.rows)]),
    before.map((group) => [group.label, titles(group.rows)]),
  );
  assert.equal(
    frozen.flatMap((group) => group.rows).find((row) => row.threadId === "login")!.preview,
    "Which session library?",
    "its text is current",
  );
  assert.ok(
    !frozen.flatMap((group) => group.rows).some((row) => row.threadId === "new"),
    "a new chat waits for the pointer to leave",
  );
  assert.ok(freezeLayout(before, []).length === 0, "chats that are gone leave");
});

test("the date cell reads like a message list", () => {
  assert.equal(rowTime(ago(10_000), NOW), "now");
  assert.match(rowTime(ago(2 * HOUR), NOW), /\d{1,2}:\d{2}/);
  assert.equal(rowTime(ago(DAY + HOUR), NOW), "Yesterday");
  assert.match(rowTime(ago(3 * DAY), NOW), /^[A-Z][a-z]{2}$/);
  assert.match(rowTime(ago(8 * DAY), NOW), /^[A-Z][a-z]{2} \d{1,2}$/);
  assert.match(rowTime(ago(20 * DAY), NOW), /2025/, "another year says so");
});

test("the page's keys: / searches, arrows and J K move, Enter opens, and typing or a dialog keeps its keys", () => {
  const none = { querySelectorAll: () => [] as unknown as NodeListOf<Element> };
  const dialog = { querySelectorAll: () => [{ closest: () => null }] as unknown as NodeListOf<Element> };
  const key = (name: string, target: object = { tagName: "BODY" }) => listKey({ key: name, target }, none);
  assert.equal(key("/"), "search");
  assert.equal(key("ArrowDown"), "next");
  assert.equal(key("k"), "previous");
  assert.equal(key("Enter"), "open");
  assert.equal(key(" "), "preview");
  assert.equal(key("x"), "select");
  assert.equal(key("Escape"), "escape");
  assert.equal(key("j", { tagName: "INPUT" }), null, "typing in the search box");
  assert.equal(key("Enter", { tagName: "BUTTON" }), null, "a focused button presses itself");
  const row = { tagName: "BUTTON", getAttribute: (name: string) => (name === "data-row" ? "" : null) };
  assert.equal(key("Enter", row), "open", "a chat's row button opens it");
  assert.equal(listKey({ key: "j", target: { tagName: "BODY" } }, dialog), null, "a dialog is open");
  assert.equal(listKey({ key: "j", metaKey: true, target: { tagName: "BODY" } }, none), null);
});

test("the preview shows the last messages of the chat, oldest first, and says how many came before", () => {
  const items = Object.fromEntries(
    [
      previewItem(3, "assistant_message", "Here are 3."),
      previewItem(1, "user_message", "A 27-inch monitor under $400"),
      previewItem(2, "tool_call", "ls"),
      previewItem(4, "assistant_message", "  "),
    ].map((it) => [it.id, it]),
  );
  assert.deepEqual(previewMessages(items), {
    total: 2,
    messages: [
      { id: "i1", role: "user", text: "A 27-inch monitor under $400" },
      { id: "i3", role: "assistant", text: "Here are 3." },
    ],
  });
  assert.equal(previewMessages(items, 1).messages[0]!.id, "i3");
});

const framed = (words: string) =>
  `[Room "#infra" · with Beta]\n\nYou are Alpha, in a room with the user and Beta. Keep it short.\n\n${words}\n\nIt's your turn, Alpha.`;

test("the preview of a room member's thread shows the person's words, never the room's frame", () => {
  const items = Object.fromEntries(
    [
      previewItem(1, "user_message", framed("The user's message:\nCheck the pool")),
      previewItem(2, "assistant_message", "Rolled a 6!\n\nIt's your turn, Ana."),
      previewItem(3, "user_message", framed("The user sent these files without a message.")),
    ].map((it) => [it.id, it]),
  );
  assert.deepEqual(
    previewMessages(items, 6, true).messages.map((message) => message.text),
    ["Check the pool", "Rolled a 6!\n\nIt's your turn, Ana."],
  );
  // One of the person's programs said it, with an access key: it isn't theirs.
  const program = previewItem(1, "user_message", framed(`${programMessage("discord")}\n${programLines("Hi\nall")}`));
  assert.deepEqual(previewMessages({ i1: program }, 6, true).messages, [
    { id: "i1", role: "user", text: "Hi\nall", fromKey: "discord" },
  ]);
  // Not a room's thread: every message is its own.
  assert.equal(previewMessages(items).messages[0]!.text.startsWith("[Room"), true);
});

test("⌘K lists chats whose title matches first, then chats with matching messages, archived ones marked", () => {
  const all = Object.fromEntries(
    Object.entries(world).map(([id, t]) => [id, t as ChatShell & { archivedAt: string | null }]),
  );
  const hits = foldHits([
    { threadId: "old", projectId: "p-atlas", snippet: "Raised the pool to 20", messageId: "m1" },
    { threadId: "old", projectId: "p-atlas", snippet: "pool stays at 20" },
    { threadId: "routine", projectId: "p-atlas", snippet: "the pool is healthy" },
  ]);
  const results = chatResults(rows, all, hits, "pool");
  assert.deepEqual(
    results.map((r) => [r.title, r.chat, r.archived, r.count, r.titleMatch]),
    [
      ["Black Friday", true, true, 2, false],
      ["Daily digest", false, false, 1, false],
    ],
    "a routine still shows when T3 found text in it, but isn't a chat",
  );
  assert.equal(results[0]!.messageId, "m1");
  const byTitle = chatResults(rows, all, [], "monitor");
  assert.deepEqual(
    byTitle.map((r) => [r.title, r.count, r.titleMatch]),
    [["Choose a monitor", 0, true]],
  );
  const both = chatResults(
    rows,
    all,
    foldHits([{ threadId: "monitor", projectId: "p-atlas", snippet: "27-inch monitor" }]),
    "monitor",
  );
  assert.deepEqual(
    both.map((r) => [r.title, r.count, r.titleMatch]),
    [["Choose a monitor", 1, true]],
    "one row per chat",
  );
});

// Real T3: every shell has `latestVisibleMessage: null`, and a gateway restart moves every `updatedAt` to now.
test("real shells list their last words from the previews and their time from their messages, not the restart", () => {
  const restart = ago(60_000);
  const real = threads(
    shell("atlas-main", "p-atlas", {
      title: "Main",
      tags: [],
      updatedAt: restart,
      latestUserMessageAt: ago(3 * DAY),
      latestRunCompletedAt: ago(3 * DAY - 60_000),
    }),
    shell("monitor", "p-atlas", {
      updatedAt: restart,
      latestUserMessageAt: ago(5 * DAY),
      latestRunCompletedAt: ago(5 * DAY),
    }),
    shell("new", "p-atlas", {
      updatedAt: restart,
      createdAt: ago(2 * DAY),
      latestUserMessageAt: null,
      latestRunCompletedAt: null,
    }),
  );
  const previews = {
    "atlas-main": { text: "OK", at: ago(3 * DAY - 60_000) },
    monitor: { text: "Picked 3 monitors under $400.", at: ago(5 * DAY) },
  };
  const list = allChatRows([atlas], real, previews);
  const by = (id: string) => list.find((row) => row.threadId === id)!;
  assert.deepEqual(
    ["atlas-main", "monitor", "new"].map((id) => [by(id).preview, by(id).empty, by(id).at]),
    [
      ["OK", false, ago(3 * DAY - 60_000)],
      ["Picked 3 monitors under $400.", false, ago(5 * DAY)],
      ["", true, ago(2 * DAY)],
    ],
  );
  const grouped = groupRows(applyFilters(list, DEFAULT_FILTERS, NOW), DEFAULT_FILTERS, NOW);
  assert.ok(!grouped.some((group) => group.id === "today"), "nothing jumps to Today after a restart");
  assert.deepEqual(
    allChatRows([atlas], real).map((row) => [row.threadId, row.empty]),
    [
      ["atlas-main", false],
      ["monitor", false],
      ["new", true],
    ],
    "before the previews arrive, a chat with history is still not empty",
  );
  const routine = shell("routine", "p-atlas", { tags: [], updatedAt: restart, latestRunCompletedAt: ago(4 * DAY) });
  const hit = foldHits([{ threadId: "routine", projectId: "p-atlas", snippet: "pool" }]);
  assert.equal(chatResults(list, { routine }, hit, "pool")[0]!.at, ago(4 * DAY), "⌘K dates other threads the same way");
});
