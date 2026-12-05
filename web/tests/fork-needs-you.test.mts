// fork: the Needs you list (what is waiting, grouped and filtered) and the page's keys.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { buildOnce, entryChunk } from "./support.mts";
import {
  addChatRoots,
  FAILED_WINDOW,
  filterNeeds,
  groupNeeds,
  keepSelection,
  needsCounts,
  needsItems,
  needsKey,
  needsOrder,
  requestInfo,
  stepSelection,
  type KeyLike,
} from "../src/lib/fork/needsYou.ts";
import { CHAT_TAG } from "../src/lib/fork/chats.ts";
import type { Bot, TurnItem } from "../src/lib/types.ts";
import type { WorkRow } from "../src/lib/workOverview.ts";

const NOW = Date.parse("2026-01-10T15:00:00.000Z");
const bot = (slug: string, extra: Partial<Bot> = {}) =>
  ({ slug, name: slug, projectId: `p-${slug}`, mainThreadId: `${slug}-main`, ...extra }) as Bot;
const atlas = bot("atlas");
const dev = bot("dev");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const needs = (id: string, at: string, over: Partial<Extract<WorkRow, { group: "needs" }>> = {}): WorkRow => ({
  id,
  title: id,
  bot: atlas,
  inApp: true,
  group: "needs",
  status: "Needs you",
  request: { kind: "inline", id: `req-${id}` },
  at,
  ...over,
});
const done = (id: string, status: "Completed" | "Failed" | "Cancelled", at: string): WorkRow => ({
  id,
  title: id,
  bot: dev,
  inApp: true,
  group: "done",
  status,
  at,
});
const working = (id: string): WorkRow => ({
  id,
  title: id,
  bot: dev,
  inApp: true,
  group: "working",
  status: "Working",
  at: null,
});
const shell = (kind: string | null, archivedAt: string | null = null) => ({
  pendingRuntimeRequest: kind ? { id: "r", kind, blocking: true } : null,
  archivedAt,
});

test("approvals, questions and recent failures are what needs you; working and completed are not", () => {
  const rows = [
    needs("run", ago(2 * MIN)),
    needs("which", ago(HOUR)),
    needs("sign-in", ago(2 * HOUR)),
    done("failed-new", "Failed", ago(3 * HOUR)),
    done("failed-old", "Failed", ago(FAILED_WINDOW + MIN)),
    done("failed-archived", "Failed", ago(MIN)),
    done("fine", "Completed", ago(MIN)),
    done("stopped", "Cancelled", ago(MIN)),
    working("busy"),
  ];
  const threads = {
    run: shell("command"),
    which: shell("user_input"),
    "sign-in": shell("auth_refresh"),
    "failed-archived": shell(null, ago(MIN)),
  };
  const items = needsItems(rows, threads, NOW);
  assert.deepEqual(
    items.map((item) => [item.id, item.kind]),
    [
      ["run", "approval"],
      ["which", "question"],
      ["sign-in", "question"],
      ["failed-new", "failed"],
    ],
  );
  assert.deepEqual(needsCounts(items), { all: 4, approval: 1, question: 2, failed: 1 });
});

test("a request on a linked machine is a question without a request to answer here", () => {
  const [item] = needsItems([needs("far", ago(MIN), { request: { kind: "linked" }, inApp: false })], {}, NOW);
  assert.equal(item.kind, "question");
  assert.equal(item.requestId, null);
  assert.equal(item.inApp, false);
});

test("newest first, ties broken by id", () => {
  const same = ago(MIN);
  const items = needsItems(
    [needs("b", same), needs("a", same), needs("old", ago(DAY)), needs("new", ago(1_000))],
    {},
    NOW,
  );
  assert.deepEqual(
    items.map((item) => item.id),
    ["new", "a", "b", "old"],
  );
});

test("filters keep one kind; All keeps everything", () => {
  const items = needsItems(
    [needs("a", ago(MIN)), needs("q", ago(2 * MIN)), done("f", "Failed", ago(3 * MIN))],
    { a: shell("command"), q: shell("user_input") },
    NOW,
  );
  assert.deepEqual(
    filterNeeds(items, "approval").map((item) => item.id),
    ["a"],
  );
  assert.deepEqual(
    filterNeeds(items, "question").map((item) => item.id),
    ["q"],
  );
  assert.deepEqual(
    filterNeeds(items, "failed").map((item) => item.id),
    ["f"],
  );
  assert.equal(filterNeeds(items, "all").length, 3);
});

test("Today comes before Earlier and empty groups are dropped", () => {
  const items = needsItems([needs("recent", ago(HOUR)), needs("last-week", ago(3 * DAY))], {}, NOW);
  const groups = groupNeeds(items, NOW);
  assert.deepEqual(
    groups.map((group) => [group.id, group.items.map((item) => item.id)]),
    [
      ["today", ["recent"]],
      ["earlier", ["last-week"]],
    ],
  );
  assert.deepEqual(
    groupNeeds(items.slice(1), NOW).map((group) => group.id),
    ["earlier"],
  );
  assert.deepEqual(groupNeeds([], NOW), []);
});

test("selection stays on the same item, or moves to the one that took its place", () => {
  const items = needsItems([needs("a", ago(MIN)), needs("b", ago(2 * MIN)), needs("c", ago(3 * MIN))], {}, NOW);
  assert.equal(keepSelection(items, items, "b"), "b");
  assert.equal(
    keepSelection(
      items.filter((item) => item.id !== "b"),
      items,
      "b",
    ),
    "c",
    "the next one slides up",
  );
  assert.equal(
    keepSelection(
      items.filter((item) => item.id !== "c"),
      items,
      "c",
    ),
    "b",
    "the last one falls back to the new last",
  );
  assert.equal(keepSelection(items, [], null), "a", "nothing selected: the first");
  assert.equal(keepSelection([], items, "a"), null);
});

test("J and K step through the list and stop at either end", () => {
  const order = needsOrder(
    groupNeeds(needsItems([needs("a", ago(MIN)), needs("b", ago(2 * MIN)), needs("c", ago(3 * MIN))], {}, NOW), NOW),
  );
  assert.equal(stepSelection(order, "a", "next"), "b");
  assert.equal(stepSelection(order, "b", "next"), "c");
  assert.equal(stepSelection(order, "c", "next"), "c");
  assert.equal(stepSelection(order, "b", "previous"), "a");
  assert.equal(stepSelection(order, "a", "previous"), "a");
  assert.equal(stepSelection(order, null, "next"), "a");
  assert.equal(stepSelection(order, null, "previous"), "c");
  assert.equal(stepSelection([], "a", "next"), null);
});

const key = (name: string, extra: Partial<KeyLike> = {}): KeyLike => ({ key: name, ...extra });
const target = (tagName: string, extra: Record<string, unknown> = {}) => ({ tagName, ...extra });

test("J, K, Enter and Escape mean next, previous, open and back", () => {
  assert.equal(needsKey(key("j")), "next");
  assert.equal(needsKey(key("J")), "next");
  assert.equal(needsKey(key("k")), "previous");
  assert.equal(needsKey(key("Enter")), "open");
  assert.equal(needsKey(key("Escape")), "back");
  assert.equal(needsKey(key("x")), null);
  assert.equal(needsKey(key("j", { target: target("BODY") })), "next");
});

test("keys do nothing while typing", () => {
  for (const tagName of ["INPUT", "TEXTAREA", "SELECT"]) {
    for (const name of ["j", "k", "Enter", "Escape"])
      assert.equal(needsKey(key(name, { target: target(tagName) })), null, `${tagName} ${name}`);
  }
  assert.equal(needsKey(key("j", { target: target("DIV", { isContentEditable: true }) })), null);
});

test("keys do nothing with a modifier or after another handler took them", () => {
  assert.equal(needsKey(key("j", { metaKey: true })), null);
  assert.equal(needsKey(key("j", { ctrlKey: true })), null);
  assert.equal(needsKey(key("k", { altKey: true })), null);
  assert.equal(needsKey(key("Escape", { defaultPrevented: true })), null);
});

test("Enter on a button or link activates it; on a list row it opens", () => {
  assert.equal(needsKey(key("Enter", { target: target("BUTTON") })), null);
  assert.equal(needsKey(key("Enter", { target: target("A") })), null);
  assert.equal(
    needsKey(
      key("Enter", { target: target("DIV", { getAttribute: (name: string) => (name === "role" ? "button" : null) }) }),
    ),
    null,
  );
  assert.equal(
    needsKey(
      key("Enter", {
        target: target("BUTTON", { getAttribute: (name: string) => (name === "role" ? "option" : null) }),
      }),
    ),
    "open",
  );
  assert.equal(needsKey(key("j", { target: target("BUTTON") })), "next", "J and K still move from a focused button");
});

const item = (type: string, extra: Record<string, unknown>): TurnItem =>
  ({
    id: `i-${type}`,
    threadId: "t",
    runId: null,
    ordinal: 1,
    status: "waiting",
    title: null,
    type,
    startedAt: null,
    completedAt: null,
    updatedAt: "",
    parentItemId: null,
    ...extra,
  }) as TurnItem;

test("a request reads as a title and a detail from the thread's items", () => {
  const items = {
    a: item("approval_request", {
      requestId: "req-1",
      requestKind: "command",
      title: "Run a command on prod",
      prompt: "\ngit revert a3f9c21\n&& deploy",
    }),
    q: item("user_input_request", {
      requestId: "req-2",
      questions: [
        {
          id: "q1",
          question: "Which session library?",
          options: [{ label: "iron-session" }, { label: "lucia" }, { label: "auth.js" }, { label: "custom" }],
        },
      ],
    }),
  };
  assert.deepEqual(requestInfo(items, "req-1"), { title: "Run a command on prod", detail: "git revert a3f9c21" });
  assert.deepEqual(requestInfo(items, "req-2"), {
    title: "Which session library?",
    detail: "4 options · iron-session, lucia, auth.js…",
  });
  assert.equal(requestInfo(items, "req-3"), undefined);
  assert.equal(requestInfo(undefined, "req-1"), undefined);
  assert.equal(requestInfo(items, null), undefined);
  assert.equal(
    requestInfo({ x: item("approval_request", { requestId: "r", requestKind: "file-change" }) }, "r")?.title,
    "Change files",
  );
});

test("a chat's approval reaches Needs you: chats are work roots of their bot", () => {
  const threads = {
    "atlas-main": {
      id: "atlas-main",
      projectId: "p-atlas",
      tags: [],
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "atlas-main" },
    },
    chat: {
      id: "chat",
      projectId: "p-atlas",
      tags: [CHAT_TAG],
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "chat" },
    },
    stray: {
      id: "stray",
      projectId: "p-atlas",
      tags: [],
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "stray" },
    },
  } as never;
  const roots = addChatRoots(new Map([["atlas-main", atlas]]), [atlas, dev], threads);
  assert.equal(roots.get("chat"), atlas);
  assert.equal(roots.has("stray"), false, "only tagged chats");
  assert.equal(roots.get("atlas-main"), atlas);
});

// Navigation reads app types, so it is bundled the way the other tests do rather than imported as source.
const navigationFile = fileURLToPath(new URL("../src/lib/navigation.ts", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "fork-navigation-test",
      resolveId: (id) => (id.endsWith("virtual:fork-navigation") ? "\0fork-navigation" : undefined),
      load: (id) => (id === "\0fork-navigation" ? `export * from ${JSON.stringify(navigationFile)};` : undefined),
    },
  ],
  build: { ssr: "virtual:fork-navigation", write: false },
  ssr: { noExternal: true },
});
const entry = entryChunk(bundle);
assert.ok(entry);
const { navigationFor, navigationUrl, readNavigation, restoreNavigation } = await import(
  `data:text/javascript;base64,${Buffer.from(entry.code).toString("base64")}`
);

test("the page has its own route: it is saved in history, in the address and restored from either", () => {
  const state = {
    selected: "atlas",
    selectedThreadId: null,
    exchangeBotSlug: null,
    detailsOpen: false,
    dialog: null,
    page: "needs",
  };
  const route = navigationFor(state, false);
  assert.deepEqual(route, { view: "needs" });
  assert.equal(navigationUrl(route, "/"), "/?page=needs");
  assert.deepEqual(readNavigation({ view: "needs" }), route);
  assert.equal(restoreNavigation(route, {}).page, "needs");
});
