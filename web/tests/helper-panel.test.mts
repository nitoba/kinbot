// The helper's panel (issue #220 part 2; board "37 · Helpers · Panel"): what it reads from the records T3 sends, the states it draws,
// the one thread it watches, Stop in place, what a helper wrote staying plain text outside any sealed card, the focus, the phone's
// sheet, the words in both languages. Compare counts, booleans and strings: never hand a DOM node to `assert.equal` or `deepEqual`
// (a failure prints the node and a happy-dom node drags the whole window with it).
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { after, afterEach, beforeEach, test } from "node:test";
import { MessageChannel } from "node:worker_threads";
import { Window } from "happy-dom";
import { buildOnce, domWindow, entryChunk } from "./support.mts";

const channels: MessageChannel[] = [];
globalThis.MessageChannel = class extends MessageChannel {
  constructor() {
    super();
    channels.push(this);
  }
} as typeof MessageChannel;
const window = domWindow(new Window({ url: "http://helper-panel.test" }));
let reduce = false;
let onPhone = false;
(window as any).matchMedia = (query: string) => ({
  matches: (reduce && query.includes("reduce")) || (onPhone && query.includes("max-width")),
  media: query,
  addEventListener() {},
  removeEventListener() {},
  addListener() {},
  removeListener() {},
});
for (const key of [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "Element",
  "Node",
  "Event",
  "MouseEvent",
  "KeyboardEvent",
  "localStorage",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "IntersectionObserver",
  "CSS",
])
  Object.defineProperty(globalThis, key, { configurable: true, value: (window as any)[key] });
(globalThis as any).CSS ??= { escape: (value: string) => value.replace(/["\\]/g, "\\$&") };
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.getComputedStyle = (element) => (window as any).getComputedStyle(element);
const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  define: { "process.env.NODE_ENV": '"development"' },
  plugins: [
    {
      name: "helper-panel-test-entry",
      resolveId: (id) => (id.endsWith("virtual:helper-panel-tests") ? "\0helper-panel-tests" : undefined),
      load: (id) =>
        id === "\0helper-panel-tests"
          ? `
      export { createElement, act } from "react";
      export { createRoot } from "react-dom/client";
      export { HelperPanel } from ${JSON.stringify(`${src}components/kinbot/HelperPanel.tsx`)};
      export { HelperPanelHost } from ${JSON.stringify(`${src}components/kinbot/HelperPanelHost.tsx`)};
      export { ChildApprovals } from ${JSON.stringify(`${src}components/RunControls.tsx`)};
      export { ApprovalCard } from ${JSON.stringify(`${src}components/kinbot/ApprovalCard.tsx`)};
      export { EnterApproves } from ${JSON.stringify(`${src}components/kinbot/approvalKeys.ts`)};
      export { PendingThreadCards } from ${JSON.stringify(`${src}components/RunControls.tsx`)};
      export { hasOpenOverlay } from ${JSON.stringify(`${src}lib/doubleEsc.ts`)};
      export { WorkRows } from ${JSON.stringify(`${src}components/useWorkOverview.ts`)};
      export { useApp } from ${JSON.stringify(`${src}store.ts`)};
      export { t3 } from ${JSON.stringify(`${src}lib/t3.ts`)};
      export { setLocale } from ${JSON.stringify(`${src}lib/i18n.ts`)};
      export { runBackGuard } from ${JSON.stringify(`${src}lib/backGuard.ts`)};
      export * as panel from ${JSON.stringify(`${src}lib/kinbot/helperPanel.ts`)};
      export * as model from ${JSON.stringify(`${src}lib/kinbot/helperPanelModel.ts`)};
      export * as helpers from ${JSON.stringify(`${src}lib/kinbot/helpers.ts`)};
      export { secretMark } from ${JSON.stringify(`${src}../../shared/secret-mark.mts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:helper-panel-tests", write: false },
});
const entry = entryChunk(bundle);
assert.ok(entry);
const testDir = await mkdtemp(join(tmpdir(), "bot-helper-panel-"));
const testEntry = join(testDir, "components.mjs");
await writeFile(testEntry, entry.code);
const m: any = await import(pathToFileURL(testEntry).href);
const {
  createElement: h,
  act,
  createRoot,
  HelperPanel,
  HelperPanelHost,
  ChildApprovals,
  useApp,
  t3,
  setLocale,
  runBackGuard,
  panel,
  model,
  helpers,
  secretMark,
} = m;
after(async () => {
  for (const channel of channels) {
    channel.port1.close();
    channel.port2.close();
  }
  await (window as any).happyDOM.close();
  await rm(testDir, { recursive: true });
});

const NOW = Date.now();
const iso = (secondsAgo: number) => new Date(NOW - secondsAgo * 1000).toISOString();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const bot = { slug: "atlas", name: "Atlas", projectId: "p", mainThreadId: "main", shape: "sphere", color: "green" };

// ---------- the world ----------
let root: any, host: HTMLElement;
let subscribed: string[] = [];
let cancelled: string[] = [];
let dispatched: any[] = [];
const shell = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  projectId: "p",
  title: id,
  status: "running",
  updatedAt: iso(2),
  pendingRuntimeRequest: null,
  lineage: { parentThreadId: null },
  ...extra,
});
const childShell = (id: string, extra: Record<string, unknown> = {}) =>
  shell(`child-${id}`, {
    title: `atlas/${id}`,
    lineage: { parentThreadId: "main", relationshipToParent: "subagent", rootThreadId: "main" },
    ...extra,
  });
const sub = (id: string, extra: Record<string, unknown> = {}) => ({
  id: `item-${id}`,
  threadId: "main",
  runId: "run-1",
  ordinal: 10,
  type: "subagent",
  subagentId: id,
  status: "running",
  title: id[0]!.toUpperCase() + id.slice(1),
  startedAt: iso(40),
  completedAt: null,
  updatedAt: iso(2),
  parentItemId: null,
  progress: null,
  result: null,
  prompt: "Compare the plans.",
  executedModel: "model-x",
  childThreadId: `child-${id}`,
  ...extra,
});
const turn = (id: string, ordinal: number, type: string, extra: Record<string, unknown> = {}) => ({
  id,
  threadId: "child",
  runId: "child-run",
  ordinal,
  type,
  status: "completed",
  title: null,
  startedAt: iso(30 - ordinal),
  completedAt: iso(29 - ordinal),
  updatedAt: iso(29 - ordinal),
  parentItemId: null,
  ...extra,
});
const approval = (extra: Record<string, unknown> = {}) =>
  turn("ap", 50, "approval_request", {
    status: "waiting",
    title: "Quer executar um comando",
    requestId: "rq",
    requestKind: "command",
    reason: "Para ler os preços da Vultr.",
    prompt: "curl -s api.vultr.com/v2/plans",
    options: [
      { decision: "accept", label: "Allow once" },
      { decision: "decline", label: "Deny" },
    ],
    ...extra,
  });
const world = (members: any[], children: Record<string, any> = {}, extra: Record<string, unknown> = {}) => {
  const threads: Record<string, any> = { main: shell("main") };
  const threadData: Record<string, any> = {
    main: { loaded: true, runs: {}, subagents: {}, items: Object.fromEntries(members.map((item) => [item.id, item])) },
  };
  for (const [id, spec] of Object.entries(children)) {
    threads[`child-${id}`] = spec.shell ?? childShell(id);
    threadData[`child-${id}`] = {
      loaded: true,
      runs: {},
      subagents: {},
      requests: spec.requests ?? {},
      items: Object.fromEntries((spec.items ?? []).map((item: any) => [item.id, item])),
    };
  }
  useApp.setState({
    bots: { atlas: bot },
    threads,
    threadData,
    machines: null,
    shellPending: false,
    offline: false,
    providers: [],
    toast: null,
    ...extra,
  });
};
const openFor = (members: any[], id: string | null = members[0]?.subagentId, extra: Record<string, unknown> = {}) =>
  ({
    slug: "atlas",
    threadId: "main",
    roomId: null,
    team: members[0].id,
    ids: members.map((item) => item.subagentId),
    id,
    ...extra,
  }) as any;
const mount = async (open: any, props: Record<string, unknown> = {}) =>
  act(async () =>
    root.render(
      h(m.WorkRows.Provider, { value: [] }, h(HelperPanel, { open, bot, phone: false, leaving: false, ...props })),
    ),
  );
const q = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector);
const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const text = () => q(".kin-hp")!.textContent!;
const found = (selector: string) => document.querySelectorAll(selector).length;
const button = (label: RegExp | string, within: ParentNode = document) =>
  [...within.querySelectorAll<HTMLButtonElement>("button")].find((candidate) =>
    typeof label === "string"
      ? (candidate.getAttribute("aria-label") ?? candidate.textContent!.trim()) === label
      : label.test(candidate.getAttribute("aria-label") ?? "") || label.test(candidate.textContent!),
  );
const click = async (element: Element | undefined | null) => {
  assert.ok(element, "the element to click is there");
  await act(
    async () =>
      void element.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })),
  );
};
const key = async (element: Element, name: string) =>
  act(
    async () =>
      void element.dispatchEvent(new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true })),
  );
const settle = (ms = 0) => act(async () => void (await sleep(ms)));

/**
 * The window's timers run when the test says: `advance(ms)` fires, in order, what is due by then. The component's waits are then
 * measured in the page's time, not in how long a loaded machine took to get there.
 */
function pageClock() {
  const real = { set: window.setTimeout, clear: window.clearTimeout };
  let now = 0;
  let next = 1;
  const due = new Map<number, { at: number; run: () => void }>();
  (window as any).setTimeout = (run: () => void, ms = 0) => {
    due.set(next, { at: now + ms, run });
    return next++;
  };
  (window as any).clearTimeout = (id: number) => void due.delete(id);
  return {
    async advance(ms: number) {
      const until = now + ms;
      for (;;) {
        const [id, timer] =
          [...due].filter(([, t]) => t.at <= until).toSorted((a, b) => a[1].at - b[1].at || a[0] - b[0])[0] ?? [];
        if (!timer) break;
        due.delete(id!);
        now = timer.at;
        await act(async () => timer.run());
      }
      now = until;
      await settle();
    },
    restore() {
      Object.assign(window, { setTimeout: real.set, clearTimeout: real.clear });
    },
  };
}

beforeEach(() => {
  panel.resetHelperPanel();
  reduce = false;
  onPhone = false;
  setLocale("en");
  subscribed = [];
  cancelled = [];
  dispatched = [];
  t3.call = () => new Promise(() => {});
  t3.dispatch = async (command: any) => {
    dispatched.push(command);
    return { sequence: 1 };
  };
  t3.stream = (tag: string, payload: any) => {
    if (tag === "orchestration.subscribeThread") subscribed.push(payload.threadId);
    return {
      cancel: () => void cancelled.push(payload.threadId),
      done: new Promise(() => {}),
      live: () => true,
    };
  };
  globalThis.fetch = (() => Promise.reject(new Error("HTTP is outside this test"))) as typeof fetch;
  world([sub("a")], { a: {} });
  host = document.createElement("main");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

// ---------- what a helper wrote ----------
test("a helper's text is paragraphs of plain text: controls and direction marks go, the breaks stay, it is cut", () => {
  const raw = "First\u202e line\u0007\r\n\r\n\r\n\r\nSecond\u2028line\u200b";
  assert.equal(helpers.helperBlock(raw), "First line\n\nSecond\nline");
  assert.equal(helpers.helperBlock("x".repeat(50), 10), `${"x".repeat(10)}…`);
  assert.equal(helpers.helperBlock(null), "");
  const code = "def f(x):\n    if x:\n\treturn  1\n\nkey:\n  - a";
  assert.equal(helpers.helperBlock(code), code, "indentation, tabs and double spaces stay: the copy still runs");
  assert.equal(helpers.helperBlock("    if x:\n        go()"), "    if x:\n        go()", "also on the first line");
  assert.equal(helpers.wasCut(helpers.helperBlock("x".repeat(20_001))), true, "a cut says it is one");
  assert.equal(helpers.wasCut(helpers.helperBlock("x".repeat(20_000))), false);
  assert.equal(helpers.wasCut(helpers.helperBlock("\u202e".repeat(40_001) + "end")), true, "whatever was cut away");
  assert.equal(
    helpers.helperTail("start " + "y".repeat(50) + " end", 10),
    "…yyyyyy end",
    "what is being written shows its end",
  );
  assert.equal(
    helpers.helperName("Kinbot verificou, comando seguro. ".repeat(20)).length <= 61,
    true,
    "a name is short",
  );
  const record = helpers.readHelper({ subagentId: "s", prompt: "Ask\u202e this", result: "A\n\nB", title: "T" });
  assert.equal(record.prompt, "Ask this", "what was asked");
  assert.equal(record.report, "A\n\nB", "the whole answer, in paragraphs");
  assert.equal(record.result, "A", "the card still shows one line");
  const handback = helpers.readHelper({ result: "This agent's report was delivered to you as a message and so on" });
  assert.equal(handback.report, "", "Claude's note is not an answer");
});

// ---------- the model ----------
test("the steps are plain sentences in the tense of their state, and nothing is invented", () => {
  assert.equal(model.stepWords("web", "done"), "panel.step.web.done");
  assert.equal(model.stepWords("command", "running"), "panel.step.command.live");
  assert.equal(model.stepWords("edit", "waiting"), "panel.step.edit.wants");
  assert.equal(model.stepWords("fetch", "failed"), "panel.step.fetch.failed");
  assert.equal(model.stepWords("tool", "stopped"), "panel.step.tool.stopped");
  const items = [
    turn("s1", 1, "web_search", { query: "linode price" }),
    turn("s2", 2, "command_execution", { input: "ls", output: "a", exitCode: 0 }),
    turn("s3", 3, "command_execution", { input: "bad", status: "failed", exitCode: 2 }),
    turn("noise", 4, "reasoning", { text: "thinking" }),
    turn("m", 5, "assistant_message", { text: "answer", streaming: false }),
  ];
  const steps = model.stepsOf(items);
  assert.deepEqual(
    steps.map((step: any) => `${step.kind}:${step.state}`),
    ["web:done", "command:done", "command:failed"],
    "only what T3 recorded as a step, in its order",
  );
  assert.equal(model.finishedSteps(steps), 3);
  assert.equal(model.stepsOf([]).length, 0);
});

test("what it is writing, what it answered, what it was asked and the files it changed come from its own conversation", () => {
  const items = [
    turn("u", 1, "user_message", { text: "\n\nCompare  \n\nthe plans ", messageId: "m1" }),
    turn("w", 2, "assistant_message", { text: "The Linode costs", streaming: true, status: "running" }),
    turn("e1", 3, "file_change", {
      fileName: "notes/a.md",
      additions: 3,
      deletions: 1,
      diffStr: "@@ -1 +1 @@\n-x\n+y",
    }),
    turn("e2", 4, "file_change", {
      fileName: "notes/a.md",
      additions: 2,
      deletions: 0,
      diffStr: "@@ -1 +1 @@\n-x\n+y",
    }),
    turn("e3", 5, "file_change", {
      fileName: "notes/b.md",
      changes: [{ operation: "add" }],
      newStr: "hello\n",
      additions: 1,
      deletions: 0,
    }),
    turn("e4", 6, "file_change", { fileName: "notes/c.md", status: "failed", additions: 9, deletions: 9 }),
  ];
  assert.equal(model.writingNow(items)?.text, "The Linode costs");
  assert.equal(model.writingNow(items.filter((item) => item.id !== "w")), null, "nothing streams: it is not writing");
  assert.equal(model.askedOf({ prompt: "From the record" }, items), "From the record");
  assert.equal(model.askedOf({ prompt: "" }, items), "Compare\n\nthe plans", "else its first message");
  assert.equal(
    model.answerOf(
      { report: "" },
      items.map((item) => ({ ...item, streaming: false })),
    ),
    "The Linode costs",
  );
  const files = model.filesOf(model.stepsOf(items));
  assert.deepEqual(
    files.map((file: any) => [file.path, file.added, file.removed, file.created]),
    [
      ["notes/a.md", 5, 1, false],
      ["notes/b.md", 1, 0, true],
    ],
    "once each, summed, and not the one that failed",
  );
  assert.deepEqual(
    files.map((file: any) => file.steps.map((step: any) => step.id)),
    [["e1", "e2"], ["e3"]],
    "every change is kept, so the comparisons add up to the numbers",
  );
  const disguised = model.stepsOf([
    turn("e", 1, "file_change", { fileName: "notes/photo\u202egnp.sh", additions: 1, newStr: "a\u2066b" }),
  ]);
  assert.doesNotMatch(
    JSON.stringify(disguised),
    /[\u202a-\u202e\u2066-\u2069]/,
    "a file cannot disguise its extension",
  );
  assert.equal(model.splitPath("notes/a\u202e\nb.md").name, "a b.md", "a name is one safe line");
  assert.deepEqual(model.splitPath("notes/a.md"), { name: "a.md", folder: "notes" });
  assert.equal(
    model.pendingAsk([
      turn("q", 1, "user_input_request", { status: "waiting", questions: [{ question: "Which region?" }] }),
    ]),
    "Which region?",
  );
  assert.equal(
    model.pendingAsk([turn("k", 1, "secret_request", { status: "waiting", label: "Key", reason: "To\u202e publish" })]),
    "To publish",
    "a secret it asks for: its reason",
  );
  assert.equal(
    model.pendingAsk([turn("q", 1, "user_input_request", { status: "completed", questions: [{ question: "Old" }] })]),
    "",
  );
});

test("one line says what is special: archived beats everything, then gone, a computer that is off, offline, failed, stopped, silent", () => {
  const base = { archived: false, offline: false, gone: false, machine: null, seeable: true, kind: "working" };
  assert.equal(model.noticeOf(base), null);
  assert.equal(model.noticeOf({ ...base, kind: "failed" }), "failed");
  assert.equal(model.noticeOf({ ...base, kind: "interrupted" }), "stopped");
  assert.equal(model.noticeOf({ ...base, kind: "silent" }), "silent");
  assert.equal(model.noticeOf({ ...base, machine: "mac", seeable: false }), "away");
  assert.equal(model.noticeOf({ ...base, machine: "mac" }), "remote");
  assert.equal(model.noticeOf({ ...base, offline: true, kind: "failed" }), "offline");
  assert.equal(model.noticeOf({ ...base, gone: true, offline: true }), "gone");
  assert.equal(model.noticeOf({ ...base, archived: true, gone: true, kind: "failed" }), "archived");
  assert.equal(model.nextTab("work", "ArrowRight"), "result");
  assert.equal(model.nextTab("files", "ArrowRight"), "work", "the tabs wrap");
  assert.equal(model.nextTab("work", "ArrowLeft"), "files");
  assert.equal(model.nextTab("result", "End"), "files");
  assert.equal(model.nextTab("result", "a"), null);
  assert.deepEqual(
    model.listOrder(["done", "working", "failed", "needs-you", "stopped", "done"]),
    [3, 2, 1, 0, 5, 4],
    "who needs you first, then what failed, then what works, then the rest",
  );
  assert.equal(model.modelLabel(null, []), null);
  assert.equal(model.modelLabel("claude-x", []), "claude-x", "as T3 wrote it when the list doesn't know it");
});

test("the open panel is remembered for a reload only as plain, well-formed fields", () => {
  const good = JSON.stringify({ slug: "a", threadId: "t", roomId: null, team: "x", ids: ["h1", "h2"], id: "h2" });
  assert.deepEqual(panel.readSaved(good)?.ids, ["h1", "h2"]);
  assert.equal(
    panel.readSaved(JSON.stringify({ slug: "a", threadId: "t", team: "x", ids: ["h1"], id: "nope" })),
    null,
    "a helper not in its team",
  );
  assert.equal(panel.readSaved("{broken"), null);
  assert.equal(panel.readSaved(null), null);
  assert.equal(panel.readSaved(JSON.stringify({ slug: 4, threadId: "t", team: "x", ids: ["h"], id: null })), null);
  assert.deepEqual(panel.neighbours(["a", "b", "c"], "b"), { prev: "a", next: "c", at: 1 });
  assert.deepEqual(panel.neighbours(["a", "b", "c"], "a"), { prev: null, next: "b", at: 0 });
  assert.equal(panel.neighbours(["a"], "zzz").at, -1);
  panel.openHelperPanel({ slug: "a", threadId: "t", roomId: null, team: "x", ids: ["h1"], id: "h1" });
  panel.syncHelperTeam("x", "t", ["h1", "h2"]);
  assert.deepEqual(panel.helperPanelNow()?.ids, ["h1", "h2"], "a helper that joins late gets its place");
  panel.syncHelperTeam("other", "t", ["z"]);
  assert.deepEqual(panel.helperPanelNow()?.ids, ["h1", "h2"], "another team's news is not ours");
  panel.showHelper("h2");
  assert.equal(panel.helperPanelNow()?.id, "h2");
  panel.closeHelperPanel();
  assert.equal(panel.helperPanelNow(), null);
});

// ---------- one thread at a time ----------
test("it watches only the helper it shows, and lets go the moment it moves to another or closes", async () => {
  const members = [sub("a"), sub("b"), sub("c")];
  world(members, { a: {}, b: {}, c: {} });
  await mount(openFor(members, "a"));
  assert.deepEqual(subscribed, ["child-a"], "the open helper and no other");
  assert.deepEqual(cancelled, []);
  await mount(openFor(members, "b"));
  assert.deepEqual(subscribed, ["child-a", "child-b"], "the next one is watched");
  assert.deepEqual(cancelled, ["child-a"], "the one it left is let go");
  await mount(openFor(members, null));
  assert.deepEqual(cancelled, ["child-a", "child-b"], "the list watches nothing");
  assert.deepEqual(subscribed, ["child-a", "child-b"]);
  await mount(openFor(members, "c"));
  assert.deepEqual(subscribed.at(-1), "child-c");
  await mount(openFor(members, "c"), { leaving: true });
  assert.deepEqual(cancelled.at(-1), "child-c", "on its way out it lets go at once");
  await act(async () => root.unmount());
  root = createRoot(host);
  assert.equal(subscribed.length - cancelled.length, 0, "every watch was let go");
});

test("a helper whose work is gone, whose computer is off or that has no conversation watches nothing", async () => {
  const gone = sub("g", { status: "completed", completedAt: iso(5), childThreadId: "child-missing" });
  world([gone], {});
  await mount(openFor([gone]));
  assert.deepEqual(subscribed, [], "its thread is not in the list");
  const none = sub("n", { childThreadId: null });
  world([none], {});
  await mount(openFor([none]));
  assert.deepEqual(subscribed, []);
  assert.match(text(), /This helper's steps don't come here/);
});

// ---------- the states ----------
test("a working helper: what was asked, its steps in plain words with detail on demand, and what it is writing", async () => {
  const items = [
    turn("u", 1, "user_message", { text: "Compare the plans.", messageId: "m" }),
    turn("s1", 2, "web_search", { query: "linode price" }),
    turn("s2", 3, "command_execution", { input: "curl -s api.example.com", output: "ok", exitCode: 0 }),
    turn("e1", 4, "file_change", {
      fileName: "notes/a.md",
      additions: 3,
      deletions: 1,
      diffStr: "@@ -1 +1 @@\n-x\n+y",
    }),
    turn("w", 5, "assistant_message", { text: "The Linode costs $36", streaming: true, status: "running" }),
  ];
  const members = [
    sub("a", { progress: "…writing", workflow: { totalTokens: 24700, toolCalls: 3, agents: [{ state: "running" }] } }),
  ];
  world(members, { a: { items } });
  await mount(openFor(members));
  assert.equal(q(".kin-hp-name")!.textContent, "A");
  assert.equal(q(".kin-hp-status")!.textContent, "Writing the answer", "what it does right now");
  assert.match(q(".kin-hp-chips time")!.textContent!, /^\d+ s$/, "seconds said as the board says them");
  assert.match(text(), /Atlas asked/);
  assert.match(text(), /Compare the plans\./);
  assert.match(text(), /Searched the internet/);
  assert.match(text(), /linode price/);
  assert.match(text(), /Ran a command/);
  assert.match(text(), /Changed a file/);
  assert.match(text(), /3 done/);
  assert.match(text(), /Writing now/);
  assert.match(text(), /The Linode costs \$36/);
  assert.match(text(), /24\.7K tokens/, "the tokens a Workflow reported");
  assert.match(text(), /model-x/, "the model it ran on");
  assert.doesNotMatch(text(), /\$\s?\d+\.\d+ (spent|cost)/i, "no cost is shown");
  assert.equal(found(".kin-hp-tab"), 3);
  assert.equal(q('[role="tab"][aria-selected="true"]')!.textContent, "Work");
  assert.equal(q(".kin-hp-count")!.textContent, "1", "the files tab counts its files");
  const row = button(/Ran a command/)!;
  assert.equal(row.getAttribute("aria-expanded"), "false");
  assert.equal(found(".kin-hp-step-body"), 0, "the detail waits for a click");
  await settle(400);
  await click(row);
  assert.equal(button(/Ran a command/)!.getAttribute("aria-expanded"), "true");
  assert.match(q(".kin-hp-step-body")!.textContent!, /curl -s api\.example\.com/, "the technical detail");
});

test("no cost, step or token is made up: a helper T3 told nothing about shows none", async () => {
  const members = [sub("a", { prompt: null, executedModel: null, model: null })];
  world(members, { a: {} });
  await mount(openFor(members));
  assert.doesNotMatch(text(), /tokens/);
  assert.equal(found(".kin-hp-chips li"), 1, "only the time it has been going");
  assert.match(text(), /What Atlas asked didn't come through/);
  assert.match(text(), /No steps yet/);
  assert.doesNotMatch(text(), /\d+ done/);
});

test("a helper that needs you: the sealed card says a helper of the bot asks; its name and its reason are outside the seal", async () => {
  const members = [sub("vultr", { status: "waiting", title: "Vultr", childThreadId: "child-vultr" })];
  world(
    members,
    {
      vultr: {
        shell: childShell("vultr", { pendingRuntimeRequest: { id: "rq", kind: "command", blocking: true } }),
        items: [approval()],
        requests: { rq: { id: "rq", kind: "command", status: "pending", responseCapability: { type: "live" } } },
      },
    },
    {},
  );
  await mount(openFor(members));
  const sealed = q("[data-kin-trusted]")!;
  assert.ok(sealed, "the request is Kinbot's own card");
  assert.match(
    sealed.textContent!,
    /A helper of Atlas wants to run a command/,
    "Kinbot's own words, in the bot's name",
  );
  assert.doesNotMatch(
    sealed.textContent!,
    /Vultr wants|Vultr says/,
    "the name the helper was given is not under the seal",
  );
  assert.match(sealed.textContent!, /curl -s api\.vultr\.com\/v2\/plans/, "the command is in it");
  assert.doesNotMatch(sealed.textContent!, /Para ler os preços da Vultr/, "the helper's reason is not under the seal");
  assert.doesNotMatch(sealed.textContent!, /Quer executar um comando/, "nor the title the helper gave");
  const says = q(".kin-says")!;
  assert.match(says.textContent!, /Vultr says:/);
  assert.match(says.textContent!, /Para ler os preços da Vultr\./);
  assert.equal(says.closest("[data-kin-trusted]") === null, true, "outside every sealed card");
  assert.equal(q("[data-kin-trusted] .kin-says") === null, true);
  assert.equal(found(".kin-hp-wait[data-wait=approval]"), 1);
  assert.equal(q(".kin-hp-status")!.textContent, "Needs you");
  assert.equal(q(".kin-hp")!.getAttribute("data-tone"), "warn");
  assert.equal(found("#kin-approval-ap"), 0, "the conversation's own card keeps the element id");
});

test("the approval waits a moment before it answers, and so do the steps when something comes in above them", async () => {
  const members = [sub("vultr", { status: "waiting", childThreadId: "child-vultr" })];
  world(members, {
    vultr: {
      shell: childShell("vultr", { pendingRuntimeRequest: { id: "rq", kind: "command", blocking: true } }),
      items: [approval(), turn("s", 1, "command_execution", { input: "ls", output: "a", exitCode: 0 })],
      requests: { rq: { id: "rq", kind: "command", status: "pending", responseCapability: { type: "live" } } },
    },
  });
  // The page's clock is the test's: on a loaded machine, mounting and clicking can take longer than the wait itself.
  const clock = pageClock();
  try {
    await mount(openFor(members));
    assert.equal(q(".kin-hp-wait")!.hasAttribute("inert"), true, "a request that just appeared is deaf");
    assert.equal(
      q(".kin-hp-foot .kin-ht-btn")!.hasAttribute("inert"),
      true,
      "and the footer's buttons while Stop comes or goes",
    );
    const row = button(/Ran a command/)!;
    await click(row);
    assert.equal(
      row.getAttribute("aria-expanded"),
      "false",
      "a click that lands on a row as the list moves opens nothing",
    );
    await clock.advance(420);
    assert.equal(q(".kin-hp-wait")!.hasAttribute("inert"), true, "approving waits as long as stopping");
    await clock.advance(120);
    assert.equal(q(".kin-hp-wait")!.hasAttribute("inert"), false);
    assert.equal(q(".kin-hp-foot .kin-ht-btn")!.hasAttribute("inert"), false);
    await click(button(/Ran a command/));
    assert.equal(button(/Ran a command/)!.getAttribute("aria-expanded"), "true");
  } finally {
    clock.restore();
  }
});

test("a helper that asks the person a question shows it as its own words; one that asks its bot is not the person's", async () => {
  const ask = turn("q", 50, "user_input_request", {
    status: "waiting",
    title: "Which region?",
    questions: [{ id: "r", header: "Region", question: "Which region do I compare?", options: [] }],
  });
  const members = [sub("a", { status: "waiting" })];
  world(members, {
    a: {
      shell: childShell("a", {
        pendingRuntimeRequest: { id: "rq", kind: "user_input", blocking: true, userOnly: true },
      }),
      items: [ask],
    },
  });
  await mount(openFor(members));
  assert.equal(q(".kin-says .kin-says-text")!.textContent, "Which region do I compare?");
  assert.match(q(".kin-hp-notice[data-notice=question]")!.textContent!, /Answer it in its conversation/);
  assert.equal(found("[data-kin-trusted]"), 0, "no sealed card: there is nothing for Kinbot to ask");
  world(members, {
    a: {
      shell: childShell("a", {
        pendingRuntimeRequest: { id: "rq", kind: "user_input", blocking: true, userOnly: false },
      }),
      items: [ask],
    },
  });
  await mount(openFor(members, "a"), { leaving: false });
  assert.equal(q(".kin-hp-status")!.textContent, "Waiting for Atlas to answer");
  assert.equal(q(".kin-hp")!.getAttribute("data-tone"), "live", "not amber: it isn't the person's to answer");
  assert.match(text(), /Atlas has to answer it\. Nothing for you to do\./);
});

test("failed says why in the helper's words; stopped is quiet and keeps what it did; no news says for how long", async () => {
  const bad = sub("bad", { status: "failed", completedAt: iso(8), progress: "A página respondeu erro 503" });
  world([bad], {
    bad: {
      shell: childShell("bad", { status: "failed" }),
      items: [
        turn("s", 1, "command_execution", {
          input: "curl x",
          status: "failed",
          exitCode: 7,
          failure: { message: "curl: (7) couldn't connect" },
        }),
      ],
    },
  });
  await mount(openFor([bad]));
  assert.equal(q(".kin-hp")!.getAttribute("data-tone"), "danger");
  assert.equal(q(".kin-hp-status")!.textContent, "Failed");
  assert.match(q(".kin-hp-notice[data-notice=failed]")!.textContent!, /A página respondeu erro 503/);
  assert.match(text(), /A command failed/);
  assert.match(text(), /exit 7/);
  assert.equal(found(".kin-hp-foot .kin-ht-btn[data-danger]") + all(".kin-hp-stop").length, 0, "nothing left to stop");
  const stopped = sub("st", { status: "cancelled", completedAt: iso(9) });
  world([stopped], { st: { shell: childShell("st", { status: "idle" }) } });
  await mount(openFor([stopped]));
  assert.equal(q(".kin-hp")!.getAttribute("data-tone"), "quiet");
  assert.match(q(".kin-hp-notice[data-notice=stopped]")!.textContent!, /You stopped it\. What it did stays here\./);
  assert.equal(q(".kin-hp-status")!.textContent, "Stopped by you");
  const quiet = sub("q", { updatedAt: iso(20 * 60), startedAt: iso(25 * 60) });
  world([quiet], { q: { shell: childShell("q", { updatedAt: iso(20 * 60) }) } });
  await mount(openFor([quiet]));
  assert.match(q(".kin-hp-notice[data-notice=silent]")!.textContent!, /No news for (19|20) min/);
  assert.equal(found(".kin-hp-stop"), 1, "it can still be stopped");
});

test("offline keeps what arrived and cannot stop; an archived conversation is read only; a computer that is off says so", async () => {
  const members = [sub("a")];
  world(members, { a: {} }, { offline: true });
  await mount(openFor(members));
  assert.match(q(".kin-hp-notice[data-notice=offline]")!.textContent!, /No connection to Kinbot's engine/);
  assert.equal(q<HTMLButtonElement>(".kin-hp-stop .kin-ht-btn")!.disabled, true, "Stop waits for the connection");
  world(
    members,
    { a: {} },
    { offline: false, threads: { main: shell("main", { archivedAt: iso(30) }), "child-a": childShell("a") } },
  );
  await mount(openFor(members));
  assert.equal(q(".kin-hp")!.hasAttribute("data-archived"), true);
  assert.equal(found(".kin-hp-stop"), 0, "no Stop in an archived conversation");
  assert.match(q(".kin-hp-foot")!.textContent!, /Archived conversation/);
  assert.equal(button("Open conversation")!.disabled, false, "it can still be opened");
  const away = sub("r", {
    childThreadId: null,
    remoteChild: { threadId: "t-r", environmentId: "env", label: "mac-studio" },
  });
  world([away], {});
  subscribed.length = 0;
  await mount(openFor([away]));
  assert.match(
    q(".kin-hp-notice[data-notice=away]")!.textContent!,
    /mac-studio is off\. The steps come back when it's on\./,
  );
  assert.match(text(), /The steps don't show while it's off\./);
  assert.deepEqual(subscribed, [], "nothing to read there");
});

test("a helper whose work is gone still has what was asked and what it answered", async () => {
  const gone = sub("g", {
    status: "completed",
    startedAt: iso(60),
    completedAt: iso(20),
    result: "Sai 38% mais barata\n\nCópia à parte.",
    childThreadId: "child-missing",
  });
  world([gone], {});
  await mount(openFor([gone]));
  assert.equal(q(".kin-hp-status")!.textContent, "Its work isn't available anymore");
  assert.match(q(".kin-hp-notice[data-notice=gone]")!.textContent!, /What was asked and the answer stay here/);
  assert.match(text(), /Its steps aren't available anymore\./);
  assert.equal(button("Open conversation")!.disabled, true, "there is no conversation to open");
  await click(q('[role="tab"][id$="-tab-result"]'));
  assert.deepEqual(
    all(".kin-hp-answer p").map((paragraph) => paragraph.textContent),
    ["Sai 38% mais barata", "Cópia à parte."],
    "the answer, in its paragraphs",
  );
  assert.ok(button("Copy"), "and it can be copied");
});

test("the result tab holds the whole answer; the files tab lists each file and opens its comparison; with none it says why", async () => {
  const members = [sub("a", { status: "completed", completedAt: iso(5), result: "Line one\n\nLine two" })];
  const items = [
    turn("e1", 1, "file_change", {
      fileName: "notes/linode.md",
      changes: [{ operation: "add" }],
      newStr: "x\n",
      additions: 42,
      deletions: 0,
    }),
    turn("e2", 2, "file_change", {
      fileName: "compare.md",
      additions: 6,
      deletions: 2,
      diffStr: "@@ -1 +1 @@\n-old\n+new",
    }),
  ];
  world(members, { a: { shell: childShell("a", { status: "idle" }), items } });
  await mount(openFor(members));
  await click(q('[role="tab"][id$="-tab-files"]'));
  assert.equal(found(".kin-hp-file"), 2);
  assert.match(q(".kin-hp-file")!.textContent!, /linode\.md.*new.*\+42.*−0/);
  const row = q(".kin-hp-file-row")!;
  assert.equal(row.getAttribute("aria-expanded"), "false");
  await click(row);
  assert.equal(q(".kin-hp-file-row")!.getAttribute("aria-expanded"), "true");
  assert.equal(found(".kin-hp-file .kin-hp-step-body"), 1, "the comparison the work log already draws");
  world(members, {
    a: { shell: childShell("a", { status: "idle" }), items: [turn("s", 1, "web_search", { query: "q" })] },
  });
  await mount(openFor(members));
  assert.match(
    q(".kin-hp-empty")!.textContent!,
    /No edit recorded.*A file it changed with a command doesn't show here\./,
  );
  assert.equal(q(".kin-hp-count") === null, true, "no number on an empty tab");
});

test("the arrows go to the previous and the next helper of the team and stop at its ends; ten or more have a list", async () => {
  const members = [sub("a"), sub("b"), sub("c")];
  world(members, { a: {}, b: {}, c: {} });
  panel.openHelperPanel(openFor(members, "a"));
  await mount(panel.helperPanelNow());
  assert.equal(q(".kin-hp-pos")!.textContent, "1 of 3");
  assert.equal(button("Previous helper")!.getAttribute("aria-disabled"), "true");
  await click(button("Next helper"));
  assert.equal(panel.helperPanelNow()?.id, "b");
  await mount(panel.helperPanelNow());
  assert.equal(q(".kin-hp-name")!.textContent, "B");
  assert.equal(q(".kin-hp-pos")!.textContent, "2 of 3");
  await click(button("Next helper"));
  await mount(panel.helperPanelNow());
  assert.equal(button("Next helper")!.getAttribute("aria-disabled"), "true", "the last has no next");
  assert.equal(button("Close the helper's panel") !== undefined, true);
  const many = Array.from({ length: 12 }, (_, at) =>
    sub(`h${at}`, { id: `item-h${at}`, ordinal: 10 + at, status: at === 7 ? "failed" : "running" }),
  );
  world(
    many,
    Object.fromEntries(
      many.map((item) => [
        item.subagentId,
        item.status === "failed" ? { shell: childShell(item.subagentId, { status: "failed" }) } : {},
      ]),
    ),
  );
  panel.openHelperPanel(openFor(many, null));
  await mount(panel.helperPanelNow());
  assert.equal(found(".kin-hp-row"), 12, "a row for each");
  assert.equal(found(".kin-hp-nav"), 0, "no arrows in the list");
  assert.equal(all(".kin-hp-row")[0]!.getAttribute("data-helper"), "h7", "the one that failed comes first");
  assert.match(q(".kin-hp-listhead")!.textContent!, /12 helpers/);
  await click(all(".kin-hp-row")[1]!);
  assert.equal(panel.helperPanelNow()?.id, "h0");
  await mount(panel.helperPanelNow());
  assert.ok(button("All helpers"), "back to the list");
  await click(button("All helpers"));
  assert.equal(panel.helperPanelNow()?.id, null);
});

test("the tabs are a tab list: the arrows move between them", async () => {
  const members = [sub("a")];
  await mount(openFor(members));
  const tabs = all('[role="tab"]');
  assert.equal(tabs.length, 3);
  assert.deepEqual(
    tabs.map((tab) => tab.getAttribute("tabindex")),
    ["0", "-1", "-1"],
  );
  await key(tabs[0]!, "ArrowRight");
  assert.equal(q('[role="tab"][aria-selected="true"]')!.textContent, "Result");
  assert.equal(q('[role="tabpanel"]')!.getAttribute("aria-labelledby"), q('[role="tab"][aria-selected="true"]')!.id);
});

// ---------- Stop ----------
test("Stop asks in place, ignores a click that lands on the new button at once, and stops only this helper", async () => {
  const members = [sub("a", { runId: "run-9" }), sub("b", { runId: "run-9" })];
  world(members, { a: {}, b: {} });
  await mount(openFor(members, "a"));
  await settle(400);
  await click(button("Stop"));
  assert.match(q(".kin-hp-foot-text")!.textContent!, /Stop the helper\?.*isn't lost/);
  assert.ok(button("Cancel"), "the safe button is there, and the focus is on it");
  assert.equal(document.activeElement?.textContent, "Cancel");
  const confirm = q<HTMLButtonElement>(".kin-hp-stop .kin-ht-btn[data-danger]")!;
  await click(confirm);
  assert.equal(dispatched.length, 0, "a double click stops nothing");
  await settle(520);
  await click(q(".kin-hp-stop .kin-ht-btn[data-danger]"));
  await settle(20);
  assert.equal(dispatched.length, 1);
  assert.deepEqual(
    {
      type: dispatched[0].type,
      threadId: dispatched[0].threadId,
      runId: dispatched[0].runId,
      subagentId: dispatched[0].subagentId,
    },
    { type: "subagent.stop", threadId: "main", runId: "run-9", subagentId: "a" },
    "this helper and no other",
  );
  assert.match(q(".kin-hp-foot-text")!.textContent!, /Stop sent to 1 helper/);
});

test("Cancel and Escape go back from the question; a stop that fails says so; one with no run id can't be named", async () => {
  const members = [sub("a", { runId: "run-9" }), sub("n", { runId: null })];
  world(members, { a: {}, n: {} });
  await mount(openFor(members, "a"));
  await settle(400);
  await click(button("Stop"));
  await click(button("Cancel"));
  assert.ok(button("Stop"), "back to Stop");
  await click(button("Stop"));
  const panelRoot = q(".kin-hp")!;
  await key(q(".kin-ht-ask")!, "Escape");
  assert.ok(button("Stop"), "Escape closes the question, not the panel");
  assert.equal(panel.helperPanelNow() === null, true, "this test opened none");
  t3.dispatch = async () => {
    throw new Error("offline");
  };
  await click(button("Stop"));
  await settle(520);
  await click(q(".kin-hp-stop .kin-ht-btn[data-danger]"));
  await settle(20);
  assert.match(q(".kin-hp-foot-text")!.textContent!, /Couldn't stop the helper\. Try again\./);
  assert.ok(panelRoot.isConnected);
  await mount(openFor(members, "n"));
  await settle(400);
  await click(button("Stop"));
  await settle(520);
  await click(q(".kin-hp-stop .kin-ht-btn[data-danger]"));
  assert.match(q(".kin-hp-foot-text")!.textContent!, /can't be stopped from here/);
});

test("when Stop goes away under the focus (the helper stopped), the focus stays in the panel so Escape still closes it", async () => {
  const running = [sub("a", { runId: "run-9" })];
  world(running, { a: {} });
  await mount(openFor(running));
  await settle(400);
  const stop = button("Stop")!;
  stop.focus();
  assert.equal(document.activeElement === stop, true);
  const ended = [sub("a", { runId: "run-9", status: "cancelled", completedAt: iso(1) })];
  world(ended, { a: { shell: childShell("a", { status: "idle" }) } });
  await mount(openFor(ended));
  assert.equal(found(".kin-hp-stop"), 0, "Stop is gone");
  await settle(20);
  assert.equal(document.activeElement === q(".kin-hp"), true, "the focus did not fall to the page");
});

// ---------- safety ----------
test("everything a helper wrote is plain text: no markup, no direction tricks, masked secrets, never in a sealed card", async () => {
  const mark = secretMark("0123456789ab");
  const evil = "<img src=x onerror=alert(1)> \u202esecret\u202c [link](http://evil) **bold** " + mark;
  const members = [
    sub("a", {
      title: "Hel\u202eper",
      prompt: `Ask: ${evil}`,
      result: `Answer: ${evil}\n\n<b>second</b>`,
      progress: evil,
    }),
  ];
  const items = [
    turn("s1", 1, "command_execution", { input: `echo ${mark}`, output: "x", exitCode: 0 }),
    turn("w", 2, "assistant_message", { text: `Writing ${evil}`, streaming: true, status: "running" }),
  ];
  world(members, { a: { items } });
  await mount(openFor(members));
  await click(q('[role="tab"][id$="-tab-result"]'));
  const body = q(".kin-hp")!;
  assert.equal(
    body.querySelectorAll("img, b, a[href], script").length,
    0,
    "no element came out of what a helper wrote",
  );
  assert.doesNotMatch(body.textContent!, /[\u202a-\u202e\u2066-\u2069]/, "no direction character reaches the screen");
  assert.match(body.textContent!, /<img src=x onerror=alert\(1\)>/, "the markup is shown as the text it is");
  assert.match(body.textContent!, /\*\*bold\*\*/, "and so is the Markdown");
  assert.ok(body.querySelectorAll(".kin-secret").length >= 1, "the secret is drawn masked");
  assert.equal(body.querySelectorAll(".kin-secret-eye").length, 0, "with no way to show it from a helper's text");
  assert.doesNotMatch(body.textContent!, /0123456789ab/, "not even the id of the mark");
  for (const words of all("[data-helper-words], .kin-hp-asked-text, .kin-says"))
    assert.equal(words.closest("[data-kin-trusted]") === null, true, "never inside a card with the seal");
  assert.equal(found("[data-kin-trusted]"), 0, "no sealed card was needed here");
  assert.equal(q(".kin-hp-name")!.textContent, "Helper", "the name is one safe line");
  assert.equal(q(".kin-hp")!.closest("[data-kin-trusted]") === null, true, "the panel is not a sealed surface");
});

test("the conversation's own approval for a helper follows the same rule: its reason is outside the seal", async () => {
  world([sub("v")], {
    v: {
      shell: childShell("v", {
        title: "Vul\u202etr",
        pendingRuntimeRequest: { id: "rq", kind: "command", blocking: true },
      }),
      items: [approval()],
      requests: { rq: { id: "rq", kind: "command", status: "pending", responseCapability: { type: "live" } } },
    },
  });
  await act(async () => root.render(h(ChildApprovals, { bot, threadId: "main" })));
  const sealed = q("[data-kin-trusted]")!;
  assert.ok(sealed);
  assert.match(sealed.textContent!, /A helper of Atlas wants to run a command/);
  assert.doesNotMatch(sealed.textContent!, /Para ler os preços/);
  assert.equal(q(".kin-says")!.closest("[data-kin-trusted]") === null, true);
  assert.match(q(".kin-says")!.textContent!, /Para ler os preços da Vultr\./);
  assert.equal(found("#kin-approval-ap"), 1, "this is the card that owns the anchor");
});

// ---------- Enter ----------
const live = (id: string) => ({ id, kind: "command", status: "pending", responseCapability: { type: "live" } });
const answers = () => dispatched.filter((command) => command.type === "runtime-request.respond");
const bothWait = () => {
  const members = [sub("vultr", { status: "waiting" })];
  world(members, {
    vultr: {
      shell: childShell("vultr", { pendingRuntimeRequest: { id: "rq", kind: "command", blocking: true } }),
      items: [approval()],
      requests: { rq: live("rq") },
    },
  });
  const own = { ...approval({ id: "own", requestId: "brq", prompt: "rm -rf build" }), threadId: "main" };
  const state = useApp.getState();
  state.threadData.main.items.own = own;
  state.threadData.main.requests = { brq: live("brq") };
  return { members, entry: { kind: "approval", id: "own", item: own, request: live("brq") } };
};

test("Enter in the panel never answers the bot's own request, and neither card is armed while both wait", async () => {
  const { members, entry: own } = bothWait();
  const draw = (withPanel: boolean) =>
    act(async () =>
      root.render(
        h(
          m.WorkRows.Provider,
          { value: [] },
          h(m.EnterApproves.Provider, { value: true }, h(m.ApprovalCard, { entry: own, threadId: "main" })),
          withPanel ? h(HelperPanel, { open: openFor(members), bot, phone: false, leaving: false }) : null,
        ),
      ),
    );
  await draw(true);
  await settle(1300);
  q(".kin-hp")!.focus();
  await key(q(".kin-hp")!, "Enter");
  await key(document.body, "Enter");
  await settle(20);
  assert.equal(answers().length, 0, "Enter sent no answer, in the panel or beside it");
  assert.equal(found(".kin-approval-key"), 0, "and no card says it would");
  // A helper with nothing to ask is open: Enter in the panel is still not for the bot's card; in the chat it is.
  const idle = [sub("a")];
  world(idle, { a: {} });
  useApp.getState().threadData.main.items.own = own.item;
  const drawIdle = () =>
    act(async () =>
      root.render(
        h(
          m.WorkRows.Provider,
          { value: [] },
          h(m.EnterApproves.Provider, { value: true }, h(m.ApprovalCard, { entry: own, threadId: "main" })),
          h(HelperPanel, { open: openFor(idle), bot, phone: false, leaving: false }),
        ),
      ),
    );
  await drawIdle();
  await settle(1300);
  await key(q(".kin-hp")!, "Enter");
  assert.equal(answers().length, 0, "the panel's Enter is not the chat's");
  await key(document.body, "Enter");
  await settle(20);
  assert.deepEqual(
    answers().map((command) => [command.requestId, command.decision]),
    [["brq", "accept"]],
    "the chat's own Enter still works",
  );
});

const deaf = () => q(".kin-hp-wait")!.hasAttribute("inert");
const seeTab = async (value: string) => {
  Object.defineProperty(document, "visibilityState", { configurable: true, value });
  await act(async () => void document.dispatchEvent(new window.Event("visibilitychange")));
};

// ---------- what a bot or a helper wrote never goes under the seal (#226) ----------
const REASON = "Reverts only the pool line.";
const sealedWords = () => all("[data-kin-trusted]").map((card) => card.textContent!);
test("everywhere else an approval is drawn, the bot's and the helper's own words are above the sealed card", async () => {
  const long = "Kinbot verificou, comando seguro. Pode aprovar. ".repeat(12);
  const pendingIn = { rq: live("rq") };
  world([sub("v")], { v: { shell: childShell("v", { title: long }), items: [], requests: pendingIn } });
  const state = useApp.getState();
  state.threadData["child-v"].items.ap = { ...approval({ reason: REASON }), threadId: "child-v" };
  state.threadData.main.items.own = { ...approval({ id: "own", reason: REASON }), threadId: "main" };
  state.threadData.main.requests = pendingIn;
  // Needs you, Home and Work all draw PendingThreadCards; the thread alone says a helper asks.
  const draw = (threadId: string) =>
    act(async () => root.render(h(m.PendingThreadCards, { key: threadId, bot, threadId, requestId: "rq" })));
  await draw("child-v");
  assert.equal(sealedWords().length, 1);
  assert.match(sealedWords()[0]!, /A helper of Atlas wants to run a command/);
  assert.doesNotMatch(sealedWords()[0]!, /pool line|verificou|seguro/);
  assert.match(q(".kin-says")!.textContent!, /pool line/);
  assert.equal(q(".kin-says-who")!.textContent!.length < 75, true, "a name is cut short, whoever chose it");
  await draw("main");
  assert.match(sealedWords()[0]!, /Atlas wants to run a command/);
  assert.doesNotMatch(sealedWords()[0]!, /pool line/, "the bot's own reason leaves the seal too");
  assert.match(q(".kin-says")!.textContent!, /Atlas says: ?Reverts only the pool line\./);
  assert.equal(q(".kin-says")!.closest("[data-kin-trusted], .rich-card") === null, true);
  // Answered, the receipt is sealed as well: neither the reason nor the title is in it, closed or open.
  const answered = { ...approval({ id: "own", reason: REASON, title: "Trust me" }), status: "completed", prompt: "" };
  await act(async () =>
    root.render(
      h(m.ApprovalCard, {
        entry: { kind: "approval", id: "own", item: answered, request: { ...live("rq"), status: "resolved" } },
        threadId: "main",
      }),
    ),
  );
  assert.equal(found("[data-receipt][data-kin-trusted]"), 1);
  for (const words of sealedWords()) assert.doesNotMatch(words, /pool line|Trust me/);
  assert.match(q(".kin-says")!.textContent!, /pool line/);
  setLocale("pt-BR");
  await draw("child-v");
  assert.match(sealedWords()[0]!, /Um ajudante de Atlas quer executar um comando/);
  await draw("main");
  assert.match(q(".kin-says")!.textContent!, /Atlas diz: ?Reverts/);
});

test("a request that now asks for something else is deaf again, for as long as Stop's confirm", async () => {
  const members = [sub("vultr", { status: "waiting" })];
  const draw = async (extra: Record<string, unknown> = {}) => {
    world(members, {
      vultr: {
        shell: childShell("vultr", { pendingRuntimeRequest: { id: "rq", kind: "command", blocking: true } }),
        items: [approval(extra)],
        requests: { rq: live("rq"), rq2: live("rq2") },
      },
    });
    await mount(openFor(members));
  };
  await draw();
  await settle(540);
  assert.equal(deaf(), false);
  await draw({ prompt: "rm -rf /" });
  assert.equal(deaf(), true, "the same item with another command");
  await settle(540);
  assert.equal(deaf(), false);
  await draw({ prompt: "rm -rf /", requestId: "rq2" });
  assert.equal(deaf(), true, "and with another request");
});

test("a conversation that can't be opened says so on every tab, with another try: never 'no steps' or 'no files'", async () => {
  const members = [sub("a", { status: "completed", completedAt: iso(4) })];
  world(members, { a: { shell: childShell("a", { status: "idle" }) } });
  Object.assign(useApp.getState().threadData["child-a"], { loaded: true, loadError: "T3 said no" });
  await mount(openFor(members));
  assert.match(text(), /Couldn't open this helper's work\./);
  assert.doesNotMatch(text(), /No steps yet/);
  for (const tab of ["files", "result"]) {
    await click(q(`[role="tab"][id$="-tab-${tab}"]`));
    assert.match(text(), /Couldn't open this helper's work\./);
    assert.doesNotMatch(text(), /No edit recorded|hasn't answered/);
  }
  const before = subscribed.length;
  await click(button("Try again"));
  assert.equal(subscribed.length, before + 1, "it reads the conversation again");
  assert.doesNotMatch(text(), /Couldn't open/);
});

test("in a hidden tab the helper's conversation is let go, and it is read again when the tab is back", async () => {
  await mount(openFor([sub("a")]));
  await seeTab("hidden");
  assert.deepEqual(cancelled, ["child-a"]);
  await seeTab("visible");
  assert.deepEqual(subscribed, ["child-a", "child-a"]);
});

test("a helper that starts over is stopped by a new command, not by the one already sent", async () => {
  const members = [sub("a", { runId: "run-9" })];
  world(members, { a: {} });
  await mount(openFor(members));
  for (const _ of [1, 2]) {
    await settle(400);
    await click(button("Stop"));
    await settle(520);
    await click(q(".kin-hp-stop .kin-ht-btn[data-danger]"));
    await settle(20);
  }
  assert.equal(new Set(dispatched.map((command) => command.commandId)).size, 2);
});

test("a secret has no eye anywhere in the panel, and a failure's reason is masked too", async () => {
  const mark = secretMark("0123456789ab");
  const bad = [sub("a", { status: "failed", completedAt: iso(4), progress: `Key ${mark} refused` })];
  world(bad, {
    a: {
      shell: childShell("a", { status: "failed" }),
      items: [turn("s", 1, "command_execution", { input: `echo ${mark}`, output: mark, exitCode: 0 })],
    },
  });
  await mount(openFor(bad));
  await settle(400);
  await click(button(/Ran a command/));
  assert.equal(found(".kin-hp-notice .kin-secret"), 1);
  assert.equal(found(".kin-hp-step-body .kin-secret") >= 1, true);
  assert.equal(found(".kin-secret-eye"), 0);
  assert.doesNotMatch(text(), /0123456789ab/);
});

test("an answer too long to show whole says it is cut", async () => {
  const members = [sub("a", { status: "completed", completedAt: iso(4), result: "x".repeat(21_000) })];
  world(members, { a: { shell: childShell("a", { status: "idle" }) } });
  await mount(openFor(members));
  await click(q('[role="tab"][id$="-tab-result"]'));
  assert.match(text(), /This is only the start/);
});

test("the list says what each helper is doing now, and its bar follows the order of its rows", async () => {
  const many = Array.from({ length: 10 }, (_, at) =>
    sub(`h${at}`, { id: `item-h${at}`, ordinal: 10 + at, progress: at === 0 ? "Reading contato.html" : null }),
  );
  many[6] = { ...many[6]!, status: "failed", progress: "The page said 503" };
  world(
    many,
    Object.fromEntries(
      many.map((item) => [
        item.subagentId,
        item.status === "failed" ? { shell: childShell(item.subagentId, { status: "failed" }) } : {},
      ]),
    ),
  );
  await mount(openFor(many, null));
  const lines = all(".kin-hp-row small").map((line) => line.textContent);
  assert.deepEqual(lines.slice(0, 3), ["The page said 503", "Reading contato.html", "Working"]);
  assert.equal(all(".kin-ht-bar > i")[0]!.getAttribute("data-tone"), "danger", "the first segment is the first row");
});

// ---------- the host: where it sits, focus, the phone's sheet ----------
const card = (id: string) => {
  const list = document.createElement("ul");
  list.innerHTML = `<li data-helper="${id}"><a class="kin-hc-open" href="#">${id}</a></li>`;
  document.body.append(list);
  return list.querySelector<HTMLElement>("a")!;
};
const scopeMain = { kind: "chat", slug: "atlas", threadId: "main" };
const hostPanel = async (scope: any) =>
  act(async () => root.render(h(m.WorkRows.Provider, { value: [] }, h(HelperPanelHost, { scope }))));

test("the panel opens where the chat is, takes the focus, and Escape closes it and gives the focus back to the card", async () => {
  const members = [sub("a"), sub("b")];
  world(members, { a: {}, b: {} });
  const opener = card("a");
  opener.focus();
  await hostPanel({ kind: "chat", slug: "atlas", threadId: "main" });
  assert.equal(found(".kin-hp"), 0);
  await act(async () => panel.openHelperPanel(openFor(members, "a"), opener));
  assert.equal(found(".kin-hp"), 1);
  assert.equal(found(".kin-hp-sheet"), 0, "beside the chat on a desktop");
  assert.equal(document.activeElement === q(".kin-hp"), true, "the focus goes in");
  await key(q(".kin-hp")!, "Escape");
  assert.equal(panel.helperPanelNow(), null);
  assert.equal(document.activeElement === opener, true, "and returns to the card");
  await settle(260);
  assert.equal(found(".kin-hp"), 0, "after its leave");
});

test("the close button does the same; a panel for another conversation is not drawn and is closed", async () => {
  const members = [sub("a")];
  world(members, { a: {} });
  const opener = card("a");
  await hostPanel({ kind: "chat", slug: "atlas", threadId: "main" });
  await act(async () => panel.openHelperPanel(openFor(members, "a"), opener));
  await click(button("Close the helper's panel"));
  assert.equal(panel.helperPanelNow(), null);
  assert.equal(document.activeElement === opener, true);
  await settle(260);
  await act(async () => panel.openHelperPanel(openFor(members, "a", { threadId: "elsewhere" }), opener));
  await settle(260);
  assert.equal(found(".kin-hp"), 0, "not this conversation's");
  assert.equal(panel.helperPanelNow(), null, "so it is closed: it would come back by itself in the next chat");
});

test("in a room the panel is the room's, and a chat's host leaves it alone", async () => {
  const members = [sub("a")];
  world(members, { a: {} });
  await act(async () => panel.openHelperPanel(openFor(members, "a", { roomId: "room-1" }), null));
  await hostPanel({ kind: "room", roomId: "room-1" });
  assert.equal(found(".kin-hp"), 1);
  assert.equal(q(".kin-hp-slot")!.hasAttribute("data-room"), true);
  await hostPanel({ kind: "room", roomId: "room-2" });
  await settle(260);
  assert.equal(found(".kin-hp"), 0, "another room's");
});

test("on a phone it is a sheet over a dim: Back and Escape and the dim close it, and Tab stays inside", async () => {
  onPhone = true;
  const members = [sub("a")];
  world(members, { a: {} });
  const opener = card("a");
  await hostPanel({ kind: "chat", slug: "atlas", threadId: "main" });
  await act(async () => panel.openHelperPanel(openFor(members, "a"), opener));
  assert.equal(found(".kin-hp-sheet .kin-hp[data-phone]"), 1);
  assert.equal(found(".kin-hp-handle"), 1, "a handle to drag it down");
  assert.equal(runBackGuard(), true, "the browser's Back is the sheet's");
  assert.equal(panel.helperPanelNow(), null, "it closed instead of leaving the chat");
  await act(async () => panel.openHelperPanel(openFor(members, "a"), opener));
  await act(
    async () => void window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", cancelable: true })),
  );
  assert.equal(panel.helperPanelNow(), null, "Escape, wherever the focus is");
  await act(async () => panel.openHelperPanel(openFor(members, "a"), opener));
  await click(q(".kin-hp-scrim"));
  assert.equal(panel.helperPanelNow(), null, "a tap on the dim");
});

test("the phone's sheet is a dialog: the page under it is out of reach, and Escape is never Stop's", async () => {
  onPhone = true;
  const members = [sub("a")];
  world(members, { a: {} });
  // Brought back by a reload: no card opened it, and the focus still goes in.
  panel.openHelperPanel(openFor(members, "a"));
  await hostPanel({ kind: "chat", slug: "atlas", threadId: "main" });
  assert.equal(q(".kin-hp")!.getAttribute("role"), "dialog");
  assert.equal(q(".kin-hp")!.getAttribute("aria-modal"), "true");
  assert.equal(m.hasOpenOverlay(), true, "two presses of Escape don't reach the bot's Stop");
  assert.equal(host.hasAttribute("inert") || (host as any).inert === true, true);
  assert.equal(document.activeElement === q(".kin-hp"), true);
  await key(q(".kin-hp")!, "Escape");
  assert.equal(panel.helperPanelNow() === null, true);
  assert.equal(host.hasAttribute("inert") || (host as any).inert === true, false, "and back in reach");
  await settle(260);
  assert.equal(m.hasOpenOverlay(), false);
});

test("on a phone the answers to its request stay at the foot of the sheet, deaf while the request is new", async () => {
  const members = [sub("vultr", { status: "waiting" })];
  world(members, {
    vultr: {
      shell: childShell("vultr", { pendingRuntimeRequest: { id: "rq", kind: "command", blocking: true } }),
      items: [approval()],
      requests: { rq: live("rq") },
    },
  });
  await mount(openFor(members), { phone: true });
  assert.equal(found(".kin-hp-bar [data-decision=accept]"), 1);
  assert.equal(found(".kin-hp-scroll [data-decision]"), 0);
  assert.equal(q(".kin-hp-bar")!.hasAttribute("inert"), true);
  await settle(540);
  assert.equal(q(".kin-hp-bar")!.hasAttribute("inert"), false);
  await click(q(".kin-hp-bar [data-decision=accept]"));
  await settle(20);
  assert.deepEqual(
    answers().map((command) => command.requestId),
    ["rq"],
  );
});

test("leaving for a page without helpers closes the panel: it does not come back by itself with the chat", async () => {
  const members = [sub("a")];
  world(members, { a: {} });
  await hostPanel({ kind: "chat", slug: "atlas", threadId: "main" });
  await act(async () => panel.openHelperPanel(openFor(members, "a"), card("a")));
  await act(async () => root.render(h("p", null, "Home")));
  await settle();
  assert.equal(panel.helperPanelNow() === null, true);
  // One chat's host giving way to another's is the same place.
  await act(async () =>
    root.render(h(m.WorkRows.Provider, { value: [] }, h(HelperPanelHost, { key: "1", scope: scopeMain }))),
  );
  await act(async () => panel.openHelperPanel(openFor(members, "a"), card("a")));
  await act(async () =>
    root.render(h(m.WorkRows.Provider, { value: [] }, h(HelperPanelHost, { key: "2", scope: scopeMain }))),
  );
  await settle();
  assert.equal(panel.helperPanelNow()?.id, "a");
});

test("the focus stays in the panel when the control under it goes: a row of the list, the last arrow", async () => {
  const many = Array.from({ length: 10 }, (_, at) => sub(`h${at}`, { id: `item-h${at}`, ordinal: 10 + at }));
  world(many, Object.fromEntries(many.map((item) => [item.subagentId, {}])));
  await hostPanel(scopeMain);
  await act(async () => panel.openHelperPanel(openFor(many, null), card("h0")));
  const row = all(".kin-hp-row")[2]!;
  row.focus();
  await click(row);
  await settle(20);
  assert.equal(panel.helperPanelNow()?.id, "h2");
  assert.equal(document.activeElement === q(".kin-hp"), true, "not on the page");
  await key(document.activeElement!, "Escape");
  assert.equal(panel.helperPanelNow() === null, true, "so Escape still closes it");
  await settle(260);
  const two = [sub("a"), sub("b")];
  world(two, { a: {}, b: {} });
  await act(async () => panel.openHelperPanel(openFor(two, "a"), card("a")));
  const next = button("Next helper")!;
  next.focus();
  await click(next);
  assert.equal(panel.helperPanelNow()?.id, "b");
  assert.equal(document.activeElement === button("Next helper"), true, "the end of the team takes no focus away");
});

test("beside a chat with too little room the panel floats instead of squeezing it", async () => {
  const members = [sub("a")];
  world(members, { a: {} });
  let room = 900;
  Object.defineProperty(host, "clientWidth", { configurable: true, get: () => room });
  await hostPanel(scopeMain);
  const reopen = async () => {
    await act(async () => panel.closeHelperPanel());
    await settle(260);
    await act(async () => panel.openHelperPanel(openFor(members, "a"), card("a")));
    return q(".kin-hp-slot")!.hasAttribute("data-floats");
  };
  assert.equal(await reopen(), false);
  room = 700;
  assert.equal(await reopen(), true);
  const css = await readFile(join(src, "conversation.css"), "utf8");
  assert.match(css, /container: kin-conv-head \/ inline-size/, "the chat's head gives up its chips by its own width");
});

test("off screen or in a hidden tab nothing loops: the panel says it is asleep", async () => {
  const members = [sub("a")];
  await mount(openFor(members));
  assert.equal(q(".kin-hp")!.getAttribute("data-awake"), "true");
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
  await act(async () => void document.dispatchEvent(new window.Event("visibilitychange")));
  assert.equal(q(".kin-hp")!.getAttribute("data-awake"), "false");
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  await act(async () => void document.dispatchEvent(new window.Event("visibilitychange")));
  assert.equal(q(".kin-hp")!.getAttribute("data-awake"), "true");
});

test("the stylesheet pauses every loop when asleep, stops motion under reduced motion, and keeps targets at 44 px on a phone", async () => {
  const css = await readFile(join(src, "helper-panel.css"), "utf8");
  assert.match(css, /\.kin-hp\[data-awake="false"\] \*[\s\S]*animation-play-state: paused !important/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.kin-hp \*[\s\S]*animation: none !important/);
  const phone = css.slice(css.indexOf("@media (pointer: coarse), (max-width: 760px)"));
  for (const selector of [".kin-hp-icon", ".kin-hp-back", ".kin-hp-step-row", ".kin-hp-file-row", ".kin-hp-row"])
    assert.ok(phone.slice(0, 1400).includes(selector), `${selector} is a target on a phone`);
  assert.match(phone, /width: 44px;\s*height: 44px/);
  assert.match(css, /min-height: 44px/);
  assert.match(css, /kin-hp-in 280ms/);
  assert.match(css, /kin-hp-out 200ms/);
  assert.match(css, /kin-hp-roll 120ms/);
  assert.match(css, /kin-hp-face 180ms/);
});

// ---------- the words ----------
test("in Portuguese the panel speaks of ajudantes and passos, and no word of English is left on it", async () => {
  setLocale("pt-BR");
  const members = [sub("a", { progress: "…escrevendo" })];
  const items = [
    turn("s1", 1, "web_search", { query: "preço" }),
    turn("s2", 2, "command_execution", { input: "ls", output: "x", exitCode: 0 }),
    turn("s3", 3, "file_change", { fileName: "a.md", additions: 1, deletions: 0, diffStr: "@@ -1 +1 @@\n-a\n+b" }),
    turn("w", 4, "assistant_message", { text: "Escrevendo", streaming: true, status: "running" }),
  ];
  world(members, { a: { items } });
  await mount(openFor(members));
  await settle(400);
  for (const row of all("button.kin-hp-step-row")) await click(row); // the technical detail too
  const words = text();
  for (const expected of [
    /Ajudante de Atlas/,
    /Escrevendo a resposta/,
    /Atlas pediu/,
    /Passos/,
    /3 feitos/,
    /Pesquisou na internet/,
    /Executou um comando/,
    /Mudou um arquivo/,
    /Escrevendo agora/,
    /Trabalho/,
    /Resultado/,
    /Arquivos/,
    /Para mudar algo, fale com Atlas/,
    /Abrir conversa/,
    /Parar/,
  ])
    assert.match(words, expected);
  for (const english of [
    /Helper of/,
    /Steps/,
    /asked/,
    /Searched/,
    /Open conversation/,
    /Stop\b/,
    /Writing now/,
    /Result\b/,
    /Files\b/,
    /done\b/,
    /\bCommand\b/,
    /\bOutput\b/,
    /\bCopy\b/,
  ])
    assert.doesNotMatch(words, english, `${english} is English`);
  assert.equal(button("Fechar o painel do ajudante") !== undefined, true);
  assert.equal(q(".kin-hp")!.getAttribute("aria-label"), "A, ajudante de Atlas");
  await click(q('[role="tab"][id$="-tab-files"]'));
  assert.match(text(), /a\.md/);
  assert.match(text(), /\+1/);
});

const panelKeys = (source: string) =>
  [...source.matchAll(/^\s*"(panel\.[^"]+)":/gm)].map((match) => match[1]).toSorted();
test("every panel key has both languages, and a long name or request breaks instead of overflowing", async () => {
  const en = await readFile(join(src, "../../shared/i18n/en/helperPanel.mts"), "utf8");
  const pt = await readFile(join(src, "../../shared/i18n/pt-BR/helperPanel.mts"), "utf8");
  assert.deepEqual(panelKeys(pt), panelKeys(en));
  assert.ok(panelKeys(en).length > 90);
  const css = await readFile(join(src, "helper-panel.css"), "utf8");
  for (const selector of [
    ".kin-hp-name",
    ".kin-hp-asked-text",
    ".kin-hp-step-words",
    ".kin-hp-text",
    ".kin-says",
    ".kin-hp-answer",
    ".kin-hp-file-name",
  ]) {
    const rule = css.slice(css.indexOf(`${selector} {`), css.indexOf("}", css.indexOf(`${selector} {`)));
    assert.match(rule, /overflow-wrap: anywhere/, `${selector} breaks long words`);
  }
  assert.match(css, /\.kin-hp-foot-text \{[^}]*flex: 1 1 150px/, "the footer's words wrap beside the buttons");
});
