// The Routines page (delivery 7), driven the way a person does: the page mounted for real in happy-dom, the Work
// overview's rows handed in, T3 and the gateway answered by the test. The list with each status, picking a routine,
// Save, Run now, the switch, History, the first-time state, a phone and an offline page.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, afterEach, beforeEach, mock, test } from "node:test";
import { MessageChannel } from "node:worker_threads";
import { Window } from "happy-dom";
import { buildOnce, domWindow, entryChunk } from "./support.mts";
import type { WorkRow } from "../src/lib/workOverview.ts";
import { EDITOR_PX, TITLE_MIN_PX, routinesLayout, titleRoom } from "../src/lib/kinbot/routinesLayout.ts";

// React act's browser fallback creates Node message ports in this bundled test; close them after the suite.
const channels = [];
globalThis.MessageChannel = class extends MessageChannel {
  constructor() {
    super();
    channels.push(this);
  }
};
const window = domWindow(new Window({ url: "http://routines.test", width: 1440, height: 900 }));
for (const key of [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "HTMLInputElement",
  "FormData",
  "Element",
  "Node",
  "Event",
  "MouseEvent",
  "PointerEvent",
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
      name: "routines-entry",
      resolveId: (id) => (id.endsWith("virtual:routines") ? "\0routines" : undefined),
      load: (id) =>
        id === "\0routines"
          ? `export { createElement, act } from "react";
             export { createRoot } from "react-dom/client";
             export { RoutinesPage } from ${JSON.stringify(`${src}components/kinbot/Routines.tsx`)};
             export { NeedsYouPage } from ${JSON.stringify(`${src}components/kinbot/NeedsYou.tsx`)};
             export { navigationFor, navigationUrl, readNavigation, restoreNavigation } from ${JSON.stringify(`${src}lib/navigation.ts`)};
             export { Sidebar } from ${JSON.stringify(`${src}components/Sidebar.tsx`)};
             export { WorkRows } from ${JSON.stringify(`${src}components/useWorkOverview.ts`)};
             export { useSpend } from ${JSON.stringify(`${src}lib/kinbot/spendStore.ts`)};
             export { useApp } from ${JSON.stringify(`${src}store.ts`)};
             export { subscribeTasks } from ${JSON.stringify(`${src}store/botsSlice.ts`)};
             export { receiveRoutineHealth } from ${JSON.stringify(`${src}lib/kinbot/routineHealthStore.ts`)};
             export { loadRoutineTriggers, useRoutineTriggers } from ${JSON.stringify(`${src}lib/kinbot/routineTriggers.ts`)};
             export { RoomRoutinesNote } from ${JSON.stringify(`${src}components/kinbot/RoomRoutinesNote.tsx`)};
             export { t3 } from ${JSON.stringify(`${src}lib/t3.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:routines", write: false },
});
const entry = entryChunk(bundle);
const testDir = await mkdtemp(join(tmpdir(), "routines-"));
const testEntry = join(testDir, "components.mjs");
await writeFile(testEntry, entry.code);
const {
  createElement: h,
  act,
  createRoot,
  RoutinesPage,
  NeedsYouPage,
  navigationFor,
  navigationUrl,
  readNavigation,
  restoreNavigation,
  Sidebar,
  WorkRows,
  useSpend,
  useApp,
  subscribeTasks,
  receiveRoutineHealth,
  t3,
  loadRoutineTriggers,
  useRoutineTriggers,
  RoomRoutinesNote,
} = await import(pathToFileURL(testEntry).href);
after(async () => {
  for (const channel of channels) {
    channel.port1.close();
    channel.port2.close();
  }
  await window.happyDOM.close();
  await rm(testDir, { recursive: true });
});

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
// Sunday noon in UTC: the zone is set to UTC below, so every clock on the page is exact whatever machine runs this.
const now = Date.parse("2026-12-06T12:00:00.000Z");
const ago = (ms: number) => new Date(now - ms).toISOString();
const later = (ms: number) => new Date(now + ms).toISOString();
const botOf = (slug: string, name: string, color: string, extra = {}) => ({
  slug,
  name,
  projectId: `p-${slug}`,
  mainThreadId: `${slug}-main`,
  color,
  shape: "ball",
  workspaceRoot: `/bots/${slug}`,
  notifications: true,
  model: { instanceId: "fixture", model: "idle" },
  ...extra,
});
const atlas = botOf("atlas", "Atlas", "green");
const dev = botOf("dev", "Dev", "blue");
const saude = botOf("saude", "Saúde", "pink");
const financas = botOf("financas", "Finanças", "orange");
const pesquisa = botOf("pesquisa", "Pesquisa", "violet");
const bots = { atlas, dev, saude, financas, pesquisa };

const task = (id: string, title: string, bot, over = {}) => ({
  id,
  title,
  prompt: `Do the ${title} thing.`,
  enabled: true,
  schedule: { type: "fixed_time", timeOfDay: "07:30", weekdays: [1, 2, 3, 4, 5] },
  projectId: bot.projectId,
  threadId: `own-${id}`,
  threadMode: "continue",
  workspaceStrategy: { type: "root" },
  modelSelection: { instanceId: "fixture", model: "idle" },
  runtimeMode: "approval-required",
  interactionMode: "default",
  nextRunAt: later(19 * HOUR + 30 * MIN),
  lastRunAt: ago(4 * HOUR + 30 * MIN),
  lastRunStatus: "succeeded",
  lastRunError: null,
  runCount: 42,
  createdBy: "user",
  creationSource: "web",
  ...over,
});
/** The design's Default frame: one routine in each state, in each group. */
const frame = () => [
  task("brief", "Daily brief", atlas, { threadId: "atlas-main" }),
  task("sweep", "Afternoon inbox sweep", atlas, {
    schedule: { type: "fixed_time", timeOfDay: "16:00" },
    nextRunAt: later(4 * HOUR),
  }),
  task("backups", "Check backups", dev, {
    threadId: null,
    threadMode: "new_thread",
    schedule: { type: "fixed_time", timeOfDay: "03:15", weekdays: [1, 2, 3, 4, 5] },
  }),
  task("review", "Weekly health summary", saude, {
    schedule: { type: "fixed_time", timeOfDay: "08:00", weekdays: [0] },
    nextRunAt: later(DAY - 4 * HOUR),
  }),
  task("bills", "Pay the bills", financas, {
    schedule: { type: "interval", everyMs: 30 * DAY },
    nextRunAt: "2027-01-05T09:00:00.000Z",
  }),
  task("papers", "Summarize new papers", pesquisa, {
    schedule: { type: "webhook", signature: null },
    enabled: false,
    nextRunAt: null,
    lastRunAt: "2026-12-01T09:00:00.000Z",
    webhook: { path: "hooks/r_7f3a", url: "https://bot.local/hooks/r_7f3a", hasSecret: true },
  }),
];

const row = (id: string, over: Record<string, unknown>): WorkRow =>
  ({ id, title: id, bot: atlas, inApp: true, ...over }) as WorkRow;
const rowsFor = (): WorkRow[] => [
  row("own-sweep", {
    group: "working",
    status: "Working",
    at: ago(40_000),
    facts: { kind: "routine", startedAt: ago(40_000) },
  }),
  row("run-1", {
    bot: dev,
    group: "done",
    status: "Failed",
    at: "2026-12-06T03:15:00.000Z",
    facts: { kind: "routine", error: "disk full", taskId: "backups" },
  }),
  row("own-review", {
    bot: saude,
    group: "needs",
    status: "Needs you",
    request: { kind: "inline", id: "req-review" },
    requestKind: "approval",
    at: ago(MIN),
    facts: { kind: "chat" },
  }),
];

let root, calls, tasks, rows, fetched, health;
let host: HTMLElement;
beforeEach(() => {
  useSpend.setState({ view: null, error: null });
  mock.timers.enable({ apis: ["Date"], now });
  calls = [];
  // What the gateway says about how each routine has been doing (#58): the last runs, oldest first.
  health = {
    brief: {
      missed: null,
      dots: [
        { id: "h1", at: ago(6 * DAY), state: "ok" },
        { id: "h2", at: ago(5 * DAY), state: "quiet" },
        { id: "h3", at: ago(4 * DAY), state: "failed" },
        { id: "h4", at: ago(3 * DAY), state: "missed" },
        { id: "h5", at: ago(2 * DAY), state: "duplicated" },
        { id: "h6", at: ago(DAY), state: "ok" },
      ],
    },
  };
  fetched = [];
  tasks = frame();
  rows = rowsFor();
  // T3 answers a task call with the task as it now stands, as it does.
  t3.call = async (tag, payload) => {
    calls.push({ tag, payload });
    if (tag === "scheduledTasks.upsert") {
      const existing = tasks.find((candidate) => candidate.id === payload.id);
      const next = existing
        ? { ...existing, ...payload }
        : {
            ...task(
              `new-${tasks.length}`,
              payload.title,
              bots[Object.keys(bots).find((slug) => bots[slug].projectId === payload.projectId)],
            ),
            ...payload,
            id: `new-${tasks.length}`,
            runCount: 0,
            lastRunAt: null,
          };
      return { task: next };
    }
    if (tag === "scheduledTasks.setEnabled")
      return { task: { ...tasks.find((candidate) => candidate.id === payload.id), enabled: payload.enabled } };
    if (tag === "scheduledTasks.runNow")
      return { task: { ...tasks.find((candidate) => candidate.id === payload.id), lastRunStatus: "running" } };
    if (tag === "scheduledTasks.delete") return { id: payload.id };
    return {};
  };
  t3.dispatch = async () => ({ sequence: 1 });
  globalThis.fetch = async (url, init) => {
    const target = String(url);
    fetched.push({ url: target, method: init?.method ?? "GET", body: init?.body });
    if (target.startsWith("/api/routine-alerts") && init?.method === "PUT")
      return Response.json({ task: JSON.parse(String(init.body)) });
    if (target.startsWith("/api/routine-alerts")) return Response.json({ tasks: {} });
    if (target.startsWith("/api/routine-history/latest")) return Response.json({ tasks: {} });
    if (target.startsWith("/api/routine-history/health")) return Response.json({ tasks: health, observing: true });
    if (target.startsWith("/api/routine-history/week"))
      return weekRows ? Response.json(weekRows) : Response.json({ error: "away" }, { status: 503 });
    if (target.startsWith("/api/routine-history"))
      return Response.json({
        observingSince: ago(DAY),
        incomplete: true,
        observing: true,
        rows: [
          {
            id: "e1",
            taskId: "brief",
            at: ago(4 * HOUR + 30 * MIN),
            status: "completed",
            trigger: "scheduled",
            threadId: "atlas-main",
            runId: "r1",
            source: "execution",
            state: "ok",
          },
          {
            id: "e2",
            taskId: "brief",
            at: ago(DAY + 4 * HOUR),
            status: "failed",
            trigger: "manual",
            threadId: "atlas-main",
            runId: "r0",
            source: "execution",
            state: "failed",
          },
          {
            // A run that ended with "(pass)": the gateway classifies it, the page says it was quiet.
            id: "e3",
            taskId: "brief",
            at: ago(2 * DAY + 4 * HOUR),
            status: "passed",
            trigger: "scheduled",
            threadId: "atlas-main",
            runId: "r-1",
            source: "execution",
            state: "quiet",
          },
          {
            // Its time passed with no run: T3's timestamps said so when the gateway came back. No thread, nothing to open.
            id: "m1",
            taskId: "brief",
            at: ago(3 * DAY + 4 * HOUR),
            status: "missed",
            trigger: "scheduled",
            threadId: null,
            runId: null,
            source: "reconcile",
            state: "missed",
          },
          {
            id: "d1",
            taskId: "brief",
            at: ago(4 * DAY + 4 * HOUR),
            status: "completed",
            trigger: "scheduled",
            threadId: "atlas-main",
            runId: "r-2",
            source: "execution",
            state: "duplicated",
          },
        ],
      });
    return Response.json([]);
  };
  useApp.setState({
    routinesWeek: false,
    bots,
    tasks,
    tasksLoaded: true,
    tasksTimeZone: null,
    threads: {},
    threadData: {},
    projects: {},
    providers: [],
    routineAlerts: {},
    routineRuns: {},
    routineRunsStale: {},
    selected: null,
    selectedThreadId: null,
    page: "routines",
    connection: "open",
    machines: [],
    toast: null,
    settings: { sections: [], beta: {}, timezone: "UTC" },
  });
  host = document.createElement("main");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  mock.timers.reset();
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const render = (props: Record<string, unknown> = {}, withRows = rows) =>
  act(async () => {
    root.render(
      h(WorkRows.Provider, { value: withRows }, h(RoutinesPage, { narrow: false, onBack: () => {}, ...props })),
    );
    await flush();
    await flush();
  });
const click = async (el: Element | null | undefined) => {
  assert.ok(el, "the control exists");
  await act(async () => {
    (el as HTMLElement).click();
    await flush();
    await flush();
  });
};
/** Choose an option of the app's list: open the trigger, then press the option. */
const choose = async (trigger: Element | null | undefined, value: string) => {
  await click(trigger);
  await click(document.querySelector(`[role="option"][data-value="${value}"]`));
};
/** What the open list offers, then closed again. */
const offered = async (trigger: Element | null | undefined) => {
  await click(trigger);
  const labels = [...document.querySelectorAll('[role="option"]')].map((option) => option.textContent);
  const values = [...document.querySelectorAll<HTMLElement>('[role="option"]')].map((option) => option.dataset.value);
  await click(trigger);
  return { labels, values };
};
const type = async (el: Element | null, value: string, event = "input") => {
  assert.ok(el, "the field exists");
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")?.set?.call(el, value);
    el.dispatchEvent(new window.Event(event, { bubbles: true }));
    await flush();
  });
};
const buttons = (scope: ParentNode = document) => [...scope.querySelectorAll("button")];
const byText = (text: string, scope: ParentNode = document) =>
  buttons(scope).find((el) => el.textContent.trim() === text);
const listRow = (id: string) => host.querySelector<HTMLElement>(`[data-routine="${id}"]`);
const pick = (id: string) => click(listRow(id)?.querySelector("button"));
const editor = () => host.querySelector<HTMLElement>("section[aria-label^='Edit '], section[aria-label='New routine']");
const press = (el: Element | undefined, key: string) =>
  act(async () => {
    assert.ok(el, "the control exists");
    el.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    await flush();
  });
const radios = () => [...editor().querySelectorAll('[role="radio"]')];
const checked = () => radios().find((el) => el.getAttribute("aria-checked") === "true");
const tabs = () => [...editor().querySelectorAll('[role="tab"]')];
const panel = () => editor().querySelector('[role="tabpanel"]');
const calledWith = (tag: string) => calls.filter((call) => call.tag === tag);

test("the list has each group, and each routine says what it is and where it stands", async () => {
  await render();
  const heads = [...host.querySelectorAll("h2")]
    .map((el) => el.textContent)
    .filter((text) => !/ /.test(text) || /and|On|One/.test(text));
  assert.deepEqual(heads.slice(0, 3), ["Daily", "Weekly and monthly", "On events"]);
  assert.match(host.querySelector("header").textContent, /Routines\s*6 routines · next in 4 h/);

  const text = (id: string) => listRow(id).textContent;
  // The bot, then what it runs on; the state is the last column's colour and words (said to a screen reader, too).
  assert.match(text("brief"), /Daily brief.*Atlas.*Weekdays at 7:30 AM.*On schedule: Tomorrow 7:30 AM/);
  assert.match(text("sweep"), /Afternoon inbox sweep.*Atlas.*Every day at 4:00 PM.*Running now: Started 40 s ago/);
  assert.match(text("backups"), /Check backups.*Dev.*Weekdays at 3:15 AM.*Failed: Disk full · 3:15 AM/);
  assert.match(text("review"), /Weekly health summary.*Saúde.*Sundays at 8:00 AMWaits for approval$/);
  assert.match(text("bills"), /Pay the bills.*Finanças.*Every 30 days.*On schedule: Jan 5 9:00 AM/);
  assert.match(text("papers"), /Summarize new papers.*Pesquisa.*When another program callsPaused$/);
  assert.equal(
    listRow("brief").querySelector(".kin-tag"),
    null,
    "no chip: the colour and the words of the last column say it",
  );
  assert.deepEqual(
    ["brief", "sweep", "backups", "review", "bills", "papers"].map((id) => listRow(id).dataset.status),
    ["on-schedule", "running", "failed", "needs-you", "on-schedule", "paused"],
  );
  for (const id of ["backups", "review", "brief"])
    assert.doesNotMatch(
      listRow(id).className,
      /border-(danger|warn)/,
      "a state colours its words, not the row's border",
    );
  assert.ok(listRow("backups").querySelector("[data-next].text-danger-text, .text-danger-text"), "red words");
  assert.equal(listRow("papers").querySelector('[role="switch"]').getAttribute("aria-checked"), "false");
  assert.equal(listRow("brief").querySelector('[role="switch"]').getAttribute("aria-checked"), "true");
});

test("every bot surface carries its bot's colour tokens, never an inline colour", async () => {
  await render();
  for (const [id, color] of [
    ["brief", "green"],
    ["backups", "blue"],
    ["review", "pink"],
    ["bills", "orange"],
    ["papers", "violet"],
  ]) {
    const style = listRow(id).getAttribute("style");
    assert.match(style, /--bot-fill/, `${id}'s row sets its bot's fill (${color})`);
    assert.match(style, /--bot-ink/);
    const name = [...listRow(id).querySelectorAll("span")].find(
      (el) => /font-display/.test(el.className) && /text-bot-text/.test(el.className),
    );
    assert.ok(name, `${id}'s bot name uses the bot text utility`);
  }
  assert.doesNotMatch(host.innerHTML, /style="[^"]*(?:[^-]color|background)\s*:/, "no inline colour");
  assert.ok(
    listRow("brief").querySelector('[role="switch"]').className.includes("bg-bot"),
    "the switch is in the bot's colour",
  );
  assert.notEqual(
    listRow("brief").getAttribute("style"),
    listRow("backups").getAttribute("style"),
    "each bot has its own",
  );
});

test("the top routine is open beside the list; picking another opens it", async () => {
  await render();
  assert.match(
    editor().getAttribute("aria-label"),
    /Edit Afternoon inbox sweep/,
    "the top of the list: it runs soonest",
  );
  await pick("brief");
  assert.match(editor().getAttribute("aria-label"), /Edit Daily brief/);
  assert.match(editor().querySelector("header").textContent, /Weekdays at 7:30 AM, in Atlas's chat/);
  await pick("backups");
  assert.match(editor().getAttribute("aria-label"), /Edit Check backups/);
  assert.equal(listRow("backups").querySelector("button").getAttribute("aria-current"), "true");
  assert.match(editor().textContent, /Instructions/);
  assert.equal(editor().querySelector("textarea").value, "Do the Check backups thing.");
  // The failure is said, with what to do about it.
  assert.match(editor().textContent, /Couldn't run Check backups/);
  assert.match(editor().textContent, /Disk full/);
  assert.ok(byText("Try now", editor()));
  assert.ok(byText("Open the run", editor()));
});

test("the editor shows the schedule as a form: frequency, days, time and the days it runs next", async () => {
  await render();
  await pick("brief");
  assert.deepEqual(
    radios().map((el) => el.textContent),
    ["Once", "Daily", "Weekly", "Every", "On event"],
    "no Monthly: routines can't run monthly",
  );
  assert.equal(checked().textContent, "Weekly");
  const days = [...editor().querySelectorAll('[aria-label="Days"] button')];
  assert.deepEqual(days.map((el) => el.textContent).join(""), "MTWTFSS");
  assert.deepEqual(
    days.map((el) => el.getAttribute("aria-pressed")),
    ["true", "true", "true", "true", "true", "false", "false"],
  );
  assert.equal(editor().querySelector<HTMLInputElement>('input[aria-label="Time"]').value, "7:30");
  assert.match(editor().textContent, /Next: Mon Dec 7 · Tue Dec 8 · Wed Dec 9/);
  assert.match(
    editor().textContent,
    /On the Kinbot server's clock/,
    "a time zone of its own isn't drawn: the schedule has none",
  );
  assert.doesNotMatch(editor().textContent, /America\/Sao_Paulo|Access/);
  assert.match(editor().textContent, /Where Atlas answers/);
  assert.match(editor().textContent, /Atlas's chat/);
  assert.match(editor().textContent, /Notify me with the result/);
  // Model and the spending limit are behind "More options", closed until someone wants them.
  const more = buttons(editor()).find((el) => el.textContent.trim().startsWith("More options"));
  assert.equal(more.getAttribute("aria-expanded"), "false");
  assert.ok(
    document.getElementById(more.getAttribute("aria-controls")).hasAttribute("inert"),
    "its body is out of reach",
  );
  assert.match(
    editor().textContent,
    /skip runs with nothing to act on/,
    "a quiet pass never notifies, and the row says so",
  );
});

test("with T3 in another zone, a schedule, its next run and the editor read on T3's clock, which is named", async () => {
  // The person reads UTC; T3 runs in Fortaleza, 3 h behind, so its "7:30 AM" is 10:30 UTC.
  tasks = [
    task("brief", "Daily brief", atlas, { threadId: "atlas-main", nextRunAt: "2026-12-07T10:30:00.000Z" }),
    task("trip", "Pack for the trip", atlas, {
      schedule: { type: "once", runAt: "2026-12-07T11:30:00.000Z" },
      nextRunAt: "2026-12-07T11:30:00.000Z",
    }),
  ];
  let onItem;
  const stream = t3.stream;
  t3.stream = (tag, _payload, listener) => {
    if (tag === "scheduledTasks.subscribe") onItem = listener;
    return { cancel() {} };
  };
  subscribeTasks();
  t3.stream = stream;
  await act(async () => onItem({ tasks, timeZone: "America/Fortaleza" }));
  assert.equal(useApp.getState().tasksTimeZone, "America/Fortaleza", "the zone T3 says it runs on is kept");
  await render();
  assert.match(listRow("brief").textContent, /Weekdays at 7:30 AM.*Tomorrow 7:30 AM/);
  assert.match(listRow("trip").textContent, /Once · Dec 7 8:30 AM.*Tomorrow 8:30 AM/);
  // Round 6a keeps the page's note out of the list: it is a hint beside the page's summary.
  assert.match(
    host.querySelector("[data-zone]").getAttribute("aria-label"),
    /Times are in America\/Fortaleza \(GMT-3\), the Kinbot server's time zone/,
  );
  await pick("brief");
  assert.equal(editor().querySelector<HTMLInputElement>('input[aria-label="Time"]').value, "7:30");
  assert.match(editor().textContent, /Next: Mon Dec 7 · Tue Dec 8 · Wed Dec 9/);
  assert.match(editor().textContent, /In America\/Fortaleza \(GMT-3\), the Kinbot server's time zone/);
  await pick("trip");
  assert.equal(
    editor().querySelector('[role="group"][aria-label="Date and time"]').getAttribute("data-value"),
    "2026-12-07T08:30",
  );
  assert.equal(editor().querySelector<HTMLInputElement>('input[aria-label="Time"]').value, "8:30");
  assert.match(editor().textContent, /Runs Mon Dec 7 at 8:30 AM/);
  // A zone whose clock reads the same as the person's isn't named.
  await act(async () => onItem({ tasks, timeZone: "UTC" }));
  await render();
  assert.doesNotMatch(host.textContent, /Times are in/);
  assert.ok(!host.querySelector("[data-zone]"), "and the hint goes");
  assert.match(listRow("brief").textContent, /Weekdays at 7:30 AM/);
});

test("the When choices and the Setup and History tabs move with the arrow keys", async () => {
  await render();
  await pick("brief");
  assert.deepEqual(
    radios().map((el) => el.getAttribute("tabindex")),
    ["-1", "-1", "0", "-1", "-1"],
    "one stop in the tab order: the chosen one",
  );
  await press(checked(), "ArrowRight");
  assert.equal(checked().textContent, "Every");
  assert.ok(document.activeElement === checked(), "focus follows the choice");
  await press(checked(), "ArrowLeft");
  assert.equal(checked().textContent, "Weekly");
  await press(checked(), "End");
  assert.equal(checked().textContent, "On event");
  await press(checked(), "ArrowRight");
  assert.equal(checked().textContent, "Once", "it wraps around");

  assert.equal(tabs()[0].getAttribute("aria-controls"), panel().id);
  assert.equal(panel().getAttribute("aria-labelledby"), tabs()[0].id);
  assert.deepEqual(
    tabs().map((el) => el.getAttribute("tabindex")),
    ["0", "-1"],
  );
  await press(tabs()[0], "ArrowRight");
  assert.equal(tabs()[1].getAttribute("aria-selected"), "true");
  assert.ok(document.activeElement === tabs()[1]);
  assert.equal(panel().getAttribute("aria-labelledby"), tabs()[1].id, "the panel is now History's");
  await press(tabs()[1], "Home");
  assert.equal(tabs()[0].getAttribute("aria-selected"), "true");
});

test("Save sends what the form says to T3, keeps the rest as stored, and says when it runs next", async () => {
  await render();
  await pick("brief");
  await type(editor().querySelector("input:not([type])"), "Morning brief");
  await click(editor().querySelector('[aria-label="Friday"]'));
  assert.equal(editor().querySelector('[aria-label="Friday"]').getAttribute("aria-pressed"), "false");
  await type(editor().querySelector('input[aria-label="Time"]'), "08:00", "input");
  await click(byText("Save routine", editor()));
  const [upsert] = calledWith("scheduledTasks.upsert");
  assert.ok(upsert, "T3 was asked to save");
  assert.deepEqual(
    [upsert.payload.id, upsert.payload.title, upsert.payload.requireExisting],
    ["brief", "Morning brief", true],
  );
  assert.deepEqual(upsert.payload.schedule, { type: "fixed_time", timeOfDay: "08:00", weekdays: [1, 2, 3, 4] });
  assert.equal(upsert.payload.enabled, true, "saving doesn't resume or pause it");
  assert.equal(upsert.payload.threadMode, "continue", "where it runs is kept");
  assert.equal(upsert.payload.runtimeMode, "approval-required", "what T3 stored about access is kept");
  assert.equal(upsert.payload.createdBy, "user");
  assert.equal(calledWith("scheduledTasks.setEnabled").length, 0);
  assert.match(useApp.getState().toast, /Morning brief saved · next run Tomorrow 7:30 AM/);
});

test("Save with nothing to say stays on the form and says what is missing", async () => {
  await render();
  await pick("brief");
  await type(editor().querySelector("input:not([type])"), "  ");
  await click(byText("Save routine", editor()));
  assert.match(editor().textContent, /Give it a name/);
  assert.equal(calledWith("scheduledTasks.upsert").length, 0, "nothing was sent");
  assert.equal(editor().querySelector("input:not([type])").getAttribute("aria-invalid"), "true");
  // Weekly with no days is the same.
  await type(editor().querySelector("input:not([type])"), "Brief");
  for (const el of editor().querySelectorAll('[aria-label="Days"] button[aria-pressed="true"]')) await click(el);
  await click(byText("Save routine", editor()));
  assert.match(editor().textContent, /Pick at least one day/);
  assert.equal(calledWith("scheduledTasks.upsert").length, 0);
});

test("a save T3 refused keeps the form and offers Try again", async () => {
  await render();
  await pick("brief");
  t3.call = async (tag, payload) => {
    calls.push({ tag, payload });
    throw new Error("Kinbot's engine didn't answer.");
  };
  await type(editor().querySelector("input:not([type])"), "Morning brief");
  await click(byText("Save routine", editor()));
  assert.match(editor().textContent, /Couldn't save Morning brief/);
  assert.match(editor().textContent, /Kinbot's engine didn't answer\./);
  assert.equal(
    editor().querySelector<HTMLInputElement>("input:not([type])").value,
    "Morning brief",
    "your changes are kept",
  );
  const again = byText("Try again", editor());
  assert.ok(again);
  t3.call = async (tag, payload) => {
    calls.push({ tag, payload });
    return { task: { ...tasks[0], ...payload } };
  };
  await click(again);
  assert.equal(calledWith("scheduledTasks.upsert").length, 2);
  assert.doesNotMatch(editor().textContent, /Couldn't save/);
});

test("Cancel puts the form back as it was", async () => {
  await render();
  await pick("brief");
  const name = () => editor().querySelector("input:not([type])");
  await type(name(), "Something else");
  await click(byText("Cancel", editor()));
  assert.equal((name() as HTMLInputElement).value, "Daily brief");
  assert.equal(calledWith("scheduledTasks.upsert").length, 0);
});

test("a routine changed elsewhere while you edit keeps your change and saves theirs", async () => {
  await render();
  await pick("brief");
  await type(editor().querySelector("input:not([type])"), "Morning brief");
  // Another device rewrites the prompt.
  tasks = tasks.map((one) => (one.id === "brief" ? { ...one, prompt: "Read the calendar only." } : one));
  await act(async () => useApp.setState({ tasks }));
  await render();
  assert.equal(editor().querySelector<HTMLInputElement>("input:not([type])").value, "Morning brief");
  assert.equal(editor().querySelector("textarea").value, "Read the calendar only.", "their change shows");
  await click(byText("Save routine", editor()));
  const [upsert] = calledWith("scheduledTasks.upsert");
  assert.deepEqual([upsert.payload.title, upsert.payload.prompt], ["Morning brief", "Read the calendar only."]);
});

test("leaving a routine with unsaved changes asks first, and Keep editing keeps them", async () => {
  await render();
  await pick("brief");
  const name = () => editor().querySelector<HTMLInputElement>("input:not([type])");
  await type(name(), "Morning brief");
  await pick("backups");
  const ask = () => host.querySelector('[role="alertdialog"]');
  assert.match(ask()?.textContent ?? "", /Discard changes\?.*You changed Daily brief/);
  assert.match(editor().getAttribute("aria-label"), /Edit Daily brief/, "still open");
  await click(byText("Keep editing", ask()));
  assert.ok(!ask());
  assert.equal(name().value, "Morning brief", "the change is still there");
  await click(byText("New routine", host.querySelector("header")));
  await click(byText("Discard", ask()));
  assert.match(editor().getAttribute("aria-label"), /New routine/);
  // Nothing changed, nothing asked.
  await pick("backups");
  assert.ok(!ask());
  assert.match(editor().getAttribute("aria-label"), /Edit Check backups/);
});

test("on a phone, Back from a changed routine asks before it drops the changes", async () => {
  await render({ narrow: true });
  await pick("brief");
  await type(editor().querySelector("input:not([type])"), "Morning brief");
  await click(host.querySelector('[aria-label="Back to routines"]'));
  const ask = host.querySelector('[role="alertdialog"]');
  assert.ok(ask, "asked");
  assert.ok(editor());
  await click(byText("Discard", ask));
  assert.ok(!editor());
  assert.ok(listRow("brief"), "back on the list");
});

const deleteElsewhere = (id: string) =>
  act(async () => {
    tasks = tasks.filter((one) => one.id !== id);
    useApp.setState({ tasks });
    await flush();
  });
const goneNotice = () =>
  [...(editor()?.querySelectorAll('[role="status"]') ?? [])].find((el) => /deleted on another/.test(el.textContent));

test("a routine deleted on another device while you change it stays open, to save as new or discard", async () => {
  await render();
  await pick("brief");
  await type(editor().querySelector("input:not([type])"), "Morning brief");
  await deleteElsewhere("brief");
  assert.match(editor()?.getAttribute("aria-label") ?? "", /Edit Daily brief/, "the form stays");
  assert.match(goneNotice()?.textContent ?? "", /This routine was deleted on another device/);
  assert.equal(editor().querySelector<HTMLInputElement>("input:not([type])").value, "Morning brief");
  assert.ok(!byText("Run now", editor()), "nothing left to run");
  assert.ok(!byText("Save routine", editor()), "nothing left to save over");
  await click(byText("Save as new", goneNotice()));
  const [upsert] = calledWith("scheduledTasks.upsert");
  assert.ok(upsert, "T3 was asked to create it");
  assert.deepEqual(
    [upsert.payload.title, upsert.payload.requireExisting === true, upsert.payload.id === "brief"],
    ["Morning brief", false, false],
  );
  assert.match(useApp.getState().toast, /Morning brief created/);
  assert.match(editor()?.getAttribute("aria-label") ?? "", /Edit Morning brief/, "the new routine is open");
  assert.ok(!goneNotice());
});

test("a routine deleted elsewhere with its bot too can still be saved as new, on a bot that's still here", async () => {
  await render();
  await pick("brief");
  await type(editor().querySelector("input:not([type])"), "Morning brief");
  await act(async () => {
    const { atlas: _gone, ...rest } = useApp.getState().bots;
    useApp.setState({ bots: rest });
    await flush();
  });
  await deleteElsewhere("brief");
  assert.match(goneNotice()?.textContent ?? "", /This routine was deleted on another device/);
  const which = editor().querySelector<HTMLButtonElement>('button[role="combobox"][id$="-bot"]');
  assert.ok(which, "the bot can be chosen again");
  assert.ok(!(await offered(which)).values.includes("atlas"), "only bots that are still here");
  await choose(which, "dev");
  await click(byText("Save as new", goneNotice()));
  const [upsert] = calledWith("scheduledTasks.upsert");
  assert.ok(upsert, "T3 was asked to create it");
  const sent = JSON.stringify(upsert.payload);
  assert.ok(sent.includes("p-dev") && !sent.includes("p-atlas"), sent);
});

test("a routine deleted elsewhere can be saved as new on another bot that is picked", async () => {
  await render();
  await pick("brief");
  await type(editor().querySelector("input:not([type])"), "Morning brief");
  await deleteElsewhere("brief");
  const which = editor().querySelector<HTMLButtonElement>('button[role="combobox"][id$="-bot"]');
  assert.ok(which);
  assert.equal(which!.getAttribute("data-value"), "atlas", "its own bot, still here, is the one chosen");
  await choose(which, "dev");
  await click(byText("Save as new", goneNotice()));
  const sent = JSON.stringify(calledWith("scheduledTasks.upsert")[0]?.payload);
  assert.ok(sent.includes("p-dev") && !sent.includes("p-atlas"), sent);
});

test("a deleted routine saved as new shows where and on which model the new one will run", async () => {
  // Check backups runs in a new conversation each time; saved as new it answers in the picked bot's chat.
  await render();
  await pick("backups");
  await type(editor().querySelector("input:not([type])"), "Check the disk");
  await deleteElsewhere("backups");
  const which = editor().querySelector<HTMLButtonElement>('button[role="combobox"][id$="-bot"]')!;
  await choose(which, "pesquisa");
  assert.match(editor().textContent, /Pesquisa's chat/);
  assert.doesNotMatch(editor().textContent, /A new conversation each run/);
  // (#71) A new routine can be given a model of its own: the note says what that does, and the form starts on the chat's.
  assert.match(
    editor().textContent,
    /Each run starts on this model\. One other than Pesquisa's chat gets a conversation of its own/,
  );
  assert.match(editor().textContent, /idle/i, "the model is the chat's, not the old routine's");
});

test("a deleted routine saved as new keeps its alerts off", async () => {
  await render();
  await act(async () => {
    useApp.setState({ routineAlerts: { brief: { alerts: { finished: false } } } as never });
    await flush();
  });
  await pick("brief");
  const finish = editor().querySelector('[role="switch"][aria-label="Notify me with the result"]');
  assert.equal(finish.getAttribute("aria-checked"), "false", "this routine's alert is off");
  await type(editor().querySelector("input:not([type])"), "Morning brief");
  await deleteElsewhere("brief");
  await click(byText("Save as new", goneNotice()));
  const put = fetched.find((call) => call.method === "PUT" && call.url.startsWith("/api/routine-alerts/"));
  assert.ok(put && put.url !== "/api/routine-alerts/brief", "the new routine gets its own alert record");
  assert.deepEqual(JSON.parse(put!.body), { alerts: { finished: false } });
});

test("a new routine whose alert can't be saved is still created once, and says so", async () => {
  await render();
  const failing = globalThis.fetch;
  globalThis.fetch = async (url, init) =>
    String(url).startsWith("/api/routine-alerts/") && init?.method === "PUT"
      ? Response.json({ error: "gateway busy" }, { status: 503 })
      : failing(url, init);
  await click(byText("New routine"));
  await type(editor().querySelector("input:not([type])"), "Water the plants");
  await type(editor().querySelector("textarea"), "Remind me to water the plants.");
  await click(byText("Create routine", editor()));
  assert.equal(calledWith("scheduledTasks.upsert").length, 1);
  assert.match(useApp.getState().toast ?? "", /Water the plants created/);
  assert.match(useApp.getState().toast ?? "", /alert/i, "the alert that didn't save is mentioned");
  assert.ok(!byText("Try again", editor()), "nothing left to retry, so nothing is created twice");
});

test("a routine that runs more often than once a minute can still be renamed", async () => {
  tasks = tasks.map((one) => (one.id === "bills" ? { ...one, schedule: { type: "interval", everyMs: 30_000 } } : one));
  useApp.setState({ tasks });
  await render();
  await pick("bills");
  await type(editor().querySelector("input:not([type])"), "Pay the bills now");
  await click(byText("Save routine", editor()));
  const [upsert] = calledWith("scheduledTasks.upsert");
  assert.ok(upsert, "the rename was saved");
  assert.equal(upsert.payload.schedule.everyMs, 30_000, "its stored interval is kept");
});

test("on a phone, Discard drops a deleted routine's changes and goes back to the list", async () => {
  await render({ narrow: true });
  await pick("brief");
  await type(editor().querySelector("input:not([type])"), "Morning brief");
  await deleteElsewhere("brief");
  assert.match(goneNotice()?.textContent ?? "", /This routine was deleted on another device/);
  await click(byText("Discard", goneNotice()));
  assert.ok(!editor(), "the form is closed");
  assert.ok(listRow("backups"), "back on the list");
  assert.equal(calledWith("scheduledTasks.upsert").length, 0);
});

test("a routine deleted elsewhere with nothing changed just closes", async () => {
  await render({ narrow: true });
  await pick("brief");
  await deleteElsewhere("brief");
  assert.ok(!editor());
  assert.ok(listRow("backups"));
});

test("(custom roles) a routine paused with its author's access says who and why, runs from nowhere here, and is taken over", async () => {
  let authors: object = { brief: { name: "Ana", paused: "left" }, bills: { name: "Rui", paused: null } };
  const answer = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (!String(url).startsWith("/api/routine-authors")) return answer(url, init);
    fetched.push({ url: String(url), method: init?.method ?? "GET", body: init?.body });
    if (init?.method === "POST") authors = {};
    return Response.json({ tasks: authors });
  };
  await render();
  assert.match(listRow("brief").textContent, /Paused: Ana lost access/);
  const toggle = () => listRow("brief").querySelector<HTMLButtonElement>('[role="switch"]');
  assert.deepEqual([toggle().getAttribute("aria-checked"), toggle().disabled], ["false", true]);
  await pick("bills");
  assert.match(editor().textContent, /runs with Rui's permissions/);
  assert.match(editor().textContent, /It runs with what Rui may do. If you change it, it becomes yours/);
  assert.ok(byText("Take over", editor()));
  await pick("brief");
  assert.match(editor().textContent, /Ana asked for it and is no longer in the organization/);
  assert.equal(byText("Run now", editor()).disabled, true);
  await click(byText("Take over", editor()));
  assert.ok(fetched.some((one) => one.method === "POST" && one.url === "/api/routine-authors/brief/take-over"));
  assert.match(listRow("brief").textContent, /On schedule/);
  assert.ok(!byText("Take over", editor()));
});

test("Run now asks T3 to run it, and is not offered while it runs or for a webhook", async () => {
  await render();
  await pick("brief");
  await click(byText("Run now", editor()));
  assert.deepEqual(
    calledWith("scheduledTasks.runNow").map((call) => call.payload),
    [{ id: "brief" }],
  );
  await pick("sweep");
  assert.equal(byText("Running…", editor()).disabled, true, "disabled while the run is going");
  assert.match(editor().textContent, /Run now is off while it runs; the switch still pauses future runs/);
  assert.ok(byText("Watch", editor()), "a way to watch the run");
  await pick("papers");
  assert.equal(byText("Run now", editor()), undefined, "a webhook routine runs when its sender calls it");
});

test("the switch's knob sits inside its track, on or off", async () => {
  await render();
  for (const id of ["brief", "papers"]) {
    const knob = listRow(id).querySelector('[role="switch"] > span');
    const classes = knob.className.split(/\s+/);
    assert.ok(classes.includes("absolute") && classes.includes("left-0.5"), `${id}: anchored to the track's left edge`);
  }
  const on = listRow("brief").querySelector('[role="switch"] > span').className;
  const off = listRow("papers").querySelector('[role="switch"] > span').className;
  assert.match(on, /(^|\s)translate-x-4(\s|$)/, "on: 2 + 16 + 16 px ends 2 px short of the 36 px track");
  assert.match(off, /(^|\s)translate-x-0(\s|$)/);
});

test("the switch pauses and resumes through T3, in the row, without opening the routine", async () => {
  await render();
  await click(listRow("sweep").querySelector('[role="switch"]'));
  assert.deepEqual(
    calledWith("scheduledTasks.setEnabled").map((call) => call.payload),
    [{ id: "sweep", enabled: false }],
  );
  await click(listRow("papers").querySelector('[role="switch"]'));
  assert.deepEqual(calledWith("scheduledTasks.setEnabled").at(-1).payload, { id: "papers", enabled: true });
  assert.match(editor().getAttribute("aria-label"), /Edit Afternoon inbox sweep/, "the open routine didn't change");
});

test("a paused routine says so in the editor and can be resumed from there", async () => {
  await render();
  await pick("papers");
  assert.match(editor().textContent, /Paused/);
  assert.match(editor().textContent, /Webhook calls are ignored while it is paused/);
  await click(byText("Resume", editor()));
  assert.deepEqual(calledWith("scheduledTasks.setEnabled").at(-1).payload, { id: "papers", enabled: true });
  // A webhook has its private URL to copy, and no time to set.
  assert.ok(byText("Copy URL", editor()));
  assert.match(editor().textContent, /Secret set/);
  assert.ok(!editor().querySelector('input[aria-label="Time"]'));
});

test("a routine that waits for an approval says so, and sends you to Needs you", async () => {
  await render();
  await pick("review");
  assert.match(editor().textContent, /Waits for your approval/);
  await click(byText("Review in Needs you", editor()));
  assert.equal(useApp.getState().page, "needs");
});

test("each routine shows its last runs as dots, with a name for every dot, on the list and in the editor (#58)", async () => {
  await render();
  await act(async () => {
    await flush();
    await flush();
  });
  const strip = host.querySelector('[data-routine="brief"] [data-health="brief"]');
  assert.ok(strip, "the Routines list row has the dots");
  assert.equal(
    strip.getAttribute("aria-label"),
    "Last 6 runs of Daily brief, oldest first: 2 ran, 1 quiet, 1 failed, 1 missed, 1 ran twice",
  );
  const dots = [...strip.querySelectorAll('[role="img"]')];
  assert.deepEqual(
    dots.map((dot) => dot.getAttribute("data-state")),
    ["ok", "quiet", "failed", "missed", "duplicated", "ok"],
    "oldest first, newest last, each of the five told apart",
  );
  assert.deepEqual(
    dots.map((dot) => dot.getAttribute("aria-label")),
    [
      "Ran · Nov 30 12:00 PM",
      "Quiet · nothing to report · Dec 1 12:00 PM",
      "Failed · Dec 2 12:00 PM",
      "Missed · Dec 3 12:00 PM",
      "Ran twice · Dec 4 12:00 PM",
      "Ran · Yesterday 12:00 PM",
    ],
    "every dot has an accessible name that says the state and when",
  );
  assert.equal(new Set(dots.map((dot) => dot.getAttribute("data-state"))).size, 5, "five states, five looks");
  assert.equal(
    host.querySelector('[data-routine="sweep"] [data-health]'),
    null,
    "a routine with no runs seen has no strip",
  );
  await pick("brief");
  await click(editor().querySelector('[role="tab"]:nth-child(2)'));
  assert.equal(
    editor().querySelectorAll('[data-health="brief"] [role="img"]').length,
    6,
    "and the editor's History has them too",
  );
});

test("a routine whose time passed with nothing run says Missed, not 'On schedule' with a time already gone (#58)", async () => {
  health = { bills: { dots: [{ id: "m", at: ago(2 * HOUR), state: "missed" }], missed: ago(2 * HOUR) } };
  await render();
  await act(async () => {
    await flush();
    await flush();
  });
  const bills = listRow("bills");
  assert.equal(bills.getAttribute("data-status"), "missed");
  assert.match(bills.textContent, /Every 30 daysMissed · 10:00 AM$/, "said once");
  assert.ok(bills.querySelector(".text-warn-text"), "amber words, not the red of a failure");
  assert.doesNotMatch(bills.className, /border-(dashed|warn|danger)/);
  assert.equal(listRow("brief").getAttribute("data-status"), "on-schedule", "the others are as they were");
  // The routine ran again: the gateway says nothing is missed, and the row is on schedule again.
  health = {
    bills: {
      dots: [
        { id: "m", at: ago(2 * HOUR), state: "missed" },
        { id: "r", at: ago(HOUR), state: "ok" },
      ],
      missed: null,
    },
  };
  await act(async () => {
    receiveRoutineHealth(0);
    await flush();
    await flush();
  });
  assert.equal(listRow("bills").getAttribute("data-status"), "on-schedule");
});

test("a server that was off for days is one miss that says how many runs it passed over, and a skipped slot is a dot (#58)", async () => {
  health = {
    bills: {
      dots: [
        { id: "k", at: ago(3 * DAY), state: "skipped" },
        { id: "m", at: ago(2 * HOUR), state: "missed" },
      ],
      missed: ago(2 * HOUR),
      missedCount: 3,
    },
  };
  await render();
  await act(async () => {
    await flush();
    await flush();
  });
  assert.match(listRow("bills").textContent, /Missed 3 runs · 10:00 AM/);
  const dots = [...listRow("bills").querySelectorAll("[data-health] [role=img]")];
  assert.deepEqual(
    dots.map((dot) => dot.getAttribute("data-state")),
    ["skipped", "missed"],
  );
  assert.match(dots[0].getAttribute("aria-label"), /^Skipped · /);
});

test("the dots follow the gateway: a run that finished or one it found missed shows up", async () => {
  await render();
  await act(async () => {
    await flush();
  });
  assert.equal(host.querySelectorAll('[data-routine="brief"] [data-health] [role="img"]').length, 6);
  health = {
    brief: { missed: ago(HOUR), dots: [...health.brief.dots.slice(1), { id: "h7", at: ago(HOUR), state: "failed" }] },
  };
  await act(async () => {
    receiveRoutineHealth(0);
    await flush();
    await flush();
  });
  const dots = [...host.querySelectorAll('[data-routine="brief"] [data-health] [role="img"]')];
  assert.equal(dots.at(-1).getAttribute("aria-label"), "Failed · 11:00 AM");
});

test("History lists the runs the gateway has seen, newest first, and opens one", async () => {
  await render();
  await pick("brief");
  const tab = editor().querySelector('[role="tab"]:nth-child(2)');
  assert.match(tab.textContent, /History\s*·\s*42/);
  await click(tab);
  await act(async () => {
    await flush();
    await flush();
  });
  assert.ok(fetched.some((call) => call.url.startsWith("/api/routine-history?task=brief")));
  const runs = [...editor().querySelectorAll("[data-run]")];
  assert.equal(runs.length, 5);
  // (#299) Each line starts with its day and time, then how it ended; a scheduled run says nothing more about its trigger.
  assert.match(runs[0].textContent, /7:30 AM · Ran/);
  assert.match(runs[1].textContent, /8:00 AM · Failed.*Run now/);
  assert.match(runs[2].textContent, /· Quiet · nothing to report/, "a quiet pass says so, not 'passed'");
  assert.doesNotMatch(runs[2].textContent, /passed/i);
  // Each of the five says which it was, by its own words (#58): a run T3 never ran, and one it ran twice, included.
  assert.deepEqual(
    runs.map((run) => run.getAttribute("data-state")),
    ["ok", "failed", "quiet", "missed", "duplicated"],
  );
  assert.match(runs[3].textContent, /Missed.*Its time passed and nothing ran/);
  assert.ok(!byText("Open the run", runs[3]), "a run that never started has no conversation to open");
  assert.match(runs[4].textContent, /Ran twice.*It ran twice for the same time/);
  assert.match(editor().textContent, /Ran 42 times · last today/);
  assert.match(editor().textContent, /Some history may be missing/);
  await click(byText("Open the run", runs[0]));
  assert.equal(useApp.getState().page, null, "the run opens in its bot's chat");
  assert.equal(useApp.getState().selected, "atlas");
});

test("with no routines the page invites you to start one, with ideas that open a filled form", async () => {
  useApp.setState({ tasks: [] });
  await render();
  assert.match(host.querySelector("header").textContent, /Routines\s*No routines yet/);
  assert.match(host.textContent, /Let your bots work on a schedule/);
  assert.match(host.textContent, /A routine is a message a bot gets on its own/);
  assert.equal(
    byText("New routine", host.querySelector("header")),
    undefined,
    "the header has no button until there is a list",
  );
  const ideas = [...host.querySelectorAll("button")].filter((el) =>
    /Brief me on calendar and email|Warn me when a price drops/.test(el.textContent),
  );
  assert.equal(ideas.length, 2);
  assert.match(ideas[0].textContent, /Every weekday at 8/);
  await click(ideas[0]);
  assert.match(editor().getAttribute("aria-label"), /New routine/);
  assert.equal(editor().querySelector<HTMLInputElement>("input:not([type])").value, "Daily brief");
  assert.match(editor().querySelector("textarea").value, /Read my calendar and unread email/);
  assert.equal(editor().querySelector<HTMLInputElement>('input[aria-label="Time"]').value, "8:00");
  await click(byText("Create routine", editor()));
  const [upsert] = calledWith("scheduledTasks.upsert");
  assert.equal(upsert.payload.id, undefined, "a new routine has no id until T3 makes one");
  assert.equal(upsert.payload.requireExisting, undefined);
  assert.equal(upsert.payload.enabled, true);
  assert.equal(upsert.payload.projectId, "p-atlas");
  assert.equal(upsert.payload.threadId, "atlas-main", "it answers in the bot's chat");
  assert.deepEqual(upsert.payload.schedule, { type: "fixed_time", timeOfDay: "08:00", weekdays: [1, 2, 3, 4, 5] });
});

test("a new routine asks which bot, and a blank one can't be created", async () => {
  await render();
  await click(byText("New routine", host.querySelector("header")));
  assert.match(editor().getAttribute("aria-label"), /New routine/);
  const which = editor().querySelector('button[role="combobox"]');
  assert.deepEqual((await offered(which)).labels.toSorted(), ["Atlas", "Dev", "Finanças", "Pesquisa", "Saúde"]);
  await choose(which, "dev");
  await click(byText("Create routine", editor()));
  assert.match(editor().textContent, /Give it a name/);
  assert.match(editor().textContent, /Say what it should do/);
  assert.equal(calledWith("scheduledTasks.upsert").length, 0);
  await type(editor().querySelector("input:not([type])"), "Rotate logs");
  await type(editor().querySelector("textarea"), "Rotate the logs.");
  await click(byText("Create routine", editor()));
  assert.equal(calledWith("scheduledTasks.upsert")[0].payload.projectId, "p-dev");
});

test("deleting asks first, then asks T3", async () => {
  await render();
  await pick("brief");
  // The trash is icon-only now, named for a screen reader.
  await click(editor().querySelector('button[aria-label="Delete routine"]'));
  assert.match(editor().textContent, /Delete this routine\?/);
  assert.equal(calledWith("scheduledTasks.delete").length, 0);
  await click(byText("Keep it", editor()));
  assert.equal(calledWith("scheduledTasks.delete").length, 0);
  await click(editor().querySelector('button[aria-label="Delete routine"]'));
  await click(byText("Delete routine", editor()));
  assert.deepEqual(
    calledWith("scheduledTasks.delete").map((call) => call.payload),
    [{ id: "brief" }],
  );
});

test("on a phone the list and the editor take turns, and Back goes one step", async () => {
  let back = 0;
  await render({ narrow: true, onBack: () => (back += 1) });
  assert.equal(editor(), null, "the list first");
  assert.ok(listRow("brief"));
  assert.match(listRow("brief").textContent, /On schedule.*Tomorrow 7:30 AM/, "state and time sit under the name");
  await pick("backups");
  assert.match(editor().getAttribute("aria-label"), /Edit Check backups/);
  assert.equal(listRow("backups"), null, "the list is out of the way");
  await click(host.querySelector('button[aria-label="Back to routines"]'));
  assert.equal(editor(), null);
  assert.ok(listRow("backups"));
  assert.equal(back, 0);
  await click(host.querySelector('header button[aria-label="Back"]'));
  assert.equal(back, 1, "Back from the list leaves the page");
});

test("offline, the list stays and the switches, Run now and Save are off", async () => {
  useApp.setState({ connection: "closed" });
  await render();
  await pick("brief");
  assert.ok(listRow("brief"), "the list stays");
  assert.ok([...host.querySelectorAll('[role="switch"]')].every((el) => (el as HTMLButtonElement).disabled));
  assert.equal(byText("Run now", editor()).disabled, true);
  await type(editor().querySelector("input:not([type])"), "Other");
  assert.equal(byText("Save routine", editor()).disabled, true);
});

test("offline, a strip says so: you can look, but not change", async () => {
  await render();
  assert.equal(host.querySelector(".routines-offline"), null, "online, nothing is said");
  useApp.setState({ connection: "closed" });
  await render();
  const strip = host.querySelector(".routines-offline");
  assert.ok(strip, "the strip is there");
  assert.equal(strip.getAttribute("role"), "status", "and a screen reader hears it");
  assert.match(strip.textContent, /No connection to Kinbot's engine\. You can look, but not change\./);
});

test("More options is closed until someone wants it, and then holds the model and the spending limit", async () => {
  await render();
  await pick("brief");
  const more = () => buttons(editor()).find((el) => el.textContent.trim().startsWith("More options"));
  const body = () => document.getElementById(more().getAttribute("aria-controls"));
  assert.equal(more().getAttribute("aria-expanded"), "false");
  assert.ok(body().hasAttribute("inert"), "nothing in it takes focus while it is shut");
  assert.match(body().textContent, /Model/, "the model is in it");
  assert.match(body().textContent, /Spending/, "and so is the spending limit");
  assert.doesNotMatch(editor().textContent.replace(body().textContent, ""), /Model\b|Spending/, "and nowhere else");
  await click(more());
  assert.equal(more().getAttribute("aria-expanded"), "true");
  assert.ok(!body().hasAttribute("inert"));
  await click(more());
  assert.equal(more().getAttribute("aria-expanded"), "false");
});

test("the week: seven days, each routine at its time in its bot's colour, and a chip opens its routine", async () => {
  await render();
  const week = host.querySelector('section[aria-labelledby="week-title"]');
  assert.ok(week, "the week is on top of the list");
  assert.match(week.querySelector("h2").textContent, /This week/);
  const days = [...week.querySelectorAll("ol > li")];
  assert.equal(days.length, 7);
  assert.equal(days.filter((day) => day.hasAttribute("data-today")).length, 1, "today is marked");
  const chips = [...week.querySelectorAll('[data-week-chip="brief"]')];
  assert.ok(chips.length >= 5, "a routine on weekdays is on its days");
  assert.match(chips[0].getAttribute("style"), /--bot-fill/, "in its bot's colour");
  assert.match(
    chips[0].getAttribute("aria-label"),
    /^Daily brief, \d+:\d\d [AP]M, /,
    "and says what it is, when and how it went",
  );
  await pick("backups");
  assert.match(editor().getAttribute("aria-label"), /Edit Check backups/);
  await click(chips[0]);
  assert.match(editor().getAttribute("aria-label"), /Edit Daily brief/, "a chip opens its routine");
});

test("on a phone the editor has the screen's only header: the page's own gives way to it", async () => {
  await render({ narrow: true, onBack: () => {} });
  assert.ok(host.querySelector("header.kin-pagebar"), "the list has the page's header");
  await pick("backups");
  assert.ok(!host.querySelector("header.kin-pagebar"), "the editor's own takes its place");
  assert.equal(host.querySelectorAll('section[aria-label^="Edit "] header').length, 1);
});

test("a routine in a shared project that no link resolves is counted, not drawn", async () => {
  useApp.setState({
    bots: {
      one: botOf("one", "One", "teal", { projectId: "shared" }),
      two: botOf("two", "Two", "teal", { projectId: "shared" }),
    },
    tasks: [task("lost", "Lost", atlas, { projectId: "shared", threadId: null })],
  });
  await render();
  assert.equal(listRow("lost"), null);
  assert.match(host.textContent, /1 routine in a shared project isn't linked to a bot/);
});

test("the sidebar has a Routines row that opens the page", async () => {
  useApp.setState({ page: null, settings: { sections: [], beta: {} } });
  await act(async () => {
    root.render(h(WorkRows.Provider, { value: [] }, h(Sidebar)));
    await flush();
  });
  const button = host.querySelector('button[aria-label="Routines"]');
  assert.ok(button, "the row is there");
  await click(button);
  assert.equal(useApp.getState().page, "routines");
});

test("the sidebar marks a bot only while it is what the page shows", async () => {
  useApp.setState({ selected: "atlas", settings: { sections: [], beta: {} } });
  const marked = async (page: string | null) => {
    await act(async () => {
      useApp.setState({ page });
      root.render(h(WorkRows.Provider, { value: [] }, h(Sidebar)));
      await flush();
    });
    return host.querySelectorAll(".kin-bot-button[data-selected]").length;
  };
  assert.equal(await marked(null), 1, "its chat is open");
  for (const page of "room map dashboard projects work needs health chats home routines settings".split(" "))
    assert.equal(await marked(page), 0, page);
  assert.equal(await marked(null), 1, "and back to it");
});

test("this page and the Needs you page agree on what is waiting on you", async () => {
  await render();
  const chips = (status: string) =>
    [...host.querySelectorAll(`[data-routine][data-status="${status}"]`)].map((el) => el.getAttribute("data-routine"));
  assert.deepEqual([chips("needs-you"), chips("failed")], [["review"], ["backups"]]);
  await act(async () => {
    root.render(h(WorkRows.Provider, { value: rows }, h(NeedsYouPage, { narrow: false, onBack: () => {} })));
    await flush();
  });
  const listed = [...host.querySelectorAll('[aria-label="Waiting on you"] [role="option"]')].map((el) => el.id);
  assert.deepEqual(
    listed.toSorted(),
    ["needs-own-review", "needs-run-1"],
    "the same two: the approval and the failed run",
  );
});

test("when it finishes is the routine's own alert, saved with the routine", async () => {
  await render();
  await pick("brief");
  const finish = editor().querySelector('[role="switch"][aria-label="Notify me with the result"]');
  assert.equal(
    finish.getAttribute("aria-checked"),
    "true",
    "a routine in the chat tells you when it finishes by default",
  );
  await click(finish);
  await click(byText("Save routine", editor()));
  const put = fetched.find((call) => call.method === "PUT");
  assert.equal(put.url, "/api/routine-alerts/brief");
  assert.deepEqual(JSON.parse(put.body), { alerts: { finished: false } });
  assert.equal(calledWith("scheduledTasks.upsert").length, 1, "the title and schedule didn't change, the alert did");
});

test("the model is the chat's where the routine shares it, and its own where it has its own conversation", async () => {
  await render();
  await pick("brief");
  assert.match(editor().textContent, /Follows Atlas's chat/);
  // The model picker's trigger: the clock and the date fields open dialogs of their own now, so the class names the picker.
  assert.ok(!editor().querySelector(".model-trigger"), "nothing to pick: it is the chat's");
  await pick("sweep");
  assert.match(editor().textContent, /Changes the model of its own conversation/);
  assert.ok(editor().querySelector(".model-trigger"), "a conversation of its own can have a model of its own");
});

test("the page has its own route: saved in history, in the address and restored from either", () => {
  const state = {
    selected: "atlas",
    selectedThreadId: null,
    exchangeBotSlug: null,
    detailsOpen: false,
    dialog: null,
    page: "routines" as const,
  };
  const route = navigationFor(state, false);
  assert.deepEqual(route, { view: "routines" });
  assert.equal(navigationUrl(route, "/"), "/?page=routines");
  assert.deepEqual(readNavigation({ view: "routines" }), route);
  assert.equal(restoreNavigation(route, {}).page, "routines");
  // The pages beside it keep their own routes.
  assert.equal(navigationUrl({ view: "needs" }, "/"), "/?page=needs");
});

test("until T3 has answered, an empty list is loading, not an invitation", async () => {
  useApp.setState({ tasks: [], tasksLoaded: false });
  await render();
  assert.ok(host.querySelector('[aria-label="Loading routines"]'));
  assert.doesNotMatch(host.textContent, /Let your bots work on a schedule/);
  assert.match(host.querySelector("header").textContent, /No routines yet/);
  useApp.setState({ tasksLoaded: true });
  await render();
  assert.match(host.textContent, /Let your bots work on a schedule/);
});

// ---- round 6a (frames kDhqZ, xLhVN) ----
test("the routine open in the editor is marked in its bot's colour, a failed one too", async () => {
  await render();
  await pick("brief");
  assert.ok(listRow("brief").className.includes("border-bot"), "the open routine");
  assert.ok(!listRow("sweep").className.includes("border-bot"), "the others are quiet");
  assert.ok(listRow("brief").hasAttribute("data-selected"));
  await pick("backups");
  assert.ok(
    listRow("backups").className.includes("border-bot"),
    "a failure's words are red, its border the open one's",
  );
  assert.ok(!listRow("brief").className.includes("border-bot"), "and the marker moved");
});

test("Daily shows the weekday chips, all on; turning a day off makes it weekly and saves those days", async () => {
  await render();
  await pick("sweep");
  const days = () => [...editor().querySelectorAll<HTMLElement>('[role="group"][aria-label="Days"] button')];
  assert.deepEqual(
    days().map((chip) => chip.textContent),
    ["M", "T", "W", "T", "F", "S", "S"],
  );
  assert.ok(
    days().every((chip) => chip.getAttribute("aria-pressed") === "true"),
    "every day: that is Daily",
  );
  await click(editor().querySelector('button[aria-label="Monday"]'));
  const weekly = editor().querySelector('[role="radio"][aria-checked="true"]');
  assert.equal(weekly.textContent, "Weekly", "a day off makes it weekly");
  assert.equal(editor().querySelector('button[aria-label="Monday"]').getAttribute("aria-pressed"), "false");
  assert.equal(editor().querySelector('button[aria-label="Tuesday"]').getAttribute("aria-pressed"), "true");
  await click(byText("Save routine", editor()));
  assert.deepEqual(calledWith("scheduledTasks.upsert")[0].payload.schedule, {
    type: "fixed_time",
    timeOfDay: "16:00",
    weekdays: [0, 2, 3, 4, 5, 6],
  });
});

test("the time field has its clock, the footer has an icon-only trash and Save, and there is no Access field", async () => {
  await render();
  await pick("brief");
  const time = editor().querySelector('input[aria-label="Time"]');
  assert.ok(time.parentElement.querySelector("svg[data-icon=clock]"), "the clock icon sits in the field");
  const trash = editor().querySelector('footer button[aria-label="Delete routine"]');
  assert.ok(trash && trash.textContent.trim() === "", "the trash is icon-only and named");
  assert.ok(trash.querySelector("svg[data-icon=trash]"));
  await click(editor().querySelector('input[aria-label="Time"]'));
  const save = byText("Save routine", editor());
  assert.equal(save.querySelectorAll("svg").length, 0, "Save is its word");
  assert.ok(!/Access/.test(editor().textContent), "routines have no access setting of their own: the bot's governs");
});

// (#71) The model a new routine is given.
const FIXTURE_PROVIDER = {
  instanceId: "fixture",
  driver: "fixture",
  displayName: "Fixture",
  enabled: true,
  status: "ready",
  models: [
    { slug: "idle", name: "Idle" },
    { slug: "small-haiku", name: "Small Haiku" },
  ],
};
const withProvider = (hidden: string[] = []) =>
  useApp.setState({
    providers: [FIXTURE_PROVIDER],
    providerModelPreferences: { fixture: { hiddenModels: hidden, modelOrder: [] } },
    threads: { "atlas-main": { id: "atlas-main", modelSelection: { instanceId: "fixture", model: "idle" } } },
  } as never);

test("a new routine offers a cheaper model of the same provider as a hint, and Use it fills the picker", async () => {
  withProvider();
  await render();
  await click(byText("New routine", host.querySelector("header")));
  assert.match(editor().textContent, /Small Haiku\s*costs less/);
  const use = byText("Use it", editor()) as HTMLButtonElement;
  await click(use);
  assert.equal(byText("Use it", editor()), undefined, "the hint goes once the cheaper model is chosen");
  assert.match(editor().querySelector(".model-trigger")?.textContent ?? "", /Small Haiku/);
});

test("the hint never offers a model the person hid in T3", async () => {
  withProvider(["small-haiku"]);
  await render();
  await click(byText("New routine", host.querySelector("header")));
  assert.doesNotMatch(editor().textContent, /costs less/);
});

test("a new routine given another model is made paused, moved to a conversation of its own on that model, then switched on, and the model is pinned", async () => {
  withProvider();
  const answered = t3.call;
  t3.call = async (tag, payload) => {
    if (tag === "orchestration.launchThread") {
      calls.push({ tag, payload });
      return { threadId: "own-new" };
    }
    const result = await answered(tag, payload);
    if (tag === "scheduledTasks.upsert" && !tasks.some((candidate) => candidate.id === result.task.id))
      tasks.push(result.task);
    return result;
  };
  await render();
  await click(byText("New routine", host.querySelector("header")));
  await click(byText("Use it", editor()));
  await type(editor().querySelector("input:not([type])"), "Rotate logs");
  await type(editor().querySelector("textarea"), "Rotate the logs.");
  await click(byText("Create routine", editor()));
  assert.deepEqual(
    calls.map((call) => call.tag),
    ["scheduledTasks.upsert", "orchestration.launchThread", "scheduledTasks.upsert", "scheduledTasks.setEnabled"],
    "never switched on before it has its own conversation",
  );
  assert.equal(calls[0].payload.enabled, false);
  assert.deepEqual(calls[1].payload.modelSelection, { instanceId: "fixture", model: "small-haiku" });
  assert.equal(calls[2].payload.threadId, "own-new");
  assert.deepEqual(calls[2].payload.modelSelection, { instanceId: "fixture", model: "small-haiku" });
  const pin = fetched.find((call) => call.method === "PUT" && call.url.startsWith("/api/routine-models/"));
  assert.deepEqual(JSON.parse(String(pin?.body)).modelSelection, { instanceId: "fixture", model: "small-haiku" });
});

test("a new routine left on the chat's model stays in the chat and keeps that model as its own", async () => {
  withProvider();
  await render();
  await click(byText("New routine", host.querySelector("header")));
  await type(editor().querySelector("input:not([type])"), "Rotate logs");
  await type(editor().querySelector("textarea"), "Rotate the logs.");
  await click(byText("Create routine", editor()));
  assert.deepEqual(
    calls.map((call) => call.tag),
    ["scheduledTasks.upsert"],
  );
  assert.equal(calls[0].payload.enabled, true);
  assert.equal(calls[0].payload.threadId, "atlas-main");
  const pin = fetched.find((call) => call.method === "PUT" && call.url.startsWith("/api/routine-models/"));
  assert.deepEqual(JSON.parse(String(pin?.body)).modelSelection, { instanceId: "fixture", model: "idle" });
});

// #148: the page's width as Chrome lays it out beside the sidebar: 1024, 1280, 1440 and 1700 px windows.
const PAGE_AT = { 1024: 748, 1280: 1004, 1440: 1164, 1700: 1424 } as const;
/** The page measured at `width` px: happy-dom has no layout, so the page's ResizeObserver is told the width. */
const atWidth = async (width: number, run: () => Promise<void>) => {
  const real = globalThis.ResizeObserver;
  const fake = class {
    report: ResizeObserverCallback;
    constructor(report: ResizeObserverCallback) {
      this.report = report;
    }
    observe() {
      this.report([{ contentRect: { width } } as ResizeObserverEntry], this as unknown as ResizeObserver);
    }
    unobserve() {}
    disconnect() {}
  };
  Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: fake });
  try {
    await run();
  } finally {
    Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: real });
  }
};

test("at every desktop width a routine's name gets real room: the editor docks only where the list keeps it", () => {
  for (const [viewport, page] of Object.entries(PAGE_AT)) {
    const layout = routinesLayout(page);
    const list = layout.editor === "docked" ? page - EDITOR_PX : page;
    const room = titleRoom(list - 40, layout.rows);
    assert.ok(room >= TITLE_MIN_PX, `${viewport} px: the name has ${room} px (${layout.editor}, ${layout.rows})`);
  }
  assert.deepEqual(routinesLayout(PAGE_AT[1280]), { editor: "docked", rows: "stacked" });
  assert.deepEqual(routinesLayout(PAGE_AT[1024]), { editor: "overlay", rows: "columns" });
  assert.deepEqual(routinesLayout(PAGE_AT[1700]), { editor: "docked", rows: "columns" });
});

test("at 1280 px with the editor open, every row shows its name and schedule on a line of their own", async () => {
  await atWidth(PAGE_AT[1280], async () => {
    await render();
    assert.equal(host.querySelector("[data-routines-layout]").getAttribute("data-routines-layout"), "docked");
    assert.match(editor().getAttribute("aria-label"), /^Edit /, "the editor is open beside the list");
    const shown = [...host.querySelectorAll<HTMLElement>("[data-routine]")];
    assert.ok(shown.length > 0);
    for (const line of shown) {
      const title = line.querySelector("[data-routine-title]");
      assert.ok(title?.textContent.trim(), `${line.dataset.routine} shows its name`);
      assert.equal(line.dataset.rows, "stacked", `${line.dataset.routine}: state and next run go under the name`);
      assert.match(
        line.querySelector("[data-routine-text]").textContent,
        /Every|Weekdays|Sundays|When another program/,
        `${line.dataset.routine} says when it runs`,
      );
    }
    // The row the name sits in: the list beside the 440 px editor, less its padding.
    assert.ok(titleRoom(PAGE_AT[1280] - EDITOR_PX - 40, "stacked") >= 380, "the name has most of the row");
  });
});

test("at 1024 px the editor slides over the list instead of squeezing it, and closes with Escape or its button", async () => {
  await atWidth(PAGE_AT[1024], async () => {
    await render();
    assert.equal(host.querySelector("[data-routines-layout]").getAttribute("data-routines-layout"), "overlay");
    assert.ok(!editor(), "nothing opens over the list by itself");
    const backups = listRow("backups");
    assert.equal(backups.dataset.rows, "columns");
    assert.equal(backups.querySelector<HTMLElement>("[data-routine-text]").style.minWidth, `${TITLE_MIN_PX}px`);
    await pick("backups");
    assert.equal(host.querySelector("[data-routine-editor]").getAttribute("data-routine-editor"), "overlay");
    await press(document.body, "Escape");
    assert.ok(!editor(), "Escape closes it");
    await pick("brief");
    await click(editor().querySelector('button[aria-label="Close"]'));
    assert.ok(!editor(), "its close button closes it");
    assert.ok(listRow("brief"), "the list is still there");
  });
});

// ---- what "More options" keeps out of sight is said where it is closed ----
const capOf = (taskId: string, over: Record<string, unknown> = {}) => ({
  key: `routine:${taskId}`,
  limitUsd: 5,
  period: "r1",
  state: { phase: "ok" },
  spentUsd: 1,
  unpricedTokens: 0,
  ...over,
});
/** The gateway's spend answer, with these caps; what the page sends to it is kept in `sent`. */
const withCaps = (caps: Record<string, unknown>[]) => {
  const sent: { url: string; method: string; body: unknown }[] = [];
  const before = globalThis.fetch;
  const view = { bots: {}, runs: {}, caps: Object.fromEntries(caps.map((cap) => [cap.key, cap])), pricedModels: 3 };
  globalThis.fetch = async (url, init) => {
    const target = String(url);
    if (!target.startsWith("/api/spend")) return before(url, init);
    if (init?.method && init.method !== "GET")
      sent.push({ url: target, method: init.method, body: init.body ? JSON.parse(String(init.body)) : null });
    return Response.json(view);
  };
  return sent;
};
const settle = () =>
  act(async () => {
    for (let n = 0; n < 6; n++) await flush();
  });
const moreToggle = () => buttons(editor()).find((el) => el.textContent.trim().startsWith("More options"));
const problem = () => moreToggle().querySelector("[data-more-problem]")?.textContent ?? null;
const limitInput = () => editor().querySelector<HTMLInputElement>(".kin-cap-input input");

test("a routine its spending limit paused says the limit is why, with Continue anyway in reach and More options closed", async () => {
  const sent = withCaps([
    capOf("papers", { state: { phase: "paused", at: ago(HOUR), cause: { kind: "budget" } }, spentUsd: 5.2 }),
  ]);
  await render();
  await pick("papers");
  await settle();
  const state = editor().querySelector(".routine-state");
  assert.match(state.textContent, /Paused by the spending limit/);
  assert.match(state.textContent, /\$5\.20 of \$5\.00/);
  assert.doesNotMatch(state.textContent, /Resume/, "resuming it would only stop it again");
  assert.equal(moreToggle().getAttribute("aria-expanded"), "false");
  assert.equal(problem(), "paused by the limit");
  assert.match(listRow("papers").textContent, /Paused by the limit/, "and so does its row");
  await click(byText("Continue anyway", state));
  assert.deepEqual(
    sent.map((call) => call.url),
    ["/api/spend/caps/routine%3Apapers/continue"],
  );
});

test("a limit that counts nothing is said on the closed More options", async () => {
  withCaps([capOf("brief", { spentUsd: 0, unpricedTokens: 900 })]);
  await render();
  await pick("brief");
  await settle();
  assert.equal(problem(), "limit isn't counting");
  await click(moreToggle());
  assert.equal(problem(), null, "open, it is in plain sight");
});

test("a limit typed and not saved counts as an unsaved change, and Save saves it", async () => {
  const sent = withCaps([capOf("brief")]);
  await render();
  await pick("brief");
  await settle();
  assert.ok(byText("Save routine", editor()).disabled, "nothing to save yet");
  await click(moreToggle());
  await type(limitInput(), "12.50");
  await click(moreToggle());
  assert.equal(problem(), "limit not saved");
  assert.ok(!byText("Save routine", editor()).disabled);
  await pick("backups");
  assert.ok(host.querySelector('[role="alertdialog"]'), "leaving asks first");
  await click(byText("Keep editing", host.querySelector('[role="alertdialog"]')));
  await click(byText("Save routine", editor()));
  await settle();
  assert.deepEqual(sent, [{ url: "/api/spend/caps/routine%3Abrief", method: "PUT", body: { limitUsd: 12.5 } }]);
  assert.deepEqual(calledWith("scheduledTasks.upsert"), [], "the routine itself didn't change");
});

test("a limit that isn't one stops the save and opens More options on it", async () => {
  const sent = withCaps([capOf("brief")]);
  await render();
  await pick("brief");
  await settle();
  await click(moreToggle());
  await type(limitInput(), "a lot");
  await click(moreToggle());
  assert.equal(problem(), "invalid limit");
  await click(byText("Save routine", editor()));
  assert.equal(moreToggle().getAttribute("aria-expanded"), "true", "the field is on screen");
  assert.match(editor().textContent, /Type a limit in dollars/);
  assert.deepEqual(sent, []);
});

const historyRow = (id: string, status: string, state: string | null, source = "execution") => ({
  id,
  taskId: "brief",
  at: ago(HOUR),
  status,
  trigger: "scheduled",
  threadId: "atlas-main",
  runId: id,
  source,
  state,
});

test("History gives the check only to a run that ended well; one that waits, waits in line or was stopped says so", async () => {
  const before = globalThis.fetch;
  globalThis.fetch = async (url, init) =>
    /routine-history\?task=/.test(String(url))
      ? Response.json({
          observingSince: ago(DAY),
          incomplete: false,
          observing: true,
          rows: [
            historyRow("w", "waiting", "running"),
            historyRow("q", "queued", "running"),
            historyRow("r", "running", "running"),
            historyRow("c", "cancelled", null),
            historyRow("d", "dispatched", null, "dispatch"),
            historyRow("u", "somewhere_new", null),
            historyRow("o", "completed", "ok"),
          ],
        })
      : before(url, init);
  await render();
  await pick("brief");
  await click(editor().querySelector('[role="tab"]:nth-child(2)'));
  await settle();
  const runs = [...editor().querySelectorAll<HTMLElement>("[data-run]")];
  assert.deepEqual(
    runs.map((run) => run.dataset.state),
    ["waiting", "queued", "running", "cancelled", "dispatched", "unknown", "ok"],
  );
  assert.deepEqual(
    runs.map((run) => !!run.querySelector(".run-row-icon svg[data-icon=check]")),
    [false, false, false, false, false, false, true],
  );
  assert.deepEqual(
    runs.map((run) => run.querySelector(".font-medium").textContent.replace(/^[^·]*· /, "")),
    ["Waits for you", "In line", "Running now", "Stopped by you", "Started", "No result known", "Ran"],
    "never a raw status",
  );
});

test("the waiting routine's button opens Needs you on its own request", async () => {
  await render();
  await pick("review");
  await click(byText("Review in Needs you", editor()));
  assert.equal(useApp.getState().page, "needs");
  assert.equal(useApp.getState().needsFocus, "own-review");
});

/** What the gateway has of a week; null: it doesn't answer. */
let weekRows: object | null = null;

/** The accounts a bot can watch, as the gateway says. */
let watchable: object[] = [];
const gmail = {
  source: "mail",
  app: "gmail",
  appName: "Gmail",
  account: "acc",
  accountName: "bills@acme.test",
  state: "ok",
};
/** The gateway's side of what starts a routine: the rooms of a bot, how a form's trigger stands, and what is saved. */
function withTriggers(views: Record<string, unknown> = {}, look: object = {}) {
  const answer = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const target = String(url);
    if (!target.startsWith("/api/routine-triggers")) return answer(url, init);
    fetched.push({ url: target, method: init?.method ?? "GET", body: init?.body });
    if (target.includes("/rooms?")) return Response.json({ rooms: [{ id: "fin", name: "Finance", people: 4 }] });
    if (target.includes("/accounts?")) return Response.json({ accounts: watchable });
    if (target.endsWith("/check")) return Response.json(Object.values(views)[0]);
    if (target.endsWith("/look") || init?.method === "PUT")
      return Response.json({
        ...JSON.parse(String(init?.body)),
        place: "Finance",
        quiet: null,
        problem: null,
        ...look,
      });
    return Response.json({ triggers: views });
  };
  useRoutineTriggers.setState({ views: {}, loaded: false });
}
const quietView = (more: object = {}) => ({
  trigger: { kind: "quiet", where: { type: "room", id: "fin" }, minutes: 30 },
  answer: { type: "room", id: "fin" },
  place: "Finance",
  quiet: { state: "counting", since: ago(18 * MIN), dueAt: ago(-12 * MIN) },
  problem: null,
  ...more,
});

test("a routine that waits for a conversation to go quiet is saved with the room and the time, and T3 gets a routine only Kinbot calls", async () => {
  withTriggers();
  await render();
  await pick("brief");
  await click(radios().find((el) => el.textContent === "On event"));
  assert.match(checked().textContent, /On event/);
  await click(byText("Save routine", editor()));
  assert.match(editor().textContent, /Choose a conversation/, "a room is needed");
  assert.equal(calledWith("scheduledTasks.upsert").length, 0);
  const rooms = [...editor().querySelectorAll<HTMLElement>('[role="combobox"]')].find((el) =>
    /Choose a conversation/.test(el.textContent ?? ""),
  );
  await click(rooms);
  await click([...document.querySelectorAll('[role="option"]')].find((el) => /Finance.*4 people/.test(el.textContent)));
  await click(radios().find((el) => el.textContent === "1 hour"));
  await click(byText("Save routine", editor()));
  const [upsert] = calledWith("scheduledTasks.upsert");
  assert.deepEqual(upsert.payload.schedule, {
    type: "webhook",
    signature: null,
    dedupe: { replayKey: "{{body.key}}" },
    filters: [],
  });
  const saved = fetched.find((one) => one.method === "PUT" && one.url === "/api/routine-triggers/brief");
  assert.deepEqual(JSON.parse(String(saved?.body)), {
    bot: "atlas",
    trigger: { kind: "quiet", where: { type: "room", id: "fin" }, minutes: 60 },
    answer: { type: "room", id: "fin" },
  });
});

test("a routine Kinbot starts says what it waits for and how long is left, runs by hand through Kinbot, and shows no address", async () => {
  withTriggers({ papers: quietView() });
  await render();
  assert.match(listRow("papers").textContent, /When Finance is quiet for 30 min/);
  assert.equal(host.querySelector("h2[id^='routines-']")?.textContent, "On events", "what happens comes first");
  await pick("papers");
  assert.match(editor().textContent, /Quiet for 18 min · runs in 12 min/);
  assert.doesNotMatch(editor().textContent, /Copy URL|private URL/);
  assert.ok(byText("Run now", editor()));
  await click(byText("Run now", editor()));
  assert.ok(fetched.some((one) => one.method === "POST" && one.url === "/api/routine-triggers/papers/run"));
  assert.equal(calledWith("scheduledTasks.runNow").length, 0, "T3 doesn't run a webhook routine by hand");
});

test("a routine whose room is gone, or that its bot left, says so with the way out", async () => {
  withTriggers({ papers: quietView({ quiet: null, problem: { why: "gone" } }) });
  await render();
  await pick("papers");
  assert.match(editor().textContent, /The room Finance was deleted/);
  assert.ok(byText("Choose another", editor()) && byText("Delete routine", editor()));
  withTriggers({ papers: quietView({ quiet: null, problem: { why: "bot-left" } }) });
  await act(() => loadRoutineTriggers());
  assert.match(editor().textContent, /isn't in this room any more/);
});

test("changing it back to a time stops Kinbot from watching before T3 hears of the time", async () => {
  withTriggers({ papers: quietView() });
  await render();
  await pick("papers");
  await click(radios().find((el) => el.textContent === "Daily"));
  await click(byText("Save routine", editor()));
  assert.ok(fetched.some((one) => one.method === "DELETE" && one.url === "/api/routine-triggers/papers"));
  assert.equal(calledWith("scheduledTasks.upsert")[0].payload.schedule.type, "fixed_time");
});

const mailView = (more: object = {}) => ({
  trigger: {
    kind: "app",
    source: "mail",
    app: "gmail",
    account: "acc",
    conditions: [{ field: "subject", words: "invoice" }],
  },
  answer: { type: "chat" },
  place: "bills@acme.test",
  quiet: null,
  problem: null,
  app: { lastLook: ago(MIN), last: null },
  ...more,
});
const previewed = () => act(() => new Promise((resolve) => setTimeout(resolve, 750)));

test("a routine that waits for an e-mail shows what it would have done in the last week and is saved with its conditions", async () => {
  watchable = [gmail];
  withTriggers({}, { preview: { runs: 3, more: false, items: [{ title: "December invoice", at: ago(DAY) }] } });
  await render();
  await pick("brief");
  await click(radios().find((el) => el.textContent === "On event"));
  await click(radios().find((el) => /Something new in an app/.test(el.textContent)));
  await previewed();
  assert.match(editor().textContent, /In the last 7 days it would have run 3 times.*December invoice.*yesterday/);
  await type(editor().querySelector('input[aria-label="Subject has"]'), "invoice, bill");
  await click(byText("Another condition", editor()));
  await click(byText("Has a file", editor()));
  await click(byText("Save routine", editor()));
  const saved = fetched.find((one) => one.method === "PUT" && one.url === "/api/routine-triggers/brief");
  assert.deepEqual(JSON.parse(String(saved?.body)), {
    bot: "atlas",
    trigger: {
      kind: "app",
      source: "mail",
      app: "gmail",
      account: "acc",
      conditions: [
        { field: "subject", words: "invoice, bill" },
        { field: "attachment", words: "" },
      ],
    },
    answer: { type: "chat" },
  });
});

test("with no e-mail or calendar connected, the form says which work and how to connect one", async () => {
  watchable = [];
  withTriggers();
  await render();
  await pick("brief");
  await click(radios().find((el) => el.textContent === "On event"));
  await click(radios().find((el) => /Something new in an app/.test(el.textContent)));
  assert.match(editor().textContent, /Connect an e-mail or a calendar.*Gmail and Google Calendar/);
  assert.ok(byText("Connect app", editor()));
  await click(byText("Save routine", editor()));
  assert.equal(calledWith("scheduledTasks.upsert").length, 0);
});

test("a sign-in that ran out, a bot with no access and a look that failed each say what to do", async () => {
  watchable = [gmail];
  const says = async (stopped: object, words: RegExp, button?: string) => {
    withTriggers({ papers: mailView({ problem: stopped }) });
    await act(() => loadRoutineTriggers());
    assert.match(editor().textContent, words);
    if (button) assert.ok(byText(button, editor()), button);
  };
  withTriggers({ papers: mailView() });
  await render();
  await pick("papers");
  assert.match(listRow("papers").textContent, /When an e-mail comes with invoice/);
  await says(
    { why: "signed-out", since: ago(DAY) },
    /bills@acme.test was disconnected.*since yesterday/,
    "Connect again",
  );
  await says({ why: "app-level" }, /Pesquisa may not read this app/);
  await says({ why: "look-failed", at: ago(0), nextAt: ago(-5 * MIN) }, /tries again by itself in 5 min/, "Try now");
  await click(byText("Try now", editor()));
  assert.ok(fetched.some((one) => one.method === "POST" && one.url === "/api/routine-triggers/papers/check"));
});

test("what came together is said once, with what each was", async () => {
  watchable = [gmail];
  const last = { at: ago(MIN), count: 12, titles: ["Invoice 1", "Invoice 2"] };
  withTriggers({ papers: mailView({ app: { lastLook: ago(MIN), last } }) });
  await render();
  await pick("papers");
  assert.match(editor().textContent, /12 e-mails came together/);
  await click(byText("See the 12", editor()));
  assert.match(editor().textContent, /Invoice 1.*Invoice 2.*and 10 more/);
});

const failedRun = (id: string, taskId: string, at: string) => ({
  id,
  taskId,
  at,
  status: "failed",
  trigger: "scheduled",
  threadId: "t-run",
  runId: "run-1",
  source: "execution",
  state: "failed",
});
const openWeek = async (props: Record<string, unknown> = {}) => {
  await render(props);
  await click(byText("See week"));
  await act(async () => flush());
};
const weekCard = (words: RegExp) =>
  [...host.querySelectorAll<HTMLElement>("[data-week-card]")].find((el) =>
    words.test(el.getAttribute("aria-label") ?? ""),
  );

test("See week opens the week; a run opens what happened, runs again, and Back returns to the list", async () => {
  weekRows = { tasks: { backups: [failedRun("r1", "backups", ago(5 * HOUR))] }, oldest: ago(20 * DAY) };
  await openWeek();
  assert.equal(useApp.getState().routinesWeek, true);
  assert.match(host.textContent, /Week.*1 ran · 1 failed/);
  await click(weekCard(/Check backups.*failed/));
  assert.match(host.querySelector("aside").textContent, /It didn't finish/);
  await click(byText("Run again", host.querySelector("aside")));
  assert.deepEqual(
    calledWith("scheduledTasks.runNow").map((call) => call.payload),
    [{ id: "backups" }],
  );
  await click(byText("Adjust the routine"));
  assert.equal(useApp.getState().routinesWeek, false);
  assert.match(editor().getAttribute("aria-label"), /Check backups/);
});

test("the week's filters: one bot, and only the ones that failed", async () => {
  weekRows = { tasks: { backups: [failedRun("r1", "backups", ago(5 * HOUR))] }, oldest: ago(20 * DAY) };
  await openWeek();
  const names = () =>
    new Set([...host.querySelectorAll<HTMLElement>("[data-week-card]")].map((el) => el.dataset.weekCard));
  assert.ok(names().size > 1);
  await click(buttons().find((el) => el.textContent === "Only the ones that failed1"));
  assert.deepEqual([...names()], ["backups"]);
  await click(buttons().find((el) => el.textContent === "Atlas" && el.hasAttribute("aria-pressed")));
  assert.match(host.textContent, /Nothing failed this week/);
  await click(byText("Show all"));
  assert.ok(names().size > 0 && !names().has("backups"));
});

test("a week that couldn't be read, and one from before what is kept, each say so", async () => {
  weekRows = null;
  await openWeek();
  assert.match(host.textContent, /Couldn't load the week.*The routines go on running as usual/);
  weekRows = { tasks: {}, oldest: ago(DAY) };
  await click(byText("Try again"));
  assert.doesNotMatch(host.textContent, /Couldn't load/);
  await click(host.querySelector('[aria-label="Previous week"]'));
  assert.match(host.textContent, /Kinbot didn't keep this week.*isn't a failure/);
  await click(byText("Back to today"));
  assert.doesNotMatch(host.textContent, /didn't keep/);
});

test("on a phone the week is one day at a time, and a run opens over it", async () => {
  weekRows = { tasks: { backups: [failedRun("r1", "backups", ago(30 * HOUR))] }, oldest: ago(20 * DAY) };
  await openWeek({ narrow: true });
  assert.equal(weekCard(/Check backups.*failed/), undefined, "it was yesterday");
  await click(host.querySelector('[aria-label^="Sat 5"]'));
  await click(weekCard(/Check backups.*failed/));
  assert.match(host.querySelector("aside").textContent, /It didn't finish/);
  assert.ok(!host.querySelector(".wk-day-phone"), "over the day");
  await click(host.querySelector('aside [aria-label="Back"]'));
  assert.ok(host.querySelector(".wk-day-phone"));
});

test("a trigger the gateway refuses leaves the routine its time: T3 isn't told anything", async () => {
  withTriggers({}, {});
  const answer = globalThis.fetch;
  globalThis.fetch = async (url, init) =>
    init?.method === "PUT" && String(url).startsWith("/api/routine-triggers/")
      ? Response.json({ error: "That conversation can't be watched." }, { status: 409 })
      : answer(url, init);
  await render();
  await pick("brief");
  await click(radios().find((el) => el.textContent === "On event"));
  await click([...editor().querySelectorAll('[role="combobox"]')].find((el) => /Choose a conv/.test(el.textContent)));
  await click([...document.querySelectorAll('[role="option"]')].find((el) => /Finance/.test(el.textContent)));
  await click(byText("Save routine", editor()));
  assert.equal(calledWith("scheduledTasks.upsert").length, 0);
  assert.match(editor().textContent, /can't be watched/);
});

test("the page saves a routine where the gateway bound it, not where it was", async () => {
  withTriggers({ papers: quietView() }, { bound: "room-thread" });
  await render();
  await pick("papers");
  await click(radios().find((el) => el.textContent === "1 hour"));
  await click(byText("Save routine", editor()));
  const [{ payload }] = calledWith("scheduledTasks.upsert");
  assert.deepEqual([payload.threadId, payload.threadMode], ["room-thread", "continue"]);
});

test("a paused routine, one at its limit and one whose trigger was lost say so", async () => {
  withTriggers({ papers: quietView({ quiet: { state: "paused" } }) });
  await render();
  await pick("papers");
  assert.match(editor().textContent, /Paused: no silence counts/);
  const until = new Date(now + HOUR).toISOString();
  withTriggers({ papers: quietView({ problem: { why: "limit", per: "day", until } }) });
  await act(() => loadRoutineTriggers());
  assert.match(editor().textContent, /It ran 40 times in 24 hours.*goes on today at 1:00 PM/);
  const night = new Date(now + 15 * HOUR).toISOString();
  withTriggers({ papers: quietView({ problem: { why: "limit", per: "day", until: night } }) });
  await act(() => loadRoutineTriggers());
  assert.match(editor().textContent, /goes on tomorrow at 3:00 AM/);
  withTriggers({});
  const dedupe = { replayKey: "{{body.key}}" };
  const lost = { enabled: true, schedule: { type: "webhook", signature: null, dedupe } };
  await act(async () =>
    useApp.setState(
      (s) => ({ tasks: s.tasks.map((one) => (one.id === "papers" ? { ...one, ...lost } : one)) }) as never,
    ),
  );
  await act(() => loadRoutineTriggers());
  assert.match(listRow("papers").textContent, /choose what to watch/);
  assert.doesNotMatch(host.textContent, /Summarize new papers[^.]*another program calls/i);
  assert.match(editor().textContent, /Kinbot lost what this routine was watching/);
});

test("deleting a room says which routines answer in it and go on elsewhere, and which only watched it and stop", async () => {
  withTriggers({ papers: quietView() });
  await act(async () =>
    useApp.setState(
      (s) =>
        ({
          rooms: { fin: { id: "fin", threadIds: ["room-atlas"], members: [] } },
          tasks: s.tasks.map((one) => (one.id === "brief" ? { ...one, threadId: "room-atlas" } : one)),
        }) as never,
    ),
  );
  await act(async () => {
    root.render(h(RoomRoutinesNote, { roomId: "fin" }));
    await flush();
    await flush();
  });
  assert.match(
    host.textContent,
    /The routine “Daily brief” answers here. It goes on, in another conversation with its bot/,
    "not the one that stops",
  );
  assert.match(host.textContent, /The routine “Summarize new papers” watches this room, so it stops/);
  await act(async () => root.render(h(RoomRoutinesNote, { roomId: "other" })));
  assert.equal(host.textContent, "");
});

/** The routine of the page that is paused, turned on. */
const papersOn = () =>
  act(async () =>
    useApp.setState(
      (s) => ({ tasks: s.tasks.map((one) => (one.id === "papers" ? { ...one, enabled: true } : one)) }) as never,
    ),
  );
const onApp = async () => {
  await render();
  await pick("brief");
  await click(radios().find((el) => el.textContent === "On event"));
  await click(radios().find((el) => /Something new in an app/.test(el.textContent)));
};

test("an app Kinbot doesn't understand is said to be there: never nothing new, and never asked to be connected", async () => {
  watchable = [{ ...gmail, state: "unsupported" }];
  withTriggers();
  await onApp();
  assert.match(editor().textContent, /Couldn't understand the e-mail app's answer.*It is connected/);
  assert.equal(byText("Connect app", editor()), undefined);
  watchable = [gmail];
  withTriggers({ papers: mailView({ problem: { why: "unrecognized" } }) });
  await act(() => loadRoutineTriggers());
  await pick("papers");
  if (byText("Discard", host)) await click(byText("Discard", host));
  await papersOn();
  assert.match(editor().textContent, /Couldn't understand the e-mail app's answer/);
  assert.match(listRow("papers").textContent, /app not recognized/);
  await click(byText("Try now", editor()));
  assert.ok(fetched.some((one) => one.url === "/api/routine-triggers/papers/check"));
});

test("not being told which apps there are isn't there being none", async () => {
  watchable = [gmail];
  withTriggers();
  const answer = globalThis.fetch;
  let away = true;
  globalThis.fetch = async (url, init) =>
    away && String(url).includes("/accounts?") ? Response.json({ error: "away" }, { status: 502 }) : answer(url, init);
  await onApp();
  assert.match(editor().textContent, /Couldn't see your apps just now/);
  assert.equal(byText("Connect app", editor()), undefined);
  away = false;
  await click(byText("Try now", editor()));
  await previewed();
  assert.match(editor().textContent, /bills@acme.test/);
});

test("a look that failed in a form that isn't saved can be made again", async () => {
  watchable = [gmail];
  const look: { problem: object | null; preview?: object } = {
    problem: { why: "look-failed", at: ago(0), nextAt: ago(-5 * MIN) },
  };
  withTriggers({}, look);
  await onApp();
  await previewed();
  fetched.length = 0;
  await click(byText("Try now", editor()));
  await previewed();
  assert.equal(fetched.filter((one) => one.url.endsWith("/look")).length, 1);
});

test("a routine whose bot left the room it answers in says so, and is put back there or given the chat", async () => {
  watchable = [gmail];
  const left = {
    answer: { type: "room", id: "sales" },
    problem: { why: "answer-left", place: "Sales" },
  };
  withTriggers({ papers: mailView(left) });
  await render();
  await pick("papers");
  await papersOn();
  assert.match(listRow("papers").textContent, /out of the room/);
  assert.match(editor().textContent, /Pesquisa isn't in the room Sales any more/);
  const joined = { id: "sales", members: [{ slug: "atlas" }] };
  const rest = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (!String(url).startsWith("/api/rooms/sales")) return rest(url, init);
    fetched.push({ url: String(url), method: init?.method ?? "GET", body: init?.body });
    return Response.json({ room: joined, ...joined });
  };
  await click(byText("Put Pesquisa in the room", editor()));
  const put = fetched.find((one) => one.url === "/api/rooms/sales" && one.method !== "GET");
  assert.deepEqual(JSON.parse(String(put?.body)).members, ["atlas", "pesquisa"]);
  assert.ok(
    fetched.some((one) => one.url === "/api/routine-triggers/papers/check"),
    "and it is looked at again",
  );
  await click(byText("Answer in the chat", editor()));
  assert.doesNotMatch(editor().textContent, /isn't in the room Sales/);
  await click(byText("Save routine", editor()));
  const saved = fetched.find((one) => one.method === "PUT" && one.url === "/api/routine-triggers/papers");
  assert.deepEqual(JSON.parse(String(saved?.body)).answer, { type: "chat" });
  // The same for one that watches a conversation.
  withTriggers({ papers: quietView({ ...left, quiet: null }) });
  await act(() => loadRoutineTriggers());
  assert.match(editor().textContent, /Pesquisa isn't in the room Sales any more/);
  assert.doesNotMatch(editor().textContent, /Couldn't look at the conversation/);
});

test("what another routine made and started nothing is said, and so is an app's routine at its limit", async () => {
  watchable = [gmail];
  const skipped = { at: ago(MIN), count: 5, titles: ["Re: Invoice", "Out of office", "Auto reply", "Four"] };
  withTriggers(
    { papers: mailView({ app: { lastLook: ago(MIN), last: null, skipped } }) },
    { preview: { runs: 0, more: false, items: [] } },
  );
  await render();
  await pick("papers");
  await previewed();
  assert.match(editor().textContent, /5 e-mails didn't start the routine.*press Run now.*Re: Invoice.*and 2 more/);
  const until = new Date(now + HOUR).toISOString();
  withTriggers({ papers: mailView({ problem: { why: "limit", per: "hour", until } }) });
  await papersOn();
  await act(() => loadRoutineTriggers());
  assert.match(listRow("papers").textContent, /at its limit/);
  assert.match(editor().textContent, /It ran 6 times in an hour.*goes on today at 1:00 PM/);
  assert.doesNotMatch(editor().textContent, /left out/);
  const mail = mailView({ problem: { why: "limit", per: "hour", until } });
  const starting = {
    kind: "app",
    source: "calendar",
    app: "google-calendar",
    account: null,
    conditions: [],
    when: "starting",
    lead: 5,
  };
  withTriggers({ papers: { ...mail, trigger: starting } });
  await act(() => loadRoutineTriggers());
  assert.match(editor().textContent, /An event that starts before then is left out/);
  withTriggers({
    papers: mailView({ app: { lastLook: ago(MIN), last: null, skipped: null, lost: { at: ago(MIN), count: 1 } } }),
  });
  await act(() => loadRoutineTriggers());
  assert.match(editor().textContent, /1 e-mail couldn't be read/);
  assert.doesNotMatch(listRow("papers").textContent, /Blocked/, "it goes on by itself");
});

const title = (id: string) => useApp.getState().tasks.find((one) => one.id === id)!.title;
test("starting a room over says which routines go on elsewhere: its discussions', and the room's own with an older T3", async () => {
  // Kinbot has "papers" answer in the room, which is still there.
  withTriggers({ papers: quietView() });
  const bind: Record<string, string> = { brief: "room-atlas", sweep: "talk-atlas", papers: "room-atlas" };
  const over = async (freshContext: boolean) => {
    await act(async () =>
      useApp.setState(
        (s) =>
          ({
            runtimeFeatures: { ...s.runtimeFeatures, freshContext },
            rooms: {
              fin: { id: "fin", threadIds: ["room-atlas", "talk-atlas"], members: [{ threadId: "room-atlas" }] },
            },
            tasks: s.tasks.map((one) => ({ ...one, threadId: bind[one.id] ?? one.threadId })),
          }) as never,
      ),
    );
    await act(async () => {
      root.render(h(RoomRoutinesNote, { roomId: "fin", startOver: true }));
      await flush();
      await flush();
    });
    return host.textContent;
  };
  const kept = await over(true);
  assert.ok(kept.includes(title("sweep")) && !kept.includes(title("brief")), kept);
  const older = await over(false);
  assert.ok(older.includes(title("sweep")) && older.includes(title("brief")), older);
  assert.ok(!older.includes(title("papers")));
  assert.doesNotMatch(older, /watches/);
});

test("a time T3 refuses leaves the routine what it watched", async () => {
  withTriggers({ papers: quietView() });
  const answered = t3.call;
  t3.call = async (tag, payload) => {
    if (tag === "scheduledTasks.upsert") throw new Error("T3 is away");
    return answered(tag, payload);
  };
  await render();
  await pick("papers");
  await click(radios().find((el) => el.textContent === "Daily"));
  await click(byText("Save routine", editor()));
  const asked = fetched.filter((one) => one.url === "/api/routine-triggers/papers");
  assert.deepEqual(
    asked.map(({ method }) => method),
    ["DELETE", "PUT"],
  );
  const { trigger, answer } = quietView();
  assert.deepEqual(JSON.parse(String(asked[1]?.body)), { bot: "pesquisa", trigger, answer });
});
