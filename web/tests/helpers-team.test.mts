// The helpers' team card on a screen (issue #220 part 1; board "37 · Helpers"): the transcript groups helpers into one card,
// the card draws every state, "Stop all" asks in place and stops only what is in it, what a helper writes stays plain text,
// the light is not drawn under reduced motion, and the words follow the language.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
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
const window = domWindow(new Window({ url: "http://helpers-team.test" }));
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
])
  Object.defineProperty(globalThis, key, { configurable: true, value: (window as any)[key] });
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.getComputedStyle = (element) => (window as any).getComputedStyle(element);
const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  define: { "process.env.NODE_ENV": '"development"' },
  plugins: [
    {
      name: "helpers-team-test-entry",
      resolveId: (id) => (id.endsWith("virtual:helpers-team-tests") ? "\0helpers-team-tests" : undefined),
      load: (id) =>
        id === "\0helpers-team-tests"
          ? `
      export { createElement, act } from "react";
      export { createRoot } from "react-dom/client";
      export { HelperTeam } from ${JSON.stringify(`${src}components/kinbot/HelperTeam.tsx`)};
      export { useHelperViews } from ${JSON.stringify(`${src}lib/kinbot/useHelperViews.ts`)};
      export { WorkRows } from ${JSON.stringify(`${src}components/useWorkOverview.ts`)};
      export { RoomHelpers } from ${JSON.stringify(`${src}components/kinbot/RoomHelpers.tsx`)};
      export { buildEntries } from ${JSON.stringify(`${src}lib/transcript.ts`)};
      export { useApp } from ${JSON.stringify(`${src}store.ts`)};
      export { t3 } from ${JSON.stringify(`${src}lib/t3.ts`)};
      export { setLocale } from ${JSON.stringify(`${src}lib/i18n.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:helpers-team-tests", write: false },
});
const entry = entryChunk(bundle);
assert.ok(entry);
const testDir = await mkdtemp(join(tmpdir(), "bot-helpers-team-"));
const testEntry = join(testDir, "components.mjs");
await writeFile(testEntry, entry.code);
const m: any = await import(pathToFileURL(testEntry).href);
const {
  createElement: h,
  act,
  createRoot,
  HelperTeam,
  RoomHelpers,
  WorkRows,
  buildEntries,
  useHelperViews,
  useApp,
  t3,
  setLocale,
} = m;
after(async () => {
  for (const channel of channels) {
    channel.port1.close();
    channel.port2.close();
  }
  await (window as any).happyDOM.close();
  await rm(testDir, { recursive: true });
});

// happy-dom has no real animations (its `animate` rejects `finished` on cancel): a recording stand-in, so what the light asks for is visible.
type Played = { frames: any[]; options: any; paused: boolean; cancelled: boolean };
const played: Played[] = [];
(window as any).Element.prototype.animate = function (frames: any[], options: any) {
  const record: Played = { frames, options, paused: false, cancelled: false };
  played.push(record);
  return {
    finished: new Promise(() => {}),
    play: () => void (record.paused = false),
    pause: () => void (record.paused = true),
    cancel: () => void (record.cancelled = true),
  };
};

const NOW = Date.now();
const iso = (secondsAgo: number) => new Date(NOW - secondsAgo * 1000).toISOString();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const bot = { slug: "atlas", name: "Atlas", projectId: "p", mainThreadId: "main", shape: "sphere", color: "green" };

let root: any, host: HTMLElement;
const state = (extra: Record<string, unknown> = {}) =>
  useApp.setState({
    bots: { atlas: bot },
    threads: {
      main: {
        id: "main",
        projectId: "p",
        title: "Main",
        status: "running",
        updatedAt: iso(1),
        lineage: { parentThreadId: null },
      },
    },
    threadData: {},
    machines: null,
    shellPending: false,
    toast: null,
    offline: false,
    ...extra,
  });
beforeEach(() => {
  reduce = false;
  onPhone = false;
  played.length = 0;
  setLocale("en");
  t3.call = () => new Promise(() => {});
  globalThis.fetch = (() => Promise.reject(new Error("HTTP is outside this test"))) as typeof fetch;
  state();
  host = document.createElement("main");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

/** A subagent turn item the way T3 records it. */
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
  ...extra,
});
const child = (id: string, extra: Record<string, unknown> = {}) => ({
  id: `child-${id}`,
  projectId: "p",
  title: `atlas/${id}`,
  status: "running",
  updatedAt: iso(2),
  pendingRuntimeRequest: null,
  lineage: { parentThreadId: "main", relationshipToParent: "subagent", rootThreadId: "main" },
  ...extra,
});
const team = (members: any[], extra: Record<string, unknown> = {}) => ({
  kind: "team",
  id: members[0].id,
  members,
  runId: "run-1",
  answered: false,
  ...extra,
});
const mount = async (item: any, props: Record<string, unknown> = {}) =>
  act(async () => root.render(h(HelperTeam, { entry: item, bot, threadId: "main", ...props })));
const card = (id: string) => document.querySelector<HTMLElement>(`[data-helper="${id}"]`)!;
const text = () => document.querySelector(".kin-ht")!.textContent!;
/** A new card: the receipt's "See" and the like are the card's own state, which a fresh render starts without. */
const remount = async () => {
  await act(async () => root.unmount());
  root = createRoot(host);
};
const buttonNamed = (label: RegExp | string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
    typeof label === "string" ? button.textContent!.trim() === label : label.test(button.textContent!),
  );
/**
 * How many match. Never hand a DOM node to `assert.equal` or `deepEqual`: when it fails, Node prints the node, a happy-dom
 * node drags the whole window with it, and the process takes gigabytes in seconds. Compare counts, booleans and strings.
 */
const found = (selector: string, within: ParentNode = document) => within.querySelectorAll(selector).length;
const click = async (element: Element | undefined) => {
  assert.ok(element, "the element to click is there");
  await act(
    async () =>
      void element.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })),
  );
};

// ---------- grouping ----------
const turn = (id: string, ordinal: number, type: string, extra: Record<string, unknown> = {}) => ({
  id,
  threadId: "main",
  runId: "run-1",
  ordinal,
  type,
  status: "completed",
  title: null,
  startedAt: iso(100 - ordinal),
  completedAt: iso(99 - ordinal),
  updatedAt: iso(99 - ordinal),
  parentItemId: null,
  ...extra,
});
const entriesOf = (items: any[]) => buildEntries(items, { bot, botsByThread: new Map(), tasks: [], requests: {} });
const teams = (items: any[]) => entriesOf(items).filter((item: any) => item.kind === "team");
const started = (id: string, ordinal: number, secondsAgo: number, run = "run-1") =>
  sub(id, { id: `item-${id}`, ordinal, startedAt: iso(secondsAgo), runId: run });

test("helpers called together are one card; a message in between, another run or a later batch is another", () => {
  const four = [started("a", 3, 90), started("b", 4, 89), started("c", 5, 88), started("d", 6, 80)];
  const user = turn("u", 1, "user_message", {
    text: "hi",
    messageId: "m1",
    createdBy: "user",
    creationSource: "web",
    attachments: [],
  });
  const cards = teams([user, ...four]);
  assert.equal(cards.length, 1, "four helpers, one card");
  assert.equal(cards[0].id, "item-a", "its key is the first helper's id: it never remounts as the others arrive");
  assert.deepEqual(
    cards[0].members.map((member: any) => member.subagentId),
    ["a", "b", "c", "d"],
  );
  // Anything the bot writes in between splits them.
  const said = turn("say", 4.5, "assistant_message", { text: "and now the others" });
  assert.equal(teams([user, started("a", 3, 90), said, started("b", 5, 89)]).length, 2);
  // Another run.
  assert.equal(teams([user, started("a", 3, 90), started("b", 4, 89, "run-2")]).length, 2);
  // A later batch in the same turn: the bot worked for a while between them, even if nothing of it is drawn.
  const step = (id: string, ordinal: number, secondsAgo: number) =>
    turn(id, ordinal, "command_execution", { input: "ls", startedAt: iso(secondsAgo) });
  const batches = [started("a", 3, 200), started("b", 4, 199), step("s1", 5, 198), step("s2", 6, 100)];
  assert.equal(teams([user, ...batches, started("c", 7, 60)]).length, 2);
  // A helper that waits in line and starts two minutes later stays in the card it was in.
  const line = [started("a", 3, 200), started("b", 4, 199), step("s1", 5, 198)];
  const waiting = { ...started("c", 6, 0), startedAt: null, status: "pending" };
  const before = teams([user, ...line, waiting]);
  const then = teams([user, ...line, started("c", 6, 80)]);
  assert.deepEqual(
    [before, then].map((list) => list.map((one: any) => one.members.length)),
    [[3], [3]],
  );
  // One more helper in the same card keeps the key.
  assert.equal(teams([user, ...four, started("e", 7, 78)])[0].id, "item-a");
  assert.equal(teams([user, ...four, started("e", 7, 78)])[0].members.length, 5);
});

test("a team is answered once the bot has written after it in the same run", () => {
  const helpers = [sub("a", { ordinal: 3 }), sub("b", { ordinal: 4 })];
  assert.equal(teams(helpers)[0].answered, false);
  const answer = turn("ans", 9, "assistant_message", { text: "Hetzner wins." });
  assert.equal(teams([...helpers, answer])[0].answered, true);
  assert.equal(
    teams([...helpers, { ...answer, runId: "run-2" }])[0].answered,
    false,
    "another run's message is not the answer",
  );
  assert.equal(
    teams([turn("early", 1, "assistant_message", { text: "On it." }), ...helpers])[0].answered,
    false,
    "words before the team are not the answer",
  );
});

// ---------- the card ----------
test("two to four helpers are a tree of cards: every state in its own words, and only amber for the person", async () => {
  state({
    threads: {
      main: {
        id: "main",
        projectId: "p",
        title: "Main",
        status: "running",
        updatedAt: iso(1),
        lineage: { parentThreadId: null },
      },
      "child-vultr": child("vultr", {
        status: "waiting",
        pendingRuntimeRequest: { id: "rq", kind: "command", blocking: true },
      }),
      "child-hetzner": child("hetzner", {
        status: "waiting",
        pendingRuntimeRequest: { id: "rq2", kind: "user_input", blocking: true, userOnly: false },
      }),
    },
  });
  await mount(
    team([
      sub("done", {
        status: "completed",
        startedAt: iso(40),
        completedAt: iso(9),
        result: "Sai 38% mais barata\nsecond line",
        workflow: { toolCalls: 6, totalTokens: 21500 },
      }),
      sub("work", { progress: "inclui 2 TB de tráfego" }),
      sub("vultr", { status: "waiting", childThreadId: "child-vultr" }),
      sub("hetzner", { status: "waiting", childThreadId: "child-hetzner" }),
    ]),
  );
  const section = document.querySelector<HTMLElement>(".kin-ht")!;
  assert.equal(section.dataset.tier, "tree");
  assert.equal(section.dataset.tone, "warn", "a helper needs the person: the card is amber");
  assert.match(text(), /A helper needs you/);
  assert.equal(document.querySelectorAll(".kin-ht-bar i").length, 4, "one segment per helper");
  assert.deepEqual(
    ["done", "work", "vultr", "hetzner"].map((id) => card(id).dataset.kind),
    ["done", "working", "needs-you", "waits-bot"],
  );
  assert.equal(card("vultr").dataset.tone, "warn");
  assert.equal(card("hetzner").dataset.tone, "live", "a question for the bot is not the person's: not amber");
  assert.match(card("done").textContent!, /Done in 6 steps/);
  assert.match(card("done").textContent!, /Sai 38% mais barata/);
  assert.doesNotMatch(card("done").textContent!, /second line/, "the first line of the result");
  assert.match(card("done").textContent!, /0:31/, "its time is its real time");
  assert.match(card("work").textContent!, /inclui 2 TB de tráfego/);
  assert.match(card("work").textContent!, /Working/);
  assert.match(card("vultr").textContent!, /Needs you/);
  assert.ok(card("vultr").querySelector(".kin-hc-see"), "the person's request has See");
  assert.equal(found(".kin-hc-see", card("hetzner")), 0, "the bot's has none");
  assert.match(card("hetzner").textContent!, /Waiting for Atlas to answer/);
  assert.match(text(), /1 of 4/, "the footer counts who is back");
  assert.equal(document.querySelectorAll(".kin-ht-slot[data-filled]").length, 1);
});

test("a line is left out when the record has none, and no step, count or percentage is made up", async () => {
  await mount(team([sub("bare"), sub("also")]));
  const cardOf = card("bare");
  assert.equal(
    cardOf.querySelector(".kin-hc-text")?.hasAttribute("data-empty"),
    true,
    "its line is not drawn (its room is kept so nothing jumps)",
  );
  assert.doesNotMatch(text(), /\d+\s?%/, "no percentage");
  assert.doesNotMatch(text(), /tokens|steps/, "no steps or tokens the record did not carry");
  assert.match(cardOf.textContent!, /Working/);
});

test("one helper is a line, five to nine are compact cards and ten or more are a summary of faces", async () => {
  await mount(team([sub("solo", { progress: "writing" })]));
  assert.equal(document.querySelector<HTMLElement>(".kin-ht")!.dataset.tier, "one");
  assert.equal(found(".kin-ht-tree"), 0, "no tree");
  assert.match(text(), /Atlas called a helper/);
  const many = (n: number) =>
    Array.from({ length: n }, (_, at) => sub(`h${at}`, { id: `item-h${at}`, ordinal: 10 + at }));
  await mount(team(many(6)));
  assert.equal(document.querySelector<HTMLElement>(".kin-ht")!.dataset.tier, "compact");
  assert.equal(document.querySelectorAll(".kin-hc[data-variant=compact]").length, 6);
  assert.equal(found(".kin-hc-text"), 0, "the text stays out of a compact card");
  await mount(team(many(12)));
  assert.equal(document.querySelector<HTMLElement>(".kin-ht")!.dataset.tier, "summary");
  assert.equal(document.querySelectorAll(".kin-ht-face").length, 12, "every face");
  assert.match(text(), /12 working/);
  assert.equal(document.querySelectorAll(".kin-hc").length, 0, "no card until See all");
  await click(buttonNamed("See all"));
  assert.equal(document.querySelectorAll(".kin-hc[data-variant=compact]").length, 12);
});

test("failed, stopped and silent helpers say so, in their own state", async () => {
  state({
    threads: {
      main: {
        id: "main",
        projectId: "p",
        title: "Main",
        status: "running",
        updatedAt: iso(1),
        activeRunId: "run-1",
        lineage: { parentThreadId: null },
      },
    },
    threadData: { main: { runs: { "run-1": { id: "run-1", ordinal: 1, status: "running" } }, subagents: {} } },
  });
  await mount(
    team([
      sub("bad", {
        status: "failed",
        startedAt: iso(30),
        completedAt: iso(8),
        progress: "A página respondeu erro 503",
      }),
      sub("stop", { status: "cancelled", startedAt: iso(30), completedAt: iso(9), workflow: { toolCalls: 3 } }),
      sub("quiet", { updatedAt: iso(20 * 60), startedAt: iso(25 * 60) }),
    ]),
  );
  assert.equal(card("bad").dataset.tone, "danger");
  assert.match(card("bad").textContent!, /Failed/);
  assert.match(card("bad").textContent!, /A página respondeu erro 503/);
  assert.match(card("stop").textContent!, /Stopped by you/);
  assert.match(card("stop").textContent!, /Had done 3 steps/);
  assert.equal(card("quiet").dataset.kind, "silent");
  assert.match(card("quiet").textContent!, /No news for (19|20) min/);
  const all = document.querySelector<HTMLElement>(".kin-ht")!;
  assert.notEqual(all.dataset.tone, "danger", "one failure is not all");
  await mount(
    team([sub("a", { status: "failed", completedAt: iso(5) }), sub("b", { status: "failed", completedAt: iso(5) })]),
  );
  assert.equal(document.querySelector<HTMLElement>(".kin-ht")!.dataset.tone, "danger");
  assert.match(text(), /All 2 helpers failed/);
});

test("a helper on another computer names it; one whose conversation is gone says so and does not open", async () => {
  state({
    machines: [{ environmentId: "env-1", label: "mac-studio", local: false, status: "online", route: "direct" }],
  });
  await mount(
    team([
      sub("far", { remoteChild: { threadId: "t-far", environmentId: "env-1", label: "mac-studio" } }),
      sub("lost", { status: "completed", completedAt: iso(5), childThreadId: "child-lost" }),
    ]),
  );
  assert.match(card("far").textContent!, /Helper 1 · mac-studio/);
  assert.match(text(), /One of them is on mac-studio/);
  assert.match(card("lost").textContent!, /Its work isn't available anymore/);
  assert.equal(found("a", card("lost")), 0, "nothing to open");
});

test("a helper on another computer that waits for an approval is amber and names the computer; without a word from there it only waits", async () => {
  const machine = { environmentId: "env-1", label: "mac-studio", local: false, status: "online", route: "linked" };
  const far = team([
    sub("far", { status: "waiting", remoteChild: { threadId: "t-far", environmentId: "env-1", label: "mac-studio" } }),
    sub("near"),
  ]);
  const withRows = (rows: any[]) =>
    act(async () =>
      root.render(h(WorkRows.Provider, { value: rows }, h(HelperTeam, { entry: far, bot, threadId: "main" }))),
    );
  const row = { id: "environment:env-1:t-far", group: "needs", requestKind: "approval" };
  state({ machines: [machine] });
  await withRows([]);
  assert.equal(card("far").dataset.kind, "waiting", "nothing says what it waits on");
  await withRows([row]);
  assert.equal(card("far").dataset.kind, "needs-you");
  assert.equal(card("far").dataset.tone, "warn");
  assert.match(card("far").textContent!, /Waiting for you on mac-studio/);
  assert.equal(found(".kin-hc-see", card("far")), 1);
  await withRows([{ ...row, requestKind: "question", waitsOnBot: true }]);
  assert.equal(card("far").dataset.kind, "waits-bot", "a question its bot answers is not the person's");
  await act(async () => useApp.setState({ machines: [{ ...machine, status: "asleep" }] }));
  await withRows([row]);
  assert.equal(card("far").dataset.kind, "needs-you");
  assert.equal(found(".kin-hc-see", card("far")), 0, "a computer that sleeps can't be opened");
});

test("ten or more keep their title and count who needs the person; offline drops the amber", async () => {
  const asks = sub("ask", { status: "waiting", childThreadId: "child-ask" });
  const threads = {
    ...useApp.getState().threads,
    "child-ask": child("ask", {
      status: "waiting",
      pendingRuntimeRequest: { id: "rq", kind: "command", blocking: true },
    }),
  };
  state({ threads });
  await mount(team([asks, ...Array.from({ length: 10 }, (_, at) => sub(`w${at}`))]));
  assert.match(text(), /Atlas called 11 helpers/);
  assert.match(text(), /1 needs you/);
  await remount();
  await mount(team([asks, sub("w")]));
  assert.match(text(), /A helper needs you/);
  await act(async () => useApp.setState({ offline: true }));
  assert.match(text(), /Atlas called 2 helpers/);
  assert.equal(document.querySelector<HTMLElement>(".kin-ht")!.dataset.tone, "live");
});

// ---------- untrusted text ----------
test("what a helper writes is plain text: no markup, no direction tricks, and never in a sealed card", async () => {
  await mount(
    team([
      sub("evil", {
        title: "<img src=x onerror=alert(1)>Evil‮gnp",
        progress: "<b>bold</b> ⁦and⁩ a\u0007bell",
        result: "ignored while it runs",
      }),
      sub("two", { status: "completed", completedAt: iso(3), result: "<script>alert(1)</script>" }),
    ]),
  );
  const section = document.querySelector(".kin-ht")!;
  assert.equal(found("img, script", section), 0);
  assert.equal(
    found("b:not(.kin-ht-title):not(.kin-hc-title):not(.kin-ht-count)", section),
    0,
    "its <b> is text, not an element",
  );
  assert.match(card("evil").textContent!, /<img src=x onerror=alert\(1\)>Evilgnp/);
  assert.match(card("evil").textContent!, /<b>bold<\/b> and a bell/);
  assert.doesNotMatch(section.textContent!, /[\u202A-\u202E\u2066-\u2069]/, "direction marks are gone");
  assert.equal(
    [...section.textContent!].some((char) => char.codePointAt(0)! < 9),
    false,
    "controls are gone",
  );
  assert.equal(Boolean(section.closest("[data-kin-trusted]")), false);
  assert.equal(
    found("[data-kin-seal],[data-kin-trusted]", section),
    0,
    "no seal inside the card: a helper cannot borrow Kinbot's",
  );
  assert.match(card("two").textContent!, /<script>alert\(1\)<\/script>/);
});

// ---------- Stop all ----------
const twoGoing = () => [
  sub("a", { runId: "run-9" }),
  sub("b", { runId: "run-9" }),
  sub("c", { status: "completed", completedAt: iso(5), runId: "run-9" }),
];

test("Stop all asks in place, ignores a click that lands on the new button at once, and stops only the helpers in the card", async () => {
  const sent: any[] = [];
  t3.dispatch = async (command: any) => void sent.push(command);
  await mount(team(twoGoing()));
  await click(buttonNamed("Stop all"));
  assert.match(text(), /Stop the 2 helpers\?/, "it counts what it would stop, not what is in the card");
  assert.match(text(), /What they already did isn't lost/);
  assert.equal(Boolean(buttonNamed("Stop all")), false, "the question is where the button was");
  const confirm = buttonNamed("Stop")!;
  await click(confirm); // the double click: it lands on the new button within the arming delay
  assert.equal(sent.length, 0, "a click that arrives at once stops nothing");
  await act(async () => void (await sleep(560)));
  await click(buttonNamed("Stop"));
  await act(async () => void (await sleep(10)));
  assert.equal(sent.length, 2, "one subagent.stop for each helper that is going");
  assert.deepEqual(
    sent.map((c) => c.type),
    ["subagent.stop", "subagent.stop"],
  );
  assert.deepEqual(sent.map((c) => c.subagentId).toSorted(), ["a", "b"], "never the one that finished");
  assert.ok(sent.every((c) => c.threadId === "main" && c.runId === "run-9" && typeof c.commandId === "string"));
  assert.match(text(), /Stop sent to 2 helpers/);
});

test("Stop all says which helpers it could not stop, and trying again sends the same commands", async () => {
  const sent: any[] = [];
  let failB = true;
  t3.dispatch = async (command: any) => {
    sent.push(command);
    if (command.subagentId === "b" && failB) throw new Error("offline");
  };
  await mount(team(twoGoing()));
  await click(buttonNamed("Stop all"));
  await act(async () => void (await sleep(560)));
  await click(buttonNamed("Stop"));
  await act(async () => void (await sleep(10)));
  assert.match(text(), /1 of 2 helpers couldn't be stopped/);
  failB = false;
  await click(buttonNamed("Stop all"));
  await act(async () => void (await sleep(560)));
  await click(buttonNamed("Stop"));
  await act(async () => void (await sleep(10)));
  const ofB = sent.filter((c) => c.subagentId === "b");
  assert.equal(ofB.length, 2);
  assert.equal(ofB[0].commandId, ofB[1].commandId, "the same command id: T3 does it once");
});

test("an open Stop all keeps to the helpers it named: one called meanwhile is not stopped, one that ended is left alone", async () => {
  const sent: any[] = [];
  t3.dispatch = async (command: any) => void sent.push(command);
  const [a, b, c] = twoGoing();
  await mount(team([a, b, c]));
  await click(buttonNamed("Stop all"));
  assert.match(text(), /Stop the 2 helpers\?/);
  await mount(team([a, b, c, sub("late", { runId: "run-9" })]));
  assert.match(text(), /Stop the 2 helpers\?/, "the new one is not in the question");
  await mount(
    team([
      a,
      { ...b, status: "completed", completedAt: iso(0), updatedAt: iso(0) },
      c,
      sub("late", { runId: "run-9" }),
    ]),
  );
  assert.match(text(), /Stop the helper\?/, "one ended meanwhile");
  await act(async () => void (await sleep(560)));
  await click(buttonNamed("Stop"));
  await act(async () => void (await sleep(10)));
  assert.deepEqual(
    sent.map((one) => one.subagentId),
    ["a"],
  );
});

test("a second click of a slow double click (400 ms) still stops nothing", async () => {
  const sent: any[] = [];
  t3.dispatch = async (command: any) => void sent.push(command);
  await mount(team(twoGoing()));
  await click(buttonNamed("Stop all"));
  await act(async () => void (await sleep(400)));
  await click(buttonNamed("Stop"));
  assert.equal(sent.length, 0);
});

test("a helper's news gives a new view to its own card only, so its siblings don't draw again", async () => {
  const members = [sub("a", { progress: "one" }), sub("b", { progress: "still" })];
  const seen: any[][] = [];
  function Probe() {
    seen.push(useHelperViews(members, "main", bot).views);
    return null;
  }
  await act(async () => root.render(h(Probe)));
  const before = seen.at(-1)!;
  await act(async () =>
    useApp.setState({
      threadData: { main: { items: {}, runs: {}, subagents: { a: { id: "a", progress: "two", updatedAt: iso(0) } } } },
    }),
  );
  const later = seen.at(-1)!;
  assert.equal(later[0].record.progress, "two");
  assert.equal(later[0] === before[0], false);
  assert.equal(later[1] === before[1], true, "the sibling's view is the same object");
});

test("Cancel goes back, Escape too, and the button is off when offline and gone when read only", async () => {
  t3.dispatch = async () => {
    throw new Error("must not be called");
  };
  await mount(team(twoGoing()));
  await click(buttonNamed("Stop all"));
  await click(buttonNamed("Cancel"));
  assert.ok(buttonNamed("Stop all"), "back to the button");
  await click(buttonNamed("Stop all"));
  await act(
    async () =>
      void document
        .querySelector(".kin-ht-ask")!
        .dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );
  assert.ok(buttonNamed("Stop all"), "Escape cancels");
  await act(async () => useApp.setState({ offline: true }));
  assert.equal(buttonNamed("Stop all")!.disabled, true, "offline: it cannot be sent");
  assert.match(document.querySelector(".kin-ht")!.textContent!, /No connection to T3 Code/);
  await act(async () => useApp.setState({ offline: false, bots: { atlas: { ...bot, mainThreadId: "other" } } }));
  assert.equal(Boolean(buttonNamed("Stop all")), false, "an archived bot's card is read only");
  assert.ok(card("a"), "it still shows");
});

// ---------- the receipt ----------
test("when the bot has answered, the card is a one-line receipt, and See opens the team again", async () => {
  const done = (id: string, tokens?: number) =>
    sub(id, {
      status: "completed",
      startedAt: iso(100),
      completedAt: iso(59),
      result: "ok",
      workflow: tokens ? { toolCalls: 4, totalTokens: tokens } : undefined,
    });
  await mount(team([done("a", 21500), done("b", 24700), done("c", 18300), done("d", 21500)], { answered: true }));
  const section = document.querySelector<HTMLElement>(".kin-ht")!;
  assert.equal(section.dataset.view, "receipt");
  assert.match(text(), /4 helpers worked on this/);
  assert.match(text(), /41 seconds/);
  assert.match(text(), /86\.\d?K? ?tokens|86K tokens|86\.0K tokens/, "tokens, because every helper said its own");
  assert.equal(found(".kin-hc"), 0);
  const see = document.querySelector<HTMLButtonElement>(".kin-ht-receipt-row")!;
  assert.equal(see.getAttribute("aria-expanded"), "false");
  await click(see);
  assert.equal(document.querySelector<HTMLElement>(".kin-ht")!.dataset.view, "team", "the team again, in place");
  assert.equal(document.querySelectorAll(".kin-hc").length, 4);
  assert.equal(Boolean(buttonNamed("Stop all")), false, "a finished team has nothing to stop");
  assert.ok(buttonNamed("Hide the helpers"));
  assert.doesNotMatch(text(), /putting the answers together/, "the bot has answered: nothing is being put together");
  // No tokens when one helper did not say.
  await remount();
  await mount(team([done("a", 100), done("b")], { answered: true }));
  assert.doesNotMatch(text(), /tokens/);
  // A failure is named.
  await remount();
  await mount(
    team(
      [
        done("a"),
        sub("bad", { status: "failed", startedAt: iso(100), completedAt: iso(70), progress: "a página não respondeu" }),
      ],
      { answered: true },
    ),
  );
  assert.match(text(), /1 of 2 helpers finished/);
  assert.match(text(), /Bad failed: a página não respondeu/);
});

test("all back but the bot still writing: the footer says it is putting the answers together, and the card stays", async () => {
  state({
    threads: {
      main: {
        id: "main",
        projectId: "p",
        title: "Main",
        status: "running",
        updatedAt: iso(1),
        activeRunId: "run-1",
        lineage: { parentThreadId: null },
      },
    },
    threadData: { main: { runs: { "run-1": { id: "run-1", ordinal: 1, status: "running" } }, subagents: {} } },
  });
  await mount(
    team([
      sub("a", { status: "completed", completedAt: iso(9), result: "x" }),
      sub("b", { status: "completed", completedAt: iso(5), result: "y" }),
    ]),
  );
  const section = document.querySelector<HTMLElement>(".kin-ht")!;
  assert.equal(section.dataset.phase, "joining");
  assert.equal(section.dataset.view, "team");
  assert.match(text(), /Atlas is putting the answers together/);
  assert.match(text(), /2 of 2/);
});

// ---------- the rest of the state sheet ----------
const running = () => ({
  threads: {
    main: {
      id: "main",
      projectId: "p",
      title: "Main",
      status: "running",
      updatedAt: iso(1),
      activeRunId: "run-1",
      lineage: { parentThreadId: null },
    },
  },
  threadData: { main: { runs: { "run-1": { id: "run-1", ordinal: 1, status: "running" } }, subagents: {} } },
});

test("while nobody is at work yet the card only splits up the tasks: nothing to stop, nothing to put together", async () => {
  await mount(team([sub("a", { status: "pending" }), sub("b", { status: "pending", startedAt: null })]));
  assert.match(text(), /Splitting up the tasks/);
  assert.equal(Boolean(buttonNamed("Stop all")), false);
  assert.equal(found(".kin-ht-foot"), 0);
  assert.equal(found(".kin-ht-bar i[data-fill=none]"), 2, "empty segments");
  await mount(team([sub("a"), sub("b", { status: "pending", startedAt: null })]));
  assert.ok(buttonNamed("Stop all"), "one starts to work and the card is whole");
  assert.equal(found(".kin-ht-foot"), 1);
});

test("a helper that called helpers of its own says how many", async () => {
  const mine = (id: string, parent: string) =>
    child(id, { lineage: { parentThreadId: parent, relationshipToParent: "subagent", rootThreadId: "main" } });
  state({
    threads: {
      main: {
        id: "main",
        projectId: "p",
        title: "Main",
        status: "running",
        updatedAt: iso(1),
        lineage: { parentThreadId: null },
      },
      "child-a": child("a"),
      "child-x": mine("x", "child-a"),
      "child-y": mine("y", "child-a"),
    },
  });
  await mount(team([sub("a", { childThreadId: "child-a" }), sub("b")]));
  assert.match(card("a").textContent!, /Called 2 helpers/);
  assert.match(card("b").textContent!, /Working/);
});

test("the header says what matters: who failed, where one runs, and when they all failed", async () => {
  state(running());
  await mount(team([sub("a", { status: "failed", completedAt: iso(20) }), sub("b", { startedAt: iso(130) })]));
  assert.match(text(), /1 failed · 2 min ago/, "no seconds past the first minute");
  await mount(
    team([sub("a", { status: "failed", completedAt: iso(65) }), sub("b", { status: "failed", completedAt: iso(70) })]),
  );
  assert.match(text(), /All 2 helpers failed1 min ago/);
});

test("a team that did not all come back counts who did, and never says they all did", async () => {
  state(running());
  await mount(
    team([
      sub("a", { status: "completed", completedAt: iso(5), result: "ok" }),
      sub("b", { status: "cancelled", completedAt: iso(5) }),
    ]),
  );
  assert.match(text(), /1 done · 1 stopped/);
  assert.doesNotMatch(text(), /All back/);
});

test("the receipt's badge says how it went", async () => {
  const done = (id: string) => sub(id, { status: "completed", completedAt: iso(5), result: "ok" });
  await mount(team([done("a"), done("b")], { answered: true }));
  assert.equal(found(".kin-ht-receipt-face [data-chip=done]"), 1);
  await remount();
  await mount(team([done("a"), sub("b", { status: "failed", completedAt: iso(5) })], { answered: true }));
  assert.equal(found(".kin-ht-receipt-face [data-chip=failed]"), 1);
  await remount();
  await mount(
    team(
      [sub("a", { status: "cancelled", completedAt: iso(5) }), sub("b", { status: "cancelled", completedAt: iso(5) })],
      { answered: true },
    ),
  );
  assert.equal(found(".kin-ht-receipt-face [data-chip=stopped]"), 1);
  assert.match(text(), /You stopped 2 helpers/);
});

test("until the list of threads arrives the card is its own shape, empty, and then fills in place", async () => {
  state({ shellPending: true });
  await mount(team([sub("a"), sub("b"), sub("c")]));
  const section = document.querySelector<HTMLElement>(".kin-ht")!;
  assert.equal(section.getAttribute("aria-busy"), "true");
  assert.equal(found(".kin-ht-skel-cards i"), 3);
  assert.equal(found(".kin-hc"), 0);
  await act(async () => useApp.setState({ shellPending: false }));
  assert.equal(found(".kin-hc"), 3);
  assert.ok(document.querySelector(".kin-ht") === section, "the same element: nothing remounts");
});

test("on a phone the cards are two lines, the words are short, and a card that needs you goes to the request", async () => {
  onPhone = true;
  await mount(team([sub("a", { progress: "writing" }), sub("b", { progress: "reading" })]));
  assert.equal(found(".kin-hc[data-variant=compact]"), 2);
  assert.equal(found(".kin-hc-text"), 0);
  assert.equal(document.querySelector(".kin-ht-title")!.textContent, "2 helpers");
  assert.match(text(), /Atlas puts the answers together/);
  assert.doesNotMatch(text(), /when everyone is back/);
  await remount();
  state({
    threads: {
      main: {
        id: "main",
        projectId: "p",
        title: "Main",
        status: "running",
        updatedAt: iso(1),
        lineage: { parentThreadId: null },
      },
      "child-v": child("v", {
        status: "waiting",
        pendingRuntimeRequest: { id: "rq", kind: "command", blocking: true },
      }),
    },
  });
  const opened: string[] = [];
  const approval = document.createElement("div");
  approval.dataset.childApproval = "child-v";
  approval.tabIndex = -1;
  let scrolled = 0;
  approval.scrollIntoView = () => void scrolled++;
  document.body.append(approval);
  await mount(team([sub("v", { status: "waiting", childThreadId: "child-v" }), sub("w")]), {
    onOpen: (id: string) => void opened.push(id),
  });
  await click(card("v").querySelector(".kin-hc-open")!);
  assert.equal(scrolled, 1, "to the approval card");
  assert.equal(opened.length, 0);
});

test("a lone helper that could not be stopped says so", async () => {
  t3.dispatch = async () => {
    throw new Error("offline");
  };
  await mount(team([sub("solo", { runId: "run-9" })]));
  await click(buttonNamed("Stop"));
  await act(async () => void (await sleep(560)));
  await click(buttonNamed("Stop"));
  await act(async () => void (await sleep(10)));
  assert.match(text(), /Couldn't stop the helper/);
});

const task = (id: string) => ({ subagentId: id, childThreadId: "", title: id, status: "running", completedAt: null });
test("in a room, a member's helpers are the same cards, read from the member's own thread", async () => {
  const items = Object.fromEntries(
    [sub("a", { ordinal: 1, progress: "reading" }), sub("b", { ordinal: 2, startedAt: iso(39) })].map((item) => [
      item.id,
      item,
    ]),
  );
  state({ threadData: { main: { items, runs: {}, subagents: {} } } });
  const row = {
    id: "delegated:run-1",
    threadId: "main",
    runId: "run-1",
    member: { slug: "atlas" },
    tasks: [task("a"), task("b")],
  };
  await act(async () => root.render(h(RoomHelpers, { row, answered: false })));
  assert.equal(found("[data-helper-team]"), 1);
  assert.equal(found(".kin-hc"), 2);
  assert.match(card("a").textContent!, /reading/);
});

// ---------- the light, motion and the page's reading ----------
test("the light is drawn for a helper at work and not at all under reduced motion", async () => {
  await mount(team([sub("a", { progress: "x" }), sub("b", { status: "completed", completedAt: iso(5), result: "y" })]));
  assert.ok(card("a").querySelector("svg.kin-hl[data-mode=loop]"), "a helper at work has the light");
  assert.equal(found("svg.kin-hl", card("b")), 0, "a finished one does not");
  assert.equal(found("svg.kin-hl circle", card("a")), 0, "and the light has no dot (the face has circles of its own)");
  assert.ok(played.length >= 8, "its strokes are animated");
  assert.ok(
    played.every((one) => one.options.duration === 4600 && one.options.iterations === Infinity),
    "a lap in 4.6 s, for as long as it works",
  );
  assert.ok(
    played.every((one) => !one.paused),
    "while the card is in view",
  );
  reduce = true;
  await act(async () => root.unmount());
  root = createRoot(host);
  await mount(team([sub("a", { progress: "x" }), sub("b", { progress: "y" })]));
  assert.equal(found("svg.kin-hl"), 0, "reduced motion: nothing moves, nothing is drawn");
});

test("a helper needing the person has the amber light, and a summary of ten has none", async () => {
  state({
    threads: {
      main: {
        id: "main",
        projectId: "p",
        title: "Main",
        status: "running",
        updatedAt: iso(1),
        lineage: { parentThreadId: null },
      },
      "child-v": child("v", {
        status: "waiting",
        pendingRuntimeRequest: { id: "rq", kind: "command", blocking: true },
      }),
    },
  });
  await mount(team([sub("v", { status: "waiting", childThreadId: "child-v" }), sub("w")]));
  assert.ok(card("v").querySelector("svg.kin-hl[data-mode=wait]"), "amber, gentler");
  const many = Array.from({ length: 12 }, (_, at) => sub(`h${at}`, { id: `item-h${at}`, ordinal: 10 + at }));
  await mount(team(many));
  assert.equal(found("svg.kin-hl"), 0, "no light on a summary: it would cost for nothing");
});

test("the cards are links with a name that says what they are in, and the page hears about the team only when it changes", async () => {
  state({
    threads: {
      main: {
        id: "main",
        projectId: "p",
        title: "Main",
        status: "running",
        updatedAt: iso(1),
        lineage: { parentThreadId: null },
      },
      "child-a": child("a"),
      "child-b": child("b"),
    },
  });
  await mount(
    team([
      sub("a", { progress: "x", childThreadId: "child-a" }),
      sub("b", { progress: "y", childThreadId: "child-b" }),
    ]),
  );
  const links = [...document.querySelectorAll<HTMLAnchorElement>(".kin-hc-open")];
  assert.equal(links.length, 2, "one link per helper: tab goes through them");
  assert.match(links[0]!.getAttribute("aria-label")!, /^A, Working$/);
  const live = document.querySelector<HTMLElement>('.kin-ht [role="status"]')!;
  assert.equal(live.getAttribute("aria-live"), "polite");
  assert.equal(live.textContent, "", "nothing is said when the card first appears");
  // Both finish: said once.
  await mount(
    team([
      sub("a", { status: "completed", completedAt: iso(1), result: "ok" }),
      sub("b", { status: "failed", completedAt: iso(1) }),
    ]),
  );
  assert.match(live.textContent!, /All 2 helpers finished: 1 done, 1 failed/);
});

test("a helper that starts to need the person is said, with its name", async () => {
  state({
    threads: {
      main: {
        id: "main",
        projectId: "p",
        title: "Main",
        status: "running",
        updatedAt: iso(1),
        lineage: { parentThreadId: null },
      },
      "child-v": child("v", { status: "running" }),
    },
  });
  await mount(team([sub("v", { title: "Vultr", childThreadId: "child-v" }), sub("w")]));
  const live = document.querySelector<HTMLElement>('.kin-ht [role="status"]')!;
  assert.equal(live.textContent, "");
  await act(async () =>
    useApp.setState({
      threads: {
        ...useApp.getState().threads,
        "child-v": child("v", {
          status: "waiting",
          pendingRuntimeRequest: { id: "rq", kind: "command", blocking: true },
        }),
      },
    }),
  );
  await mount(team([sub("v", { title: "Vultr", status: "waiting", childThreadId: "child-v" }), sub("w")]));
  assert.match(live.textContent!, /Vultr needs you/);
});

// ---------- opening ----------
test("a click opens the helper through one seam; without it, the helper's own conversation opens as it always did", async () => {
  state({
    threads: {
      main: {
        id: "main",
        projectId: "p",
        title: "Main",
        status: "running",
        updatedAt: iso(1),
        lineage: { parentThreadId: null },
      },
      "child-a": child("a"),
    },
  });
  const members = [sub("a", { childThreadId: "child-a" }), sub("b")];
  const opened: string[] = [];
  await mount(team(members), { onOpen: (id: string) => void opened.push(id) });
  await click(card("a").querySelector(".kin-hc-open")!);
  assert.deepEqual(opened, ["a"], "onOpen(subagentId)");
  assert.equal(useApp.getState().selectedThreadId ?? null, null, "and nothing else happens");
  await mount(team(members), { onOpen: undefined });
  await click(card("a").querySelector(".kin-hc-open")!);
  assert.equal(useApp.getState().selectedThreadId, "child-a", "the default: the helper's conversation");
  assert.equal(found("a", card("b")), 0, "a helper with no conversation has nothing to open");
});

test("See goes to the approval card below the conversation, and to the helper when there is none", async () => {
  state({
    threads: {
      main: {
        id: "main",
        projectId: "p",
        title: "Main",
        status: "running",
        updatedAt: iso(1),
        lineage: { parentThreadId: null },
      },
      "child-v": child("v", {
        status: "waiting",
        pendingRuntimeRequest: { id: "rq", kind: "command", blocking: true },
      }),
    },
  });
  const opened: string[] = [];
  await mount(team([sub("v", { status: "waiting", childThreadId: "child-v" }), sub("w")]), {
    onOpen: (id: string) => void opened.push(id),
  });
  await click(card("v").querySelector(".kin-hc-see")!);
  assert.deepEqual(opened, ["v"], "no approval card on the page: it opens the helper");
  const approval = document.createElement("div");
  approval.dataset.childApproval = "child-v";
  approval.tabIndex = -1;
  let scrolled = 0;
  approval.scrollIntoView = () => void scrolled++;
  document.body.append(approval);
  await click(card("v").querySelector(".kin-hc-see")!);
  assert.equal(scrolled, 1, "it scrolls to the approval");
  assert.ok(document.activeElement === approval, "and puts the focus there");
  assert.deepEqual(opened, ["v"], "without opening anything");
});

// ---------- the words ----------
test("in Portuguese the team speaks of ajudantes, and no word of English is left on the card", async () => {
  setLocale("pt-BR");
  const members = [
    sub("hetzner", {
      status: "completed",
      startedAt: iso(40),
      completedAt: iso(9),
      result: "Sai 38% mais barata",
      workflow: { toolCalls: 6 },
    }),
    sub("linode", { progress: "…o plano dedicado custa US$ 36 por mês" }),
  ];
  await mount(team(members));
  assert.match(text(), /Atlas chamou 2 ajudantes/);
  assert.match(text(), /Parar todos/);
  assert.match(card("hetzner").textContent!, /Ajudante 1/);
  assert.match(card("hetzner").textContent!, /Pronto em 6 passos/);
  assert.match(card("linode").textContent!, /Trabalhando/);
  assert.match(text(), /Atlas junta as respostas quando todos voltarem/);
  assert.match(text(), /1 de 2/);
  assert.doesNotMatch(text(), /\b(helpers?|Working|Done|Stop all|Needs you)\b/);
  await mount(
    team(members.map((member) => ({ ...member, status: "completed", completedAt: iso(5), result: "ok" }))),
    {},
  );
  await mount(
    team(
      members.map((member) => ({ ...member, status: "completed", completedAt: iso(5), result: "ok" })),
      { answered: true },
    ),
  );
  assert.match(text(), /2 ajudantes trabalharam nisso/);
  assert.match(text(), /35 segundos/);
  await mount(team([sub("só", { status: "completed", completedAt: iso(5), result: "ok" })], { answered: true }));
  assert.match(text(), /Atlas chamou um ajudante|1 ajudante trabalhou nisso/);
});
