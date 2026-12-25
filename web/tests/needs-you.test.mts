// The Needs you list (what is waiting, grouped and filtered) and the page's keys.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { Window } from "happy-dom";
import { mock, test } from "node:test";
import { buildOnce, entryChunk } from "./support.mts";
import {
  addChatRoots,
  addNeedsRoots,
  addRoomRoots,
  createFamilyLoader,
  FAILED_WINDOW,
  filterNeeds,
  groupNeeds,
  keepSelection,
  keyHints,
  needsCounts,
  needsItems,
  needsKey,
  needsOrder,
  requestInfo,
  requestKindOf,
  stepSelection,
  waitingKind,
  workFacts,
  type KeyLike,
} from "../src/lib/kinbot/needsYou.ts";
import { lastBotMessage, replyDeclines, replyInstead, requestWaiting } from "../src/lib/kinbot/needsDetail.ts";
import { CHAT_TAG } from "../src/lib/kinbot/chats.ts";
import { hasOpenOverlay } from "../src/lib/kinbot/overlayExit.ts";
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
/** A row as the Work overview builds it: with what its own shell said. */
const fromShell = (row: WorkRow, thread: ReturnType<typeof shell> | undefined): WorkRow => ({
  ...row,
  ...workFacts(thread as never),
});

test("approvals, questions and recent failures are what needs you; working and completed are not", () => {
  const rows = [
    fromShell(needs("run", ago(2 * MIN)), shell("command")),
    fromShell(needs("which", ago(HOUR)), shell("user_input")),
    fromShell(needs("sign-in", ago(2 * HOUR)), shell("auth_refresh")),
    fromShell(done("failed-new", "Failed", ago(3 * HOUR)), shell(null)),
    done("failed-old", "Failed", ago(FAILED_WINDOW + MIN)),
    fromShell(done("failed-archived", "Failed", ago(MIN)), shell(null, ago(MIN))),
    done("fine", "Completed", ago(MIN)),
    done("stopped", "Cancelled", ago(MIN)),
    working("busy"),
  ];
  const items = needsItems(rows, NOW);
  assert.deepEqual(
    items.map((item) => [item.id, item.kind]),
    [
      ["run", "approval"],
      ["which", "question"],
      ["sign-in", "question"],
      ["failed-new", "failed"],
    ],
  );
  assert.deepEqual(needsCounts(items), { all: 4, approval: 1, question: 2, failed: 1, stuck: 0, missed: 0 });
});

test("a request on another machine is classified by the shell that produced the row, not the local store", () => {
  // Not in the local store at all: only the row knows what the remote shell said.
  const remote = fromShell(needs("remote-run", ago(MIN), { inApp: true }), shell("file-change"));
  const remoteAsk = fromShell(needs("remote-ask", ago(2 * MIN)), shell("user_input"));
  const remoteArchived = fromShell(done("remote-old", "Failed", ago(MIN)), shell(null, ago(MIN)));
  const items = needsItems([remote, remoteAsk, remoteArchived], NOW);
  assert.deepEqual(
    items.map((item) => [item.id, item.kind]),
    [
      ["remote-run", "approval"],
      ["remote-ask", "question"],
    ],
  );
  assert.deepEqual(workFacts(shell("command") as never), {
    requestKind: "approval",
    archived: false,
    waitsOnBot: false,
  });
  assert.deepEqual(workFacts(undefined), { requestKind: "question", archived: false, waitsOnBot: false });
});

test("a request on a linked machine is a question without a request to answer here", () => {
  const [item] = needsItems([needs("far", ago(MIN), { request: { kind: "linked" }, inApp: false })], NOW);
  assert.equal(item.kind, "question");
  assert.equal(item.requestId, null);
  assert.equal(item.inApp, false);
});

test("newest first, ties broken by id", () => {
  const same = ago(MIN);
  const items = needsItems([needs("b", same), needs("a", same), needs("old", ago(DAY)), needs("new", ago(1_000))], NOW);
  assert.deepEqual(
    items.map((item) => item.id),
    ["new", "a", "b", "old"],
  );
});

test("filters keep one kind; All keeps everything", () => {
  const items = needsItems(
    [
      fromShell(needs("a", ago(MIN)), shell("command")),
      fromShell(needs("q", ago(2 * MIN)), shell("user_input")),
      done("f", "Failed", ago(3 * MIN)),
    ],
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
  const items = needsItems([needs("recent", ago(HOUR)), needs("last-week", ago(3 * DAY))], NOW);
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
  const items = needsItems([needs("a", ago(MIN)), needs("b", ago(2 * MIN)), needs("c", ago(3 * MIN))], NOW);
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
    groupNeeds(needsItems([needs("a", ago(MIN)), needs("b", ago(2 * MIN)), needs("c", ago(3 * MIN))], NOW), NOW),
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

test("keys do nothing while a dialog, popover or menu is open", () => {
  for (const name of ["j", "J", "k", "K", "Enter", "Escape"])
    assert.equal(needsKey(key(name), { overlayOpen: true }), null, name);
  assert.equal(needsKey(key("j"), { overlayOpen: false }), "next");
});

const page = (html: string) => {
  const window = new Window();
  window.document.body.innerHTML = html;
  return window.document as unknown as Document;
};

test("an open modal, dialog, popover or menu is found; the page's own list is not", () => {
  assert.equal(hasOpenOverlay(page('<div role="listbox"></div><button>Needs you</button>')), false);
  assert.equal(hasOpenOverlay(page("<div data-bot-modal></div>")), true);
  assert.equal(hasOpenOverlay(page('<div role="dialog" aria-label="Update to v1.2"></div>')), true, "a popover dialog");
  assert.equal(hasOpenOverlay(page('<div role="alertdialog"></div>')), true);
  assert.equal(hasOpenOverlay(page('<div aria-modal="true"></div>')), true);
  assert.equal(hasOpenOverlay(page('<div role="menu"></div>')), true);
  // A ghost (lib/kinbot/overlayExit.ts) is a closed overlay fading out: the keys are the page's again at once.
  assert.equal(hasOpenOverlay(page('<div role="menu" data-exiting="popover"></div>')), false, "a menu leaving");
  assert.equal(
    hasOpenOverlay(page('<div data-exiting="backdrop"><div data-bot-modal role="dialog"></div></div>')),
    false,
    "a dialog leaving",
  );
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
  // The page focuses its list when it opens, so Enter doesn't press the sidebar button that opened it again.
  assert.equal(
    needsKey(
      key("Enter", { target: target("DIV", { getAttribute: (name: string) => (name === "role" ? "listbox" : null) }) }),
    ),
    "open",
  );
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

const shellOf = (id: string, projectId: string, tags: string[] = []) => ({
  id,
  projectId,
  tags,
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
});

test("a chat's approval reaches Needs you: chats are work roots of their bot", () => {
  const threads = {
    "atlas-main": shellOf("atlas-main", "p-atlas"),
    chat: shellOf("chat", "p-atlas", [CHAT_TAG]),
    "dev-chat": shellOf("dev-chat", "p-dev", [CHAT_TAG]),
    stray: shellOf("stray", "p-atlas"),
    elsewhere: shellOf("elsewhere", "p-none", [CHAT_TAG]),
  } as never;
  const roots = addChatRoots(new Map([["atlas-main", atlas]]), [atlas, dev], threads);
  assert.equal(roots.get("chat"), atlas);
  assert.equal(roots.get("dev-chat"), dev, "each chat goes to the bot whose project it is in");
  assert.equal(roots.has("stray"), false, "only tagged chats");
  assert.equal(roots.has("elsewhere"), false, "no bot owns that project");
  assert.equal(roots.get("atlas-main"), atlas);
});

test("a room member's approval reaches Needs you: its thread is a work root of the member's bot", () => {
  const rooms = [
    {
      members: [
        { slug: "atlas", threadId: "room-atlas" },
        { slug: "dev", threadId: "room-dev" },
        { slug: "atlas", threadId: null },
        { slug: "ghost", threadId: "room-ghost" },
        { slug: "dev", threadId: "former-dev", removed: true },
      ],
    },
  ];
  const roots = addRoomRoots(new Map(), [atlas, dev], rooms);
  assert.deepEqual(
    [...roots].map(([id, owner]) => [id, owner.slug]),
    [
      ["room-atlas", "atlas"],
      ["room-dev", "dev"],
    ],
  );
  const rows = [fromShell(needs("room-atlas", ago(MIN), { bot: roots.get("room-atlas")! }), shell("command"))];
  assert.deepEqual(
    needsItems(rows, NOW).map((entry) => [entry.id, entry.bot.slug, entry.kind]),
    [["room-atlas", "atlas", "approval"]],
  );
  const all = addNeedsRoots(new Map(), [atlas, dev], { chat: shellOf("chat", "p-atlas", [CHAT_TAG]) } as never, rooms);
  assert.deepEqual([...all.keys()].toSorted(), ["chat", "room-atlas", "room-dev"]);
});

test("an approval inside a room's discussion reaches Needs you: the channel list nests each discussion's threads", () => {
  const rooms = [
    {
      members: [{ slug: "atlas", threadId: "channel-atlas" }],
      discussions: [
        {
          members: [
            { slug: "atlas", threadId: "disc-atlas" },
            { slug: "dev", threadId: "disc-dev" },
            { slug: "dev", threadId: null },
            { slug: "ghost", threadId: "disc-ghost" },
          ],
        },
        { members: [{ slug: "atlas", threadId: "channel-atlas" }] },
      ],
    },
  ];
  const roots = addRoomRoots(new Map(), [atlas, dev], rooms);
  assert.deepEqual(
    [...roots].map(([id, owner]) => [id, owner.slug]),
    [
      ["channel-atlas", "atlas"],
      ["disc-atlas", "atlas"],
      ["disc-dev", "dev"],
    ],
    "a discussion thread belongs to its bot; a thread listed twice and a bot nobody owns are left out",
  );
  const rows = [fromShell(needs("disc-dev", ago(MIN), { bot: roots.get("disc-dev")! }), shell("command"))];
  assert.deepEqual(
    needsItems(rows, NOW).map((entry) => [entry.id, entry.bot.slug, entry.kind]),
    [["disc-dev", "dev", "approval"]],
  );
  assert.deepEqual(
    [...addRoomRoots(new Map(), [atlas], [{ members: [{ slug: "atlas", threadId: "x" }] }]).keys()],
    ["x"],
    "a list from before discussions has no `discussions` and still works",
  );
});

/** What is under way ends, then the retries due by now run, once each: by a clock moved by hand. */
const settle = async () => {
  await new Promise((resolve) => setImmediate(resolve));
  mock.timers.tick(5);
  await new Promise((resolve) => setImmediate(resolve));
};
/** Only what the fetches of a family wait for is on that clock. */
const onHand = (work: () => Promise<void>) => async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    await work();
  } finally {
    mock.timers.reset();
  }
};

test(
  "a root's family is fetched until it arrives, then not again; a reconnect fetches them all again",
  onHand(async () => {
    const fetched: string[] = [];
    const failing = new Set<string>();
    let wanted = ["a", "b"];
    const loader = createFamilyLoader({
      load: async (id) => (fetched.push(id), !failing.has(id)),
      retry: () => loader.sync(wanted),
      delay: () => 1,
    });
    failing.add("b");
    loader.sync(wanted);
    await settle();
    assert.deepEqual(fetched.toSorted(), ["a", "b", "b"], "b failed and was tried again by itself");
    fetched.length = 0;
    failing.clear();
    await settle();
    assert.deepEqual(fetched, ["b"], "retries go on until it works");
    fetched.length = 0;
    wanted = ["a", "b", "c"];
    loader.sync(wanted);
    await settle();
    assert.deepEqual(fetched, ["c"], "one root added: only that one");
    fetched.length = 0;
    loader.sync(["b", "c"]);
    loader.sync(wanted);
    await settle();
    assert.deepEqual(fetched, ["a"], "a root that left and came back is fetched again");
    fetched.length = 0;
    loader.reset();
    loader.sync(wanted);
    await settle();
    assert.deepEqual(fetched.toSorted(), ["a", "b", "c"], "after a reconnect");
    loader.stop();
  }),
);

test(
  "a failed root is not marked loaded, and a family fetch that is still running isn't started twice",
  onHand(async () => {
    let release!: (ok: boolean) => void;
    const calls: string[] = [];
    const loader = createFamilyLoader({
      load: (id) => (calls.push(id), new Promise<boolean>((resolve) => (release = resolve))),
      retry: () => loader.sync(["a"]),
      delay: () => 1,
    });
    loader.sync(["a"]);
    loader.sync(["a"]);
    assert.deepEqual(calls, ["a"]);
    release(false);
    await settle();
    assert.deepEqual(calls, ["a", "a"], "retried after the failure");
    release(true);
    await settle();
    loader.sync(["a"]);
    assert.deepEqual(calls, ["a", "a"], "loaded now");
    loader.stop();
  }),
);

test(
  "each root backs off on its own failures: other roots changing or succeeding never reset a failing one",
  onHand(async () => {
    const waits: number[] = [];
    let retries = 0;
    const calls: string[] = [];
    const loader = createFamilyLoader({
      load: async (id) => (calls.push(id), id !== "b"),
      retry: () => void (retries += 1),
      delay: (failures) => (waits.push(failures), 2),
    });
    loader.sync(["a", "b"]);
    await settle();
    assert.deepEqual(waits, [1], "b failed once");
    assert.equal(retries, 1);
    loader.sync(["a", "b", "c"]); // a new root arrives and succeeds; b's retry is due
    await settle();
    assert.deepEqual(waits, [1, 2], "b's second failure waits as a second failure, not as a first");
    loader.sync(["a", "b", "c", "d"]);
    await settle();
    assert.deepEqual(waits, [1, 2, 3], "and a third: d's success changed nothing about b");
    assert.deepEqual(
      calls.filter((id) => id !== "b"),
      ["a", "c", "d"],
      "the roots that loaded are not fetched again",
    );
    loader.sync(["a", "c"]);
    loader.sync(["a", "b", "c"]);
    await settle();
    assert.deepEqual(waits, [1, 2, 3, 1], "a root that left and came back starts over");
    loader.stop();
  }),
);

test(
  "a root that is waiting out its backoff is not fetched by another root's sync",
  onHand(async () => {
    const calls: string[] = [];
    let retries = 0;
    const loader = createFamilyLoader({
      load: async (id) => (calls.push(id), id !== "b"),
      retry: () => void (retries += 1),
      delay: () => 60_000,
    });
    loader.sync(["a", "b"]);
    await settle();
    loader.sync(["a", "b", "c"]);
    await settle();
    assert.deepEqual(calls, ["a", "b", "c"], "b waits for its own timer, c is fetched at once");
    assert.equal(retries, 0);
    loader.stop();
  }),
);

const linked = (kind: string | null): WorkRow => ({
  ...needs("linked", ago(MIN), { request: { kind: "linked" } }),
  requestKind: requestKindOf(kind),
});
const kindsOf = (rows: WorkRow[]) => needsItems(rows, NOW).map((entry) => entry.kind);

test("a linked approval keeps its kind; a question or an unknown kind stays a question", () => {
  assert.deepEqual(kindsOf([linked("command")]), ["approval"]);
  assert.deepEqual(kindsOf([linked("user_input")]), ["question"]);
  assert.deepEqual(kindsOf([linked(null)]), ["question"], "the other machine didn't say");
  assert.deepEqual(waitingKind(new Map()), undefined);
  assert.deepEqual(waitingKind(new Map([["r1", "user_input"]])), { kind: "user_input" });
  assert.deepEqual(
    waitingKind(
      new Map([
        ["r1", "user_input"],
        ["r2", "file-change"],
      ]),
    ),
    { kind: "file-change" },
    "an approval among the requests wins",
  );
});

// Navigation reads app types, so it is bundled the way the other tests do rather than imported as source.
const navigationFile = fileURLToPath(new URL("../src/lib/navigation.ts", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "navigation-test",
      resolveId: (id) => (id.endsWith("virtual:navigation") ? "\0navigation" : undefined),
      load: (id) => (id === "\0navigation" ? `export * from ${JSON.stringify(navigationFile)};` : undefined),
    },
  ],
  build: { ssr: "virtual:navigation", write: false },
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

test("while an approval waits here, Enter approves and Escape declines; R means reply; typing and composing keep the keys", () => {
  assert.equal(needsKey(key("Enter"), { approving: true }), "approve");
  assert.equal(needsKey(key("Escape"), { approving: true }), "decline");
  assert.equal(needsKey(key("Enter")), "open", "no approval, no change");
  assert.equal(needsKey(key("Escape")), "back");
  assert.equal(needsKey(key("r")), "reply");
  assert.equal(needsKey(key("R")), "reply");
  for (const name of ["Enter", "Escape", "r"]) {
    assert.equal(needsKey(key(name, { target: target("TEXTAREA") }), { approving: true }), null, `typing ${name}`);
    assert.equal(needsKey(key(name, { isComposing: true }), { approving: true }), null, `composing ${name}`);
    assert.equal(needsKey(key(name), { approving: true, overlayOpen: true }), null, `a menu is open ${name}`);
  }
  // Enter on a focused button still presses that button (Decline, Always for…), whatever the page claims.
  assert.equal(needsKey(key("Enter", { target: target("BUTTON") }), { approving: true }), null);
  const row = target("BUTTON", { getAttribute: (name: string) => (name === "role" ? "option" : null) });
  assert.equal(needsKey(key("Enter", { target: row }), { approving: true }), "approve", "on the list row it approves");
});

test("a held ↵ or Esc answers nothing and opens nothing: only a fresh press counts", () => {
  for (const approving of [true, false]) {
    assert.equal(needsKey(key("Enter", { repeat: true }), { approving }), null, `↵ held, approving=${approving}`);
    assert.equal(needsKey(key("Escape", { repeat: true }), { approving }), null, `Esc held, approving=${approving}`);
  }
  assert.equal(needsKey(key("j", { repeat: true })), "next", "holding J still runs down the list");
});

const hintLine = (decline: string | null) => keyHints(decline).map((hint) => `${hint.keys.join("/")} ${hint.label}`);
test("the footer claims ↵ approve and Esc in the card's own word only while an approval can take them", () => {
  assert.deepEqual(
    hintLine("Decline"),
    ["J next", "K previous", "↵ approve", "Esc decline"],
    "the footer says the word the card has",
  );
  assert.deepEqual(hintLine(null), ["J next", "K previous", "↵ open", "Esc back"]);
});

const msg = (id: string, ordinal: number, type: string, text: string) => ({ id, ordinal, type, text });
test("the bot's last message, and whether earlier ones are hidden", () => {
  const items = {
    a: msg("a", 1, "user_message", "Why is it slow?"),
    b: msg("b", 2, "assistant_message", "Looking."),
    c: msg("c", 3, "assistant_message", "Found it."),
    d: { id: "d", ordinal: 4, type: "approval_request" },
  };
  assert.deepEqual(lastBotMessage(items), { id: "c", text: "Found it.", earlierHidden: true });
  assert.deepEqual(lastBotMessage({ b: items.b }), { id: "b", text: "Looking.", earlierHidden: false });
  assert.equal(lastBotMessage({ b: items.b }, { moreHistory: true })?.earlierHidden, true, "T3 has older history");
  assert.equal(lastBotMessage({ a: items.a }), null, "the bot has said nothing yet");
  assert.equal(lastBotMessage(undefined), null, "the thread hasn't loaded");
});

test("a reply declines an approval too; for a failed run it is only a message", () => {
  assert.equal(replyDeclines("approval", "r1"), true);
  assert.equal(replyDeclines("approval", null), false);
  assert.equal(replyDeclines("failed", null), false);
});

test("a reply instead: the words go first, the request is declined only once they arrived", async () => {
  const steps: string[] = [];
  const run = (send: () => Promise<"delivered" | "queued">, declined: boolean, waiting = true) =>
    replyInstead({
      send: async () => {
        steps.push("send");
        return send();
      },
      decline: async () => {
        steps.push("decline");
        return declined;
      },
      waiting: () => waiting,
    });
  assert.equal(await run(async () => "delivered", true), "sent");
  assert.deepEqual(steps.splice(0), ["send", "decline"], "send first, then decline");
  assert.equal(
    await run(async () => Promise.reject(new Error("down")), true),
    "failed",
    "a failed send keeps the words",
  );
  assert.deepEqual(steps.splice(0), ["send"], "and declines nothing");
  assert.equal(await run(async () => "queued", true), "queued", "offline: the words wait in the outbox");
  assert.deepEqual(steps.splice(0), ["send"], "and the request waits too");
  assert.equal(
    await run(async () => "delivered", false),
    "still-waiting",
    "the decline failed: the request still waits",
  );
  assert.equal(await run(async () => "delivered", false, false), "sent", "answered elsewhere meanwhile counts as done");
  assert.equal(
    await replyInstead({ send: async () => "delivered", decline: null, waiting: () => true }),
    "sent",
    "a failed run's reply is only a message",
  );
});

test("whether a request still waits, from the thread's loaded copy", () => {
  const turn = { id: "i", type: "approval_request", requestId: "r1", status: "waiting" } as unknown as TurnItem;
  const live = { status: "pending", responseCapability: { type: "live" } };
  const data = (status: string) => ({
    items: { i: turn },
    requests: { r1: { ...live, id: "r1", status } } as never,
  });
  assert.equal(requestWaiting(data("pending"), "r1"), true);
  assert.equal(requestWaiting(data("resolved"), "r1"), false, "answered elsewhere");
  assert.equal(requestWaiting(undefined, "r1"), false, "not loaded: nothing to say");
});

test("what has no time goes last, after everything that has one, and is never first", () => {
  const at = Date.now();
  const list = [{ at: "" }, { at: new Date(at - 3 * 86_400_000).toISOString() }, { at: new Date(at).toISOString() }];
  const groups = groupNeeds(list, at);
  assert.deepEqual(
    groups.map((group) => group.id),
    ["today", "earlier", "undated"],
  );
  assert.equal(groups.flatMap((group) => group.items).length, 3, "nothing is lost");
});
