// (#63) One test per way Needs you and approvals have gone wrong in the apps we studied. Each class names the
// issue it came from, and fails if the behaviour that prevents it is taken out. The cards are the app's real React
// components over the real store; only the RPC transport is mocked. Pure rules (what is listed, what is stale) are
// read from the same modules the page uses.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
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
const window = domWindow(new Window({ url: "http://needs-classes.test" }));
for (const key of [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "Element",
  "Node",
  "Event",
  "MouseEvent",
  "localStorage",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "IntersectionObserver",
])
  Object.defineProperty(globalThis, key, {
    value: window[key as keyof typeof window],
    configurable: true,
    writable: true,
  });
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.getComputedStyle = (element) => window.getComputedStyle(element);
const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  define: { "process.env.NODE_ENV": '"development"' },
  plugins: [
    {
      name: "needs-classes-entry",
      resolveId: (id) => (id.endsWith("virtual:needs-classes") ? "\0needs-classes" : undefined),
      load: (id) =>
        id === "\0needs-classes"
          ? `
      export { createElement, act } from "react";
      export { createRoot } from "react-dom/client";
      export { ApprovalCard } from ${JSON.stringify(`${src}components/Cards.tsx`)};
      export { ApprovalFrame } from ${JSON.stringify(`${src}components/kinbot/ApprovalFrame.tsx`)};
      export { ApprovalSlot } from ${JSON.stringify(`${src}components/kinbot/approvalKeys.ts`)};
      export { useApp } from ${JSON.stringify(`${src}store.ts`)};
      export { t3 } from ${JSON.stringify(`${src}lib/t3.ts`)};
      export { useApprovalRules } from ${JSON.stringify(`${src}lib/kinbot/approvalRules.ts`)};
      export { needsItems, waitingOnBots, requestKindOf, ORPHAN_MS } from ${JSON.stringify(`${src}lib/kinbot/needsYou.ts`)};
      export { workState } from ${JSON.stringify(`${src}lib/workOverview.ts`)};
      export { approvalOptions } from ${JSON.stringify(`${src}lib/runtimeRequests.ts`)};
      export { staleKind } from ${JSON.stringify(`${src}lib/kinbot/staleRequests.ts`)};
      export { sameApproval } from ${JSON.stringify(`${src}lib/kinbot/approvalGuard.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:needs-classes", write: false },
});
const entry = entryChunk(bundle);
const testDir = await mkdtemp(join(tmpdir(), "bot-needs-classes-"));
const testEntry = join(testDir, "components.mjs");
await writeFile(testEntry, entry.code);
// The bundle is untyped here on purpose: the harness is the same one runtime-cards.test.mts uses.
const lib: any = await import(pathToFileURL(testEntry).href);
const {
  createElement: h,
  act,
  createRoot,
  ApprovalCard,
  ApprovalFrame,
  ApprovalSlot,
  useApp,
  t3,
  useApprovalRules,
  needsItems,
  waitingOnBots,
  requestKindOf,
  ORPHAN_MS,
  workState,
  approvalOptions,
  staleKind,
  sameApproval,
} = lib;
after(async () => {
  for (const channel of channels) {
    channel.port1.close();
    channel.port2.close();
  }
  await window.happyDOM.close();
  await rm(testDir, { recursive: true });
});

let root: any,
  host: HTMLElement,
  calls: { tag: string; payload: any }[],
  transport: (tag: string, payload: any) => Promise<unknown>;
beforeEach(() => {
  calls = [];
  transport = () => new Promise(() => {});
  t3.call = (tag: string, payload: any) => {
    calls.push({ tag, payload });
    return transport(tag, payload);
  };
  globalThis.fetch = (() => Promise.reject(new Error("HTTP is outside this test"))) as typeof fetch;
  useApp.setState({ bots: {}, historicalBots: {}, threads: {}, threadData: {}, toast: null, offline: false });
  useApprovalRules.setState({ rules: {}, decisions: {}, loaded: true });
  host = document.createElement("main");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

const NOW = Date.parse("2026-01-10T15:00:00.000Z");
const MIN = 60_000;
const HOUR = 60 * MIN;
const ago = (ms: number) => new Date(NOW - ms).toISOString();
/** For what the cards read off the real clock. */
const before = (ms: number) => new Date(Date.now() - ms).toISOString();
const atlas = {
  slug: "atlas",
  name: "Atlas",
  projectId: "p-atlas",
  mainThreadId: "atlas-main",
  shape: "sphere",
  color: "teal",
};
const shellOf = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  projectId: "p-atlas",
  title: id,
  status: "idle",
  activityRunStatus: null,
  activeRunId: null,
  latestRunId: "run-1",
  latestRunCompletedAt: ago(HOUR),
  updatedAt: ago(MIN),
  archivedAt: null,
  pendingRuntimeRequest: null,
  ...over,
});
/** The Work row Needs you reads for a shell, as the Work overview builds it. */
const rowOf = (shell: any) => {
  const state = workState(shell);
  return state
    ? {
        id: shell.id,
        title: shell.title,
        bot: atlas,
        inApp: true,
        ...state,
        requestKind: requestKindOf(shell.pendingRuntimeRequest?.kind),
        archived: !!shell.archivedAt,
        waitsOnBot:
          shell.pendingRuntimeRequest?.kind === "user_input" &&
          shell.pendingRuntimeRequest?.userOnly === false &&
          shell.lineage?.relationshipToParent === "subagent",
      }
    : null;
};
const needsOf = (...shells: any[]) =>
  needsItems(shells.map(rowOf).filter(Boolean), NOW, {}).map((item: any) => [item.id, item.kind]);

const approvalItem = (extra: Record<string, unknown> = {}) => ({
  id: "card-1",
  threadId: "thread-1",
  runId: "run-1",
  ordinal: 1,
  status: "waiting",
  title: "Run a thing",
  type: "approval_request",
  requestKind: "command",
  requestId: "request-1",
  prompt: "git status",
  startedAt: ago(MIN),
  completedAt: null,
  updatedAt: ago(MIN),
  ...extra,
});
const requestOf = (extra: Record<string, unknown> = {}) => ({
  id: "request-1",
  kind: "command",
  status: "pending",
  responseCapability: { type: "live", providerSessionId: "s" },
  createdAt: ago(MIN),
  ...extra,
});
const render = async (item: any, request: any, threadId = "thread-1") => {
  useApp.setState({
    bots: { atlas },
    threads: { [threadId]: shellOf(threadId) },
    threadData: {
      [threadId]: {
        loaded: true,
        runs: {},
        items: { [item.id]: item },
        requests: request ? { [request.id]: request } : {},
      },
    },
  });
  await act(async () =>
    root.render(h(ApprovalCard, { entry: { kind: "approval", id: item.id, item, request }, threadId })),
  );
};
const buttons = (scope: ParentNode = document) => [
  ...scope.querySelectorAll<HTMLButtonElement>("button[data-decision]"),
];
const decisions = (scope?: ParentNode) => buttons(scope).map((el) => el.dataset.decision);
const click = async (el: Element | undefined) => {
  assert.ok(el, "the control exists");
  await act(async () => (el as HTMLElement).click());
};
const responses = () => calls.filter((call) => call.payload?.type === "runtime-request.respond");

const frame = (props: Record<string, unknown> = {}) =>
  h(ApprovalFrame, {
    threadId: "thread-1",
    requestKind: "command",
    title: "Run a thing",
    reason: undefined,
    command: "git status",
    pending: true,
    outcome: "approved",
    options: approvalOptions(undefined),
    disabled: false,
    onAct: async () => true,
    always: h("span", { "data-always": "" }),
    ...props,
  });

const command = (prompt: string, title = "Run") => ({
  type: "approval_request",
  requestKind: "command",
  prompt,
  title,
});
const files = (prompt: string) => ({ type: "approval_request", requestKind: "file-change", prompt });
const unlabeled = (prompt: string) => ({ type: "approval_request", prompt });

// ---------- the seven classes ----------

test("class 1 (OpenBot #24909): a resolved request does not stay in Needs you", () => {
  const waiting = shellOf("chat-a", {
    status: "waiting",
    activityRunStatus: "waiting",
    activeRunId: "run-2",
    pendingRuntimeRequest: { id: "r1", kind: "command", blocking: true },
  });
  assert.deepEqual(needsOf(waiting), [["chat-a", "approval"]], "while it waits it is listed");
  // T3 clears the shell's pending request the moment it is answered, wherever it was answered.
  const answered = shellOf("chat-a", { status: "idle", latestRunCompletedAt: ago(0), pendingRuntimeRequest: null });
  assert.deepEqual(needsOf(answered), [], "answered: gone");
  // An archived thread's request isn't waiting on anyone either, whatever its shell still says.
  const archived = shellOf("chat-b", {
    archivedAt: ago(MIN),
    pendingRuntimeRequest: { id: "r2", kind: "command", blocking: true },
  });
  assert.deepEqual(needsOf(archived), []);
});

test("class 2 (OpenBot #18405): nothing waits without an item: it is in Needs you or in the list of what waits on other bots", () => {
  const helper = (userOnly?: boolean) =>
    shellOf(`helper-${String(userOnly)}`, {
      status: "waiting",
      pendingRuntimeRequest: {
        id: "h",
        kind: "user_input",
        blocking: true,
        ...(userOnly === undefined ? {} : { userOnly }),
      },
      lineage: { parentThreadId: "atlas-main", relationshipToParent: "subagent", rootThreadId: "atlas-main" },
    });
  const shells = [
    shellOf("approval", { status: "waiting", pendingRuntimeRequest: { id: "a", kind: "command", blocking: true } }),
    shellOf("question", { status: "waiting", pendingRuntimeRequest: { id: "q", kind: "user_input", blocking: true } }),
    shellOf("sign-in", { status: "waiting", pendingRuntimeRequest: { id: "s", kind: "auth_refresh", blocking: true } }),
    helper(true), // a secret only the person can give
    helper(undefined), // T3 didn't say: it stays with the person
    helper(false), // the parent bot answers it
  ];
  const rows = shells.map(rowOf).filter(Boolean);
  const listed = needsItems(rows, NOW, {}).map((item: any) => item.id);
  const apart = waitingOnBots(rows).map((item: any) => item.id);
  assert.deepEqual(apart, ["helper-false"], "only a question T3 says its bot answers is moved out");
  assert.deepEqual(
    [...listed, ...apart].toSorted(),
    shells.map((shell) => shell.id).toSorted(),
    "every thread with a request is somewhere you can see it",
  );
});

test("class 3 (OpenBot #10178): a status is not a question; a run that is only waiting on work is not in Needs you", () => {
  // `waiting` is a run status (waiting on a child, a timer, background work). Only a pending request asks something of the person.
  const onWork = shellOf("on-work", { status: "waiting", activityRunStatus: "waiting", activeRunId: "run-3" });
  const running = shellOf("running", { status: "running", activityRunStatus: "running", activeRunId: "run-4" });
  assert.deepEqual(needsOf(onWork, running), []);
  assert.equal(workState(onWork)?.group, "working");
  // The same thread, once it really asks, is.
  const asking = shellOf("on-work", {
    status: "waiting",
    activityRunStatus: "waiting",
    activeRunId: "run-3",
    pendingRuntimeRequest: { id: "ask", kind: "user_input", blocking: true },
  });
  assert.deepEqual(needsOf(asking), [["on-work", "question"]]);
  // A helper's question its bot answers is also not "yours": it is shown as waiting on a bot, never as a question for you.
  const helper = shellOf("helper", {
    status: "waiting",
    pendingRuntimeRequest: { id: "h", kind: "user_input", blocking: true, userOnly: false },
    lineage: { parentThreadId: "atlas-main", relationshipToParent: "subagent", rootThreadId: "atlas-main" },
  });
  assert.deepEqual(needsOf(helper), []);
});

test("class 4 (OpenBot #12903): a button does what it says, once, for the request on the card", async () => {
  transport = () => Promise.resolve({ sequence: 1 });
  await render(approvalItem(), requestOf());
  await click(buttons().find((el) => el.dataset.decision === "accept"));
  assert.equal(responses().length, 1, "one answer, not none and not two");
  assert.deepEqual(
    {
      tag: responses()[0].tag,
      type: responses()[0].payload.type,
      threadId: responses()[0].payload.threadId,
      requestId: responses()[0].payload.requestId,
      decision: responses()[0].payload.decision,
    },
    {
      tag: "orchestration.dispatchCommand",
      type: "runtime-request.respond",
      threadId: "thread-1",
      requestId: "request-1",
      decision: "accept",
    },
  );
  // A press that fails leaves the card answerable and says so, instead of a button that does nothing.
  calls.length = 0;
  transport = () => Promise.reject(new Error("T3 went away"));
  await render(approvalItem({ id: "card-2", requestId: "request-2" }), requestOf({ id: "request-2" }));
  await click(buttons().find((el) => el.dataset.decision === "decline"));
  assert.match(document.body.textContent ?? "", /Couldn't send your response/);
  assert.equal(
    buttons().every((el) => !el.disabled),
    true,
    "every button is pressable again",
  );
  transport = () => Promise.resolve({ sequence: 2 });
  await click(buttons().find((el) => el.dataset.decision === "decline"));
  assert.equal(responses().length, 2, "the retry went out");
  assert.equal(responses()[1].payload.decision, "decline");
});

test("class 5 (Agentes Chat #1084): an approval is never drawn without a yes", async () => {
  const unreadable = [{ decision: "mystery", label: "?" }, { label: "no decision" }, null, 4];
  for (const options of [
    undefined,
    null,
    [],
    unreadable,
    [{ decision: "acceptAlways", label: "Always" }],
    [
      { decision: "acceptForSession", label: "Session" },
      { decision: "decline", label: "No" },
    ],
  ]) {
    const parsed = approvalOptions(options);
    assert.ok(
      parsed.some((option: any) => option.decision === "accept"),
      `${JSON.stringify(options)} still has a yes`,
    );
    assert.ok(
      parsed.every((option: any) => option.decision !== "acceptAlways" && option.decision !== "acceptForSession"),
    );
  }
  // On the card itself: the empty set and an unreadable one both draw a yes.
  await render(approvalItem({ options: [] }), requestOf());
  assert.ok(decisions().includes("accept"), "empty options: Allow once");
  await act(async () => root.unmount());
  root = createRoot(host);
  await render(approvalItem({ options: unreadable }), requestOf());
  assert.ok(decisions().includes("accept") && decisions().includes("decline"), "unreadable options: yes and no");
});

test("class 6 (Agentes Chat #414): a request never expires or goes stale without saying so", async () => {
  // A deadline from T3 shows the time left, and says "answer soon" inside the warning window.
  const soon = new Date(Date.now() + 4 * MIN).toISOString();
  await render(approvalItem({ expiresAt: soon }), requestOf());
  const left = document.querySelector("[data-expiry]");
  assert.equal(left?.getAttribute("data-expiry"), "soon");
  assert.match(left?.textContent ?? "", /expires in [1-4] min.*answer soon/);
  // A deadline that has passed is said out loud, and the buttons stay for T3 to refuse rather than vanish.
  await act(async () => root.unmount());
  root = createRoot(host);
  await render(approvalItem({ expiresAt: new Date(Date.now() - MIN).toISOString() }), requestOf());
  assert.match(document.querySelector('[data-expiry="expired"]')?.textContent ?? "", /Expired/);
  // With no deadline from T3 (today's T3), a request that has waited over a day says so and can be dismissed.
  assert.equal(staleKind(requestOf(), ago(25 * HOUR), NOW), "old");
  assert.equal(staleKind(requestOf(), ago(23 * HOUR), NOW), null);
  assert.equal(staleKind(requestOf({ responseCapability: { type: "not_resumable" } }), ago(MIN), NOW), "dead");
  await act(async () => root.unmount());
  root = createRoot(host);
  await render(approvalItem({ startedAt: before(3 * 24 * HOUR) }), requestOf({ createdAt: before(3 * 24 * HOUR) }));
  const stale = document.querySelector('[data-stale="old"]');
  assert.match(stale?.textContent ?? "", /Waiting for 3 days/);
  assert.ok([...stale!.querySelectorAll("button")].some((el) => el.textContent === "Dismiss"));
  // And an answered-elsewhere or ended request is never left looking answerable.
  await act(async () => root.unmount());
  root = createRoot(host);
  await render(approvalItem({ status: "expired" }), requestOf({ status: "expired" }));
  assert.match(document.body.textContent ?? "", /Request expired/, "a receipt that says it expired");
  assert.equal(buttons().length, 0);
});

test("class 7 (Agentes Chat #198): an elicitation that is declined still has a card that says so", async () => {
  // An MCP elicitation is an approval, with buttons, while it waits.
  assert.equal(requestKindOf("mcp-elicitation"), "approval");
  const elicitation = approvalItem({
    requestKind: "mcp-elicitation",
    title: "Push the branch",
    prompt: "Push feat/x?",
    requestId: "request-1",
  });
  await render(elicitation, requestOf({ kind: "mcp-elicitation" }));
  assert.deepEqual(decisions(), ["accept", "decline"]);
  // The gateway declines it for a Never rule: the card stays in the chat as "Blocked by Never" with the reason, no buttons left.
  useApprovalRules.setState({
    decisions: { "request-1": { effect: "never", scope: { type: "app", name: "git-push" }, at: ago(0) } },
  });
  await render(
    { ...elicitation, status: "completed", decision: "decline" },
    requestOf({ kind: "mcp-elicitation", status: "resolved", decision: "decline" }),
  );
  const card = document.querySelector("section[data-state='resolved']");
  assert.ok(card, "the card is still drawn");
  assert.match(card!.textContent ?? "", /Blocked by your Never rule/, "the receipt says so");
  // The reason is one click away.
  await act(async () => card!.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click());
  assert.match(card!.querySelector("[data-rule-note]")?.textContent ?? "", /Atlas was told no, even in Full access/);
  assert.equal(buttons().length, 0);
});

// ---------- buttons on every surface ----------

test("an approval card has its buttons in the conversation, on the Needs you detail and in the phone's bottom bar", async () => {
  useApp.setState({ bots: { atlas }, threads: { "thread-1": shellOf("thread-1") } });
  // Desktop and the conversation: the buttons are in the card.
  await act(async () => root.render(frame()));
  assert.deepEqual(decisions(host), ["accept", "decline"]);
  // The phone's Needs you page hands the card a bar at the screen's bottom: the same two answers go there, not nowhere.
  const bar = document.createElement("div");
  document.body.append(bar);
  await act(async () => root.render(h(ApprovalSlot.Provider, { value: bar }, frame())));
  assert.deepEqual(decisions(bar), ["accept", "decline"], "the bar has Approve and Decline");
  assert.deepEqual(decisions(host), [], "the card leaves them to the bar rather than showing two sets");
  // Even with options T3 sent that we cannot read, the bar has a yes.
  await act(async () =>
    root.render(
      h(
        ApprovalSlot.Provider,
        { value: bar },
        frame({ options: approvalOptions([{ decision: "acceptAlways", label: "Always" }]) }),
      ),
    ),
  );
  assert.ok(decisions(bar).includes("accept"));
  bar.remove();
});

// ---------- the same action, with the same arguments ----------

test("a button answers only the request it was drawn for: if the command changed, nothing is sent", async () => {
  assert.equal(sameApproval(command("git status"), command("git status")), true);
  assert.equal(sameApproval(command("git status"), command("rm -rf /")), false);
  // The title is wording; the command, the tool and the app are the action.
  assert.equal(sameApproval(command("git status", "Check"), command("git status", "Look at the tree")), true);
  // A file change has no command: what it names is the action, so other files are another request.
  assert.equal(sameApproval(files("rm 14 snapshots"), files("rm 14 snapshots")), true);
  assert.equal(sameApproval(files("rm 14 snapshots"), files("rm 400 files")), false);
  // A request whose kind T3 left out is still compared, by its words.
  assert.equal(sameApproval(unlabeled("a"), unlabeled("b")), false);
  // An item no longer in the store is not a change (T3 refuses an unknown request on its own).
  assert.equal(sameApproval(command("git status"), undefined), true);
  transport = () => Promise.resolve({ sequence: 1 });
  const shown = approvalItem({ prompt: "git status" });
  await render(shown, requestOf());
  assert.equal(responses().length, 0);
  // T3 swaps what the request asks while the card is on screen (the store has the new item, the card still shows the old one).
  useApp.setState({
    threadData: {
      "thread-1": {
        loaded: true,
        runs: {},
        items: { "card-1": { ...shown, prompt: "rm -rf ~" } },
        requests: { "request-1": requestOf() },
      },
    },
  });
  await click(buttons().find((el) => el.dataset.decision === "accept"));
  assert.equal(responses().length, 0, "the changed request was not approved");
  assert.match(String(useApp.getState().toast?.message ?? useApp.getState().toast ?? ""), /This request changed/);
});

// ---------- T3 #26527: external, with a fallback ----------

test("T3 #26527: a helper's question that its bot never answers comes back to Needs you instead of waiting forever", () => {
  // T3 sends a delegated task's question to the bot that started it. When it never arrives, nothing else would show it: so a
  // question the bot has had for ORPHAN_MS without answering is yours too, and no longer listed as waiting on the bot.
  const helper = (minutes: number) =>
    shellOf("delegate", {
      status: "waiting",
      updatedAt: ago(minutes * MIN),
      pendingRuntimeRequest: { id: "h", kind: "user_input", blocking: true, userOnly: false },
      lineage: { parentThreadId: "atlas-main", relationshipToParent: "subagent", rootThreadId: "atlas-main" },
    });
  const fresh = [rowOf(helper(2))];
  assert.deepEqual(needsItems(fresh, NOW, {}), [], "the bot has just been asked: not yours yet");
  assert.deepEqual(
    waitingOnBots(fresh, NOW).map((waiting: any) => waiting.id),
    ["delegate"],
  );
  const late = [rowOf(helper(ORPHAN_MS / MIN + 1))];
  assert.deepEqual(
    needsItems(late, NOW, {}).map((item: any) => [item.id, item.kind]),
    [["delegate", "question"]],
  );
  assert.deepEqual(waitingOnBots(late, NOW), [], "and not listed twice");
  assert.equal(waitingOnBots(late).length, 1, "without a clock the list is as it always was");
  // Dismissing it is still possible, and an answered one is gone either way.
  assert.deepEqual(needsItems(late, NOW, { delegate: ago(0) }), []);
});
