// fork: what the All chats list shows: whose chats, which filters keep them, how they group, what a search finds and
// what each bulk action does to a selection.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  allChatRows,
  applyFilters,
  bulkPlan,
  bulkSummary,
  DEFAULT_FILTERS,
  freezeLayout,
  groupRows,
  isFiltered,
  rangeBetween,
  rowTime,
  runBulk,
  searchRows,
  stepCursor,
  subtitle,
  type AllChatRow,
  type ChatShell,
} from "../src/lib/fork/allChats.ts";
import { foldHits } from "../src/lib/fork/chatSearch.ts";
import { CHAT_TAG } from "../src/lib/fork/chats.ts";
import type { Bot } from "../src/lib/types.ts";

const NOW = Date.parse("2026-01-10T15:00:00.000Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const bot = (slug: string, extra: Partial<Bot> = {}) =>
  ({ slug, name: slug[0]!.toUpperCase() + slug.slice(1), projectId: `p-${slug}`, mainThreadId: `${slug}-main`, ...extra }) as Bot;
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
  shell("login", "p-dev", { title: "Login refactor", updatedAt: ago(3 * DAY), pendingRuntimeRequest: { id: "r", kind: "command", blocking: true } }),
  // Not chats: a routine, a side chat, a subagent of the main conversation and an untagged thread.
  shell("routine", "p-atlas", { title: "Daily digest", tags: [] }),
  shell("side", "p-atlas", { title: "Side", lineage: { parentThreadId: "monitor", relationshipToParent: "side", rootThreadId: "monitor", sideChat: true } }),
  shell("sub", "p-dev", { title: "Subagent", lineage: { parentThreadId: "dev-main", relationshipToParent: "subagent", rootThreadId: "dev-main" } }),
);
const rows = allChatRows([atlas, dev], world);
const titles = (list: readonly AllChatRow[]) => list.map((row) => row.title);

test("every bot's main conversation and chats are listed; routines, side chats and subagents are not", () => {
  assert.deepEqual(
    rows.map((row) => `${row.slug}:${row.threadId}`).toSorted(),
    ["atlas:atlas-main", "atlas:monitor", "atlas:old", "atlas:vps", "dev:dev-main", "dev:login"],
  );
});

test("a row says what the chat is doing: running, waiting on an approval, nothing", () => {
  const by = (id: string) => rows.find((row) => row.threadId === id)!;
  assert.equal(by("vps").state, "running");
  assert.equal(by("login").state, "approval");
  assert.equal(by("monitor").state, null);
  assert.equal(by("monitor").empty, true, "no message yet");
});

test("the default filters show open chats, newest first", () => {
  assert.equal(isFiltered(DEFAULT_FILTERS), false);
  const open = applyFilters(rows, DEFAULT_FILTERS, NOW);
  assert.deepEqual(titles(open), ["Main", "Main", "Choose a monitor", "Compare VPS providers", "Login refactor"]);
});

test("filters narrow by bot, by state, by period and sort by title", () => {
  const only = (filters: Partial<typeof DEFAULT_FILTERS>) => applyFilters(rows, { ...DEFAULT_FILTERS, ...filters }, NOW);
  assert.deepEqual(only({ bots: ["dev"] }).map((row) => row.slug), ["dev", "dev"]);
  assert.deepEqual(titles(only({ state: "archived" })), ["Black Friday"]);
  assert.equal(only({ state: "all" }).length, 6);
  assert.deepEqual(titles(only({ period: "today" })), ["Main", "Main", "Choose a monitor"], "the last day's activity");
  assert.deepEqual(titles(only({ state: "all", sort: "title" })), ["Black Friday", "Choose a monitor", "Compare VPS providers", "Login refactor", "Main", "Main"]);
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
  const archived = groupRows(applyFilters(rows, { ...DEFAULT_FILTERS, state: "archived" }, NOW), { ...DEFAULT_FILTERS, state: "archived" }, NOW);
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
  assert.deepEqual(found.map((item) => [item.row.threadId, item.count, item.titleMatch]), [["login", 2, false]]);
  assert.deepEqual(found[0]!.snippets, ["Which session library?", "session cookies"]);
  const byTitle = searchRows(all, "monitor", []);
  assert.deepEqual(byTitle.map((item) => [item.row.threadId, item.titleMatch, item.count]), [["monitor", true, 0]]);
  assert.deepEqual(searchRows(all, "kubernetes", []), []);
});

test("the subtitle counts chats, or says how many results a search found", () => {
  assert.equal(subtitle(rows, null), "5 chats across 2 bots · 1 archived");
  assert.equal(subtitle(rows, { query: "pool", results: 7, chats: 4, archived: true }), "7 results in 4 chats · archived included");
  assert.equal(subtitle(rows, { query: "pool", results: 1, chats: 1, archived: false }), "1 result in 1 chat · archived not searched");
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
  const by = (...ids: string[]) => ids.map((id) => rows.find((row) => row.threadId === id)!);
  const plan = bulkPlan(by("atlas-main", "monitor", "vps", "old"));
  assert.deepEqual(plan.archive.map((row) => row.threadId), ["monitor", "vps"]);
  assert.deepEqual(plan.reopen.map((row) => row.threadId), ["old"]);
  assert.deepEqual(plan.remove.map((row) => row.threadId), ["old"]);
  assert.equal(plan.unpin, false);
  assert.equal(bulkPlan([{ ...by("monitor")[0]!, pinned: true }]).unpin, true, "everything pinned: the action unpins");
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
  assert.equal(bulkSummary(verb, 2, { done: [], failed: [{ threadId: "a", message: "x" }, { threadId: "b", message: "x" }] }), "Couldn't archive 2 chats");
});

test("while the pointer is over the list a new reply updates its row but doesn't move it", () => {
  const open = applyFilters(rows, DEFAULT_FILTERS, NOW);
  const before = groupRows(open, DEFAULT_FILTERS, NOW);
  // The Login refactor chat gets a reply now, and a brand new chat appears.
  const fresh = open.map((row) => (row.threadId === "login" ? { ...row, at: ago(1000), preview: "Which session library?" } : row));
  const added: AllChatRow = { ...fresh[0]!, threadId: "new", title: "New chat" };
  const frozen = freezeLayout(before, [...fresh, added]);
  assert.deepEqual(frozen.map((group) => [group.label, titles(group.rows)]), before.map((group) => [group.label, titles(group.rows)]));
  assert.equal(frozen.flatMap((group) => group.rows).find((row) => row.threadId === "login")!.preview, "Which session library?", "its text is current");
  assert.ok(!frozen.flatMap((group) => group.rows).some((row) => row.threadId === "new"), "a new chat waits for the pointer to leave");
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
