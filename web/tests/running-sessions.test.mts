// (#160) The conversations that keep the isolation they started with, under the switch and in a bot's Access tab: what is said of each,
// what a restart sends, and what is asked before a bot in the middle of work is stopped.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, afterEach, beforeEach, test } from "node:test";
import { MessageChannel } from "node:worker_threads";
import { Window } from "happy-dom";
import { buildAccessView } from "../../server/access-view.mts";
import { isolationPlan } from "../../server/isolation.mts";
import { buildOnce, domWindow, entryChunk } from "./support.mts";

const channels = [];
globalThis.MessageChannel = class extends MessageChannel {
  constructor() {
    super();
    channels.push(this);
  }
};
const window = domWindow(new Window({ url: "http://running-sessions.test", width: 1024, height: 800 }));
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
  "ResizeObserver",
  "IntersectionObserver",
]) {
  Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
}
globalThis.getComputedStyle = window.getComputedStyle.bind(window);
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.HTMLElement.prototype.getClientRects = function (this: HTMLElement) {
  return (this.hidden ? [] : [{ width: 32, height: 32 }]) as unknown as DOMRectList;
};

const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  define: { "process.env.NODE_ENV": '"development"' },
  plugins: [
    {
      name: "running-sessions-entry",
      resolveId: (id) => (id.endsWith("virtual:running-sessions") ? "\0running-sessions" : undefined),
      load: (id) =>
        id === "\0running-sessions"
          ? `export { createElement, act } from "react";
             export { createRoot } from "react-dom/client";
             export { IsolationSetting } from ${JSON.stringify(`${src}components/kinbot/IsolationSetting.tsx`)};
             export { AccessTab } from ${JSON.stringify(`${src}components/kinbot/AccessTab.tsx`)};
             export { useApp } from ${JSON.stringify(`${src}store.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:running-sessions", write: false },
});
const testDir = await mkdtemp(join(tmpdir(), "running-sessions-"));
const testEntry = join(testDir, "components.mjs");
await writeFile(testEntry, entryChunk(bundle).code);
const {
  createElement: h,
  act,
  createRoot,
  AccessTab,
  IsolationSetting,
  useApp,
} = await import(pathToFileURL(testEntry).href);
after(async () => {
  for (const channel of channels) {
    channel.port1.close();
    channel.port2.close();
  }
  await window.happyDOM.close();
  await rm(testDir, { recursive: true });
});

const plan = isolationPlan({
  home: "/home/sam",
  kinbotHome: "/home/sam/.kinbot",
  botsRoot: "/home/sam/.kinbot/bots",
  vaultFile: "/home/sam/.kinbot/vault.enc",
  vaultKeyFile: "/home/sam/.kinbot/.vault-key",
});
const bot = { slug: "atlas", name: "Atlas", workspaceRoot: "/home/sam/.kinbot/bots/atlas" };
const facts = { enabled: true, supported: true, active: true, error: null };
const quiet = { turn: false, asking: false, background: false };
const row = (over = {}) => ({
  threadId: "t-atlas",
  slug: "atlas",
  name: "Atlas",
  title: "Atlas",
  kind: "chat",
  reason: "open",
  program: "claude",
  work: null,
  ...over,
});
const atlas = row();
const nova = row({ threadId: "t-nova", slug: "nova", name: "Nova", title: "Trip", kind: "room", reason: "older" });
const working = row({ ...nova, work: { ...quiet, turn: true, background: true } });

let root, host;
let isolation, answer, restarted: { threads: { id: string; stop?: true }[] }[], outcome: string;
beforeEach(() => {
  isolation = { ...facts, wrappers: [], passwordSet: true };
  answer = { checked: true, sessions: [atlas, nova] };
  restarted = [];
  outcome = "ended";
  globalThis.fetch = async (url, init: RequestInit = {}) => {
    if (url === "/api/bots/atlas/access")
      return Response.json(
        buildAccessView({
          plan,
          bot,
          isolation,
          platform: "linux",
          vault: { logins: 0, tokens: 0 },
          executor: false,
          containers: false,
        }),
      );
    if (url === "/api/isolation") return Response.json(isolation);
    if (url === "/api/isolation/sessions") return answer ? Response.json(answer) : new Response("{}", { status: 500 });
    if (url === "/api/isolation/sessions/restart") {
      const body = JSON.parse(String(init.body));
      restarted.push(body);
      const ids = body.threads.map(({ id }) => id);
      if (outcome === "ended")
        answer = { ...answer, sessions: answer.sessions.filter((one) => !ids.includes(one.threadId)) };
      return Response.json({ ...answer, results: Object.fromEntries(ids.map((id) => [id, outcome])) });
    }
    if (url === "/api/approval-rules") return Response.json({ rules: {} });
    if (url === "/api/approval-decisions") return Response.json({ decisions: {} });
    if (url === "/api/isolation/criteria") return Response.json({ criteria: [], summary: "" });
    return Response.json({});
  };
  useApp.setState({
    bots: {},
    machines: [{ environmentId: "here", label: "This computer", local: true, status: "online" }],
    settings: { autoReview: true, rules: { alwaysAsk: [] } },
    executorUrl: null,
    toast: null,
    detailsTab: "access",
  });
  host = document.createElement("main");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
const show = async (element) => {
  await act(async () => root.render(element));
  await settle();
};
const page = () => document.body.textContent;
const list = () => host.querySelector("[data-sessions]")?.textContent ?? "";
const button = (label: string) =>
  [...document.querySelectorAll("button")].find((el) =>
    (el.getAttribute("aria-label") ?? el.textContent).includes(label),
  );
const press = async (label: string) => {
  const el = button(label);
  assert.ok(el, `there is a button "${label}"`);
  await act(async () => el.click());
  await settle();
};

test("under the switch, each conversation that isn't protected is named with what it lacks", async () => {
  await show(h(IsolationSetting));
  assert.match(list(), /2 conversations don't have this protection yet/);
  assert.match(list(), /Atlas.*Not protected: it runs outside the sandbox/);
  assert.match(list(), /Nova · Trip · in a room.*Partly protected/);
});

test("one that is quiet restarts at a press, and leaves the list", async () => {
  await show(h(IsolationSetting));
  await press("Restart Atlas, from Atlas");
  assert.deepEqual(restarted, [{ threads: [{ id: "t-atlas" }] }]);
  assert.doesNotMatch(list(), /Not protected:/);
  assert.match(useApp.getState().toast, /Session ended/);
});

test("a bot in the middle of work asks first, says what is lost, and cancelling sends nothing", async () => {
  answer.sessions = [atlas, working];
  await show(h(IsolationSetting));
  assert.match(list(), /It is working now/);
  await press("Restart Trip, from Nova");
  assert.deepEqual(restarted, []);
  assert.match(page(), /Stop Nova in the middle of work\?/);
  assert.match(page(), /The answer being written stops where it is/);
  assert.match(page(), /Commands and helpers running inside the conversation end/);
  assert.match(page(), /Messages in the queue, if any, wait until you send another one/);
  assert.doesNotMatch(page(), /approval waiting for you is dismissed/);
  await press("Cancel");
  assert.deepEqual(restarted, []);
  await press("Restart Trip, from Nova");
  await press("Stop and restart");
  assert.deepEqual(restarted, [{ threads: [{ id: "t-nova", stop: true }] }]);
});

test("restarting all stops only the ones asked about, or only touches the free ones", async () => {
  answer.sessions = [atlas, working];
  await show(h(IsolationSetting));
  await press("Restart all 2");
  await press("Only the free one");
  assert.deepEqual(restarted, [{ threads: [{ id: "t-atlas" }] }]);
  answer.sessions = [atlas, working];
  await act(async () => window.dispatchEvent(new window.Event("focus")));
  await settle();
  await press("Restart all 2");
  await press("Stop and restart");
  assert.deepEqual(restarted[1], { threads: [{ id: "t-atlas" }, { id: "t-nova", stop: true }] });
});

test("a restart that didn't happen is said, and the conversation stays listed", async () => {
  for (const [result, words] of [
    ["busy", /Atlas is working now, so it wasn't restarted/],
    ["ending", /Atlas is still closing/],
    ["failed", /Couldn't restart Atlas/],
  ] as const) {
    outcome = result;
    await show(h(IsolationSetting));
    await press("Restart Atlas, from Atlas");
    assert.match(useApp.getState().toast, words);
    assert.match(list(), /Atlas.*Not protected/);
  }
});

test("one that a restart can't help has no button, and neither has any while T3 isn't starting the sandbox", async () => {
  answer.sessions = [row({ reason: "never", program: "codex" }), row({ ...nova, threadId: null })];
  await show(h(IsolationSetting));
  assert.match(list(), /restarting doesn't change that/);
  assert.ok(!button("Restart"), "no button");
  await act(async () => root.unmount());
  root = createRoot(host);
  isolation.active = false;
  answer.sessions = [atlas, nova];
  await show(h(IsolationSetting));
  assert.match(list(), /Kinbot's engine isn't starting the sandbox right now/);
  assert.ok(!button("Restart"), "no button");
});

test("what couldn't be checked is said, never taken for protected, and nothing running shows nothing", async () => {
  for (const unknown of [{ checked: false, sessions: [] }, null]) {
    answer = unknown;
    await act(async () => root.unmount());
    root = createRoot(host);
    await show(h(IsolationSetting));
    assert.match(page(), /Kinbot couldn't check the conversations running now/);
  }
  answer = { checked: true, sessions: [] };
  await act(async () => root.unmount());
  root = createRoot(host);
  await show(h(IsolationSetting));
  assert.equal(host.querySelector("[data-sessions]"), null);
});

test("with isolation off, one still in the sandbox is listed without alarm", async () => {
  isolation.enabled = false;
  answer.sessions = [row({ reason: "still-isolated" })];
  await show(h(IsolationSetting));
  assert.match(list(), /1 conversation needs a restart/);
  assert.match(list(), /Still in the sandbox/);
});

test("the Access tab lists only its bot's, and its card doesn't say it is in the sandbox while one isn't", async () => {
  await show(h(AccessTab, { bot }));
  assert.match(page(), /Atlas isn't fully protected yet/);
  assert.doesNotMatch(page(), /runs in its own sandbox/);
  assert.match(list(), /1 conversation doesn't have this protection yet/);
  assert.doesNotMatch(list(), /Nova|Trip/);
  await press("Restart Atlas, from Atlas");
  assert.match(page(), /Atlas runs in its own sandbox/);
  assert.equal(host.querySelector("[data-sessions]"), null);
  answer = null;
  await act(async () => window.dispatchEvent(new window.Event("focus")));
  await settle();
  assert.doesNotMatch(page(), /runs in its own sandbox/);
  assert.match(page(), /Kinbot couldn't check what Atlas has running now/);
});
