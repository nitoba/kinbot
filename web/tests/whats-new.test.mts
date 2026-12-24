// "What's new" (issue #200): the dialog, the sidebar corner and the host that opens it by itself, mounted for real in
// happy-dom with the gateway's answers made by the test. Booleans, strings and counts are compared, never DOM elements.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, afterEach, beforeEach, test } from "node:test";
import { MessageChannel } from "node:worker_threads";
import { Window } from "happy-dom";
import { buildOnce, domWindow, entryChunk, passTime } from "./support.mts";

const channels = [];
globalThis.MessageChannel = class extends MessageChannel {
  constructor() {
    super();
    channels.push(this);
  }
};
const window = domWindow(new Window({ url: "http://whats-new.test", width: 1440, height: 900 }));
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
  return (this.hidden || this.closest(".bot-mobile-only-header")
    ? []
    : [{ width: 32, height: 32 }]) as unknown as DOMRectList;
};

const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  define: { "process.env.NODE_ENV": '"development"' },
  plugins: [
    {
      name: "whats-new-entry",
      resolveId: (id) => (id.endsWith("virtual:whats-new") ? "\0whats-new" : undefined),
      load: (id) =>
        id === "\0whats-new"
          ? `export { createElement, act } from "react";
             export { createRoot } from "react-dom/client";
             export { WhatsNew } from ${JSON.stringify(`${src}components/kinbot/WhatsNew.tsx`)};
             export { WhatsNewBadge, WhatsNewHost, WhatsNewIconButton } from ${JSON.stringify(`${src}components/kinbot/WhatsNewBadge.tsx`)};
             export { useAutoUpdateNotice } from ${JSON.stringify(`${src}components/RemoteAccess.tsx`)};
             export { useApp } from ${JSON.stringify(`${src}store.ts`)};
             export { QuestionCard } from ${JSON.stringify(`${src}components/kinbot/QuestionCard.tsx`)};
             export { SecretCard } from ${JSON.stringify(`${src}components/kinbot/SecretCard.tsx`)};
             export { ExecutorConnectCard } from ${JSON.stringify(`${src}components/ExecutorConnectCard.tsx`)};
             export { WorkRows } from ${JSON.stringify(`${src}components/useWorkOverview.ts`)};
             export { UpdateButton } from ${JSON.stringify(`${src}components/Sidebar.tsx`)};
             export { useSystemInfo, useUpdateRun, watchSystem } from ${JSON.stringify(`${src}lib/kinbot/systemInfo.ts`)};
             export { threadAwaits, useWaitingCards } from ${JSON.stringify(`${src}lib/kinbot/awaitsOwner.ts`)};
             export { useHelperRequests } from ${JSON.stringify(`${src}lib/kinbot/helperBots.ts`)};
             export { chatDraft } from ${JSON.stringify(`${src}lib/chatDrafts.ts`)};
             export { useWhatsNew, openedFor } from ${JSON.stringify(`${src}lib/kinbot/whatsNewStore.ts`)};
             export { useOnboardingStore } from ${JSON.stringify(`${src}lib/kinbot/onboarding.ts`)};
             export { useAccount } from ${JSON.stringify(`${src}lib/kinbot/account/accountStore.ts`)};
             export { setLocale } from ${JSON.stringify(`${src}lib/i18n.ts`)};
             export * as lib from ${JSON.stringify(`${src}lib/kinbot/whatsNew.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:whats-new", write: false },
});
const testDir = await mkdtemp(join(process.env.TMPDIR || tmpdir(), "whats-new-"));
const testEntry = join(testDir, "components.mjs");
await writeFile(testEntry, entryChunk(bundle).code);
const {
  createElement: h,
  act,
  createRoot,
  WhatsNew,
  WhatsNewBadge,
  WhatsNewHost,
  WhatsNewIconButton,
  useAutoUpdateNotice,
  useApp,
  useWhatsNew,
  openedFor,
  ExecutorConnectCard,
  QuestionCard,
  SecretCard,
  UpdateButton,
  WorkRows,
  chatDraft,
  threadAwaits,
  useHelperRequests,
  useSystemInfo,
  useUpdateRun,
  useWaitingCards,
  watchSystem,
  useOnboardingStore,
  useAccount,
  setLocale,
  lib,
} = await import(pathToFileURL(testEntry).href);
after(async () => {
  for (const channel of channels) {
    channel.port1.close();
    channel.port2.close();
  }
  await window.happyDOM.close();
  await rm(testDir, { recursive: true });
});

// ---------- the gateway's answers ----------
const file = (extra = {}) => ({
  important: true,
  date: null,
  moreFixes: 0,
  fixes: [],
  items: [
    {
      icon: "languages",
      title: { en: "Kinbot in Portuguese", "pt-BR": "Kinbot em português" },
      text: { en: "Pick the language in Settings.", "pt-BR": "Escolha o idioma em Configurações." },
      try: { go: "settings/general", label: { en: "Try it", "pt-BR": "Experimentar" } },
    },
    {
      icon: "bot",
      title: { en: "New bots with your OK", "pt-BR": "Novos bots com o seu OK" },
      text: { en: "The request lands in Needs you.", "pt-BR": "O pedido chega em Precisa de você." },
    },
  ],
  ...extra,
});
const entry = (version: string, extra = {}) => ({
  version,
  date: "2026-12-05",
  important: true,
  url: `https://github.com/nitoba/kinbot/releases/tag/v${version}`,
  file: file(),
  notes: null,
  ...extra,
});
const BODY = `**v0.2.0** · 2 changes from 1 contributor

- **A body highlight.** <img src=x onerror=alert(1)> Safe words.

<details>
<summary>Full changelog</summary>

## What's Changed
* Fix one by @nitoba in https://github.com/nitoba/kinbot/pull/1
* Fix two by @nitoba in https://github.com/nitoba/kinbot/pull/2

</details>
`;
let whatsNew: any;
let settings: any;
let saved: any[];
let failWhatsNew: boolean;
let whatsNewCalls: string[];
let statsPending: boolean;
let statsWait: Promise<void> | null;
let systemCalls: number;
let helperRequests: unknown[];
let system: any;
const answer = async (path: string, init?: RequestInit) => {
  if (path.startsWith("/api/whats-new")) {
    whatsNewCalls.push(path);
    return failWhatsNew ? Response.json({ error: "down" }, { status: 500 }) : Response.json(whatsNew);
  }
  if (path.startsWith("/api/settings") && init?.method === "PUT") {
    const patch = JSON.parse(String(init.body));
    saved.push(patch);
    settings = { ...settings, ...patch };
    return Response.json(settings);
  }
  if (path.startsWith("/api/settings")) return Response.json(settings);
  if (path.startsWith("/api/helper-requests")) return Response.json({ requests: helperRequests });
  if (path.startsWith("/api/telemetry")) await statsWait;
  if (path.startsWith("/api/telemetry"))
    return Response.json({ asked: !statsPending, blockedBy: null, endpoint: true, enabled: false });
  if (path.startsWith("/api/system/update-notice")) return Response.json({});
  if (path.startsWith("/api/system")) {
    systemCalls++;
    return Response.json(system);
  }
  return Response.json({});
};

let root, host;
beforeEach(() => {
  failWhatsNew = false;
  statsPending = false;
  statsWait = null;
  systemCalls = 0;
  helperRequests = [];
  saved = [];
  whatsNewCalls = [];
  localStorage.clear();
  setLocale("en");
  system = {
    version: "0.2.1",
    current: null,
    latest: null,
    updateAvailable: false,
    installed: false,
    service: false,
    notice: null,
  };
  settings = { userName: "Sam", whatsNewSeen: "0.2.0" };
  whatsNew = { current: "0.2.1", versions: [entry("0.2.1")], more: false };
  globalThis.fetch = answer;
  useWhatsNew.setState({ status: "idle", answer: null, since: null });
  useSystemInfo.setState({ info: null, asked: true });
  useUpdateRun.setState({ version: null, error: "" });
  useHelperRequests.setState({ requests: [], loaded: true });
  useOnboardingStore.setState({ loaded: true, state: null });
  useApp.setState({
    threads: {},
    threadData: {},
    shellPending: false,
    selected: null,
    selectedThreadId: null,
    bots: {
      atlas: { slug: "atlas", name: "Atlas", color: "green", shape: "ball", hidden: false },
      dev: { slug: "dev", name: "Dev", color: "pink", shape: "ball", hidden: false },
    },
    settings,
    dialog: { kind: "whats-new" },
    page: "home",
    toast: null,
    toastLink: null,
  });
  host = document.createElement("main");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

const flush = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));
const render = (component = WhatsNew, props = {}) =>
  act(async () => {
    root.render(h(component, props));
    await flush();
  });
const dialog = () => document.querySelector<HTMLElement>("[data-bot-modal]");
const text = () => dialog()?.textContent ?? "";
const click = async (el: Element | null | undefined) => {
  assert.ok(el, "the control exists");
  await act(async () => {
    (el as HTMLElement).click();
    await flush();
  });
};
const button = (label: string) =>
  [...document.querySelectorAll("button")].find((el) => el.textContent?.trim() === label) ?? null;
const rows = () => [...document.querySelectorAll(".wn-row-title")].map((el) => el.textContent);
const escape = () =>
  act(async () => {
    window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await flush();
  });

test("one version: the date, the rows from its file with their text, the changelog link and Got it", async () => {
  await render();
  assert.match(text(), /Version 0\.2\.1 · /);
  assert.match(text(), /What's new/);
  assert.deepEqual(rows(), ["Kinbot in Portuguese", "New bots with your OK"]);
  assert.match(text(), /Pick the language in Settings\./);
  const link = [...dialog()!.querySelectorAll("a")].find((a) => /Full changelog on GitHub/.test(a.textContent!));
  assert.equal(link?.getAttribute("href"), "https://github.com/nitoba/kinbot/releases/tag/v0.2.1");
  assert.equal(link?.getAttribute("rel"), "noopener noreferrer");
  assert.equal(link?.getAttribute("target"), "_blank");
  assert.ok(button("Got it"));
  assert.equal(dialog()?.getAttribute("aria-label"), "What's new");
  assert.equal(document.querySelectorAll("img").length, 0, "no picture, no img");
});

test("in Portuguese the dialog speaks Portuguese and the date is words", async () => {
  setLocale("pt-BR");
  whatsNew.versions[0].date = null;
  await render();
  assert.match(text(), /Versão 0\.2\.1/);
  assert.match(text(), /Novidades no Kinbot/);
  assert.deepEqual(rows(), ["Kinbot em português", "Novos bots com o seu OK"]);
  assert.ok(button("Entendi"));
  assert.ok(button("Experimentar"));
  assert.equal(lib.dateWords("2026-12-10", new Date(2026, 11, 10), "pt-BR"), "hoje");
  assert.equal(lib.dateWords("2026-12-05", new Date(2026, 11, 10), "pt-BR"), "5 de dezembro");
  assert.equal(lib.dateWords("2026-12-05", new Date(2026, 11, 10), "en"), "December 5");
  assert.match(lib.dateWords("2025-12-05", new Date(2026, 11, 10), "pt-BR") ?? "", /2025/);
  assert.equal(lib.dateWords("nonsense", new Date(), "en"), null);
});

test("a row with Try it goes there and leaves the dialog; the label is the file's own or the default", async () => {
  await render();
  assert.ok(button("Try it"));
  await click(button("Try it"));
  const state = useApp.getState();
  assert.equal(state.page, "settings");
  assert.equal(state.settingsSection, "general");
  assert.equal(state.dialog, null);
});

test("with no account made yet, a row about people's pages keeps its words and has no button; the others keep theirs", async (t) => {
  t.after(() => useAccount.setState({ state: null }));
  const rolesRow = {
    icon: "key-round",
    title: { en: "Make your own roles" },
    text: { en: "Choose what each role may do." },
    try: { go: "settings/roles", label: { en: "See roles" } },
  };
  const logRow = { ...rolesRow, title: { en: "A log" }, try: { go: "settings/log", label: { en: "Open the log" } } };
  whatsNew.versions[0].file = { ...file(), items: [...file().items, rolesRow, logRow] };
  useAccount.setState({ state: { status: "none" } });
  await render();
  assert.ok(rows().includes("Make your own roles"));
  assert.deepEqual([!!button("See roles"), !!button("Open the log"), !!button("Try it")], [false, false, true]);
  await act(async () => useAccount.setState({ state: { status: "ready" } }));
  assert.deepEqual([!!button("See roles"), !!button("Open the log")], [true, true]);
});

test("several versions: the newest is open, the others one line, each opens and closes; the list ends at GitHub", async () => {
  whatsNew = {
    current: "0.2.1",
    more: true,
    versions: [
      entry("0.2.1"),
      entry("0.2.0", { important: false, date: "2026-12-02", file: file({ important: false }) }),
      entry("0.1.30", { important: false, file: { ...file(), important: false, items: [], fixes: [{ en: "A fix" }] } }),
    ],
  };
  await render();
  assert.match(text(), /You were on 0\.2\.0 · 3 new versions/);
  const heads = [...dialog()!.querySelectorAll(".wn-version-head")];
  assert.deepEqual(
    heads.map((el) => el.getAttribute("aria-expanded")),
    ["true", "false", "false"],
  );
  assert.match(heads[1].textContent!, /2 new things · Kinbot in Portuguese, New bots with your OK/);
  assert.match(heads[2].textContent!, /Fixes and improvements/);
  const folds = [...dialog()!.querySelectorAll(".wn-fold")];
  assert.deepEqual(
    folds.map((el) => el.hasAttribute("inert")),
    [false, true, true],
    "closed notes are inert, so Tab skips them",
  );
  await click(heads[1]);
  assert.equal(heads[1].getAttribute("aria-expanded"), "true");
  assert.equal(dialog()!.querySelectorAll(".wn-fold")[1].hasAttribute("inert"), false);
  await click(heads[0]);
  assert.equal(heads[0].getAttribute("aria-expanded"), "false");
  const earlier = [...dialog()!.querySelectorAll("a")].find((a) => /Earlier versions on GitHub/.test(a.textContent!));
  assert.equal(earlier?.getAttribute("href"), "https://github.com/nitoba/kinbot/releases");
});

test("a version of only fixes is a short list titled Fixes and improvements; 'And N more' and English-only say so", async () => {
  whatsNew.versions[0] = entry("0.2.1", {
    important: false,
    file: file({ important: false, items: [], fixes: [{ en: "One" }, { en: "Two" }], moreFixes: 12 }),
  });
  await render();
  assert.match(text(), /Fixes and improvements/);
  assert.deepEqual(
    [...dialog()!.querySelectorAll(".wn-fixes li")].map((li) => li.textContent),
    ["One", "Two"],
  );
  assert.match(text(), /And 12 more fixes and improvements\./);
  await act(async () => root.unmount());
  root = createRoot(host);
  setLocale("pt-BR");
  whatsNew.versions[0] = entry("0.2.1", {
    file: file({ items: [{ icon: "bot", title: { en: "Only English" }, text: { en: "Words." } }] }),
  });
  await render();
  assert.match(text(), /Disponível só em inglês/);
  assert.deepEqual(rows(), ["Only English"]);
});

test("no file: the GitHub release body is read as plain text, and the dialog says it is English", async () => {
  setLocale("pt-BR");
  whatsNew.versions[0] = entry("0.2.0", { file: null, notes: BODY, important: false });
  await render();
  assert.equal(document.querySelectorAll("img").length, 0, "markup in a body is never rendered");
  assert.equal(document.querySelectorAll("script").length, 0);
  assert.deepEqual(rows(), ["A body highlight."]);
  assert.match(text(), /Safe words/);
  assert.match(text(), /Disponível só em inglês/);
});

test("no file and no body: 'This version has no notes' with a way to GitHub, and the dialog still closes", async () => {
  whatsNew.versions[0] = entry("0.2.1", { file: null, notes: null, important: false });
  await render();
  assert.match(text(), /This version has no notes\./);
  const link = [...dialog()!.querySelectorAll("a")].find((a) => /View the version on GitHub/.test(a.textContent!));
  assert.equal(link?.getAttribute("href"), "https://github.com/nitoba/kinbot/releases/tag/v0.2.1");
  assert.ok(button("Got it"));
});

test("a picture is 16:9 in its box; one that fails keeps the box and says so quietly", async () => {
  whatsNew.versions[0] = entry("0.2.1", {
    file: file({
      items: [
        {
          icon: "audio-lines",
          title: { en: "Hear it" },
          text: { en: "Tap Listen." },
          image: { url: "https://github.com/nitoba/kinbot/releases/download/v0.2.1/a.png", alt: { en: "The button" } },
        },
      ],
    }),
  });
  await render();
  const img = dialog()!.querySelector<HTMLImageElement>(".wn-image img")!;
  assert.equal(img.getAttribute("alt"), "The button");
  assert.equal(img.getAttribute("referrerpolicy"), "no-referrer");
  assert.equal(img.getAttribute("loading"), "lazy");
  assert.equal(dialog()!.querySelector(".wn-image")!.getAttribute("data-state"), "loading");
  await act(async () => {
    img.dispatchEvent(new window.Event("load"));
    await flush();
  });
  assert.equal(dialog()!.querySelector(".wn-image")!.getAttribute("data-state"), "ready");
  await act(async () => root.unmount());
  root = createRoot(host);
  await render();
  await act(async () => {
    dialog()!.querySelector(".wn-image img")!.dispatchEvent(new window.Event("error"));
    await flush();
  });
  assert.equal(dialog()!.querySelector(".wn-image")!.getAttribute("data-state"), "failed");
  assert.equal(dialog()!.querySelectorAll(".wn-image img").length, 0);
  assert.equal(
    dialog()!.querySelector('.wn-image [role="img"]')!.getAttribute("aria-label"),
    "The picture couldn't load",
  );
});

test("loading shows the skeleton; failing says what failed, offers Try again and keeps GitHub as the way out", async () => {
  failWhatsNew = true;
  await render();
  await act(async () => void (await flush(20)));
  assert.equal(
    dialog()!.querySelector('[role="alert"]')!.textContent!.includes("Couldn't load what's new right now."),
    true,
  );
  assert.ok(button("Try again"));
  assert.ok([...dialog()!.querySelectorAll("a")].some((a) => a.textContent === "View on GitHub"));
  assert.ok(button("Got it"), "still closable");
  const before = whatsNewCalls.length;
  failWhatsNew = false;
  await click(button("Try again"));
  await act(async () => void (await flush(20)));
  assert.ok(whatsNewCalls.length > before);
  assert.deepEqual(rows(), ["Kinbot in Portuguese", "New bots with your OK"]);
});

test("Got it saves the version read once, the same on every device; Esc and the backdrop don't, and don't bring it back", async () => {
  await render();
  await act(async () => void (await flush(20)));
  await escape();
  assert.equal(useApp.getState().dialog, null);
  assert.equal(saved.length, 0, "Esc doesn't mark it read");
  assert.equal(openedFor(), "0.2.1", "but it won't open by itself again");
  useApp.setState({ dialog: { kind: "whats-new" } });
  await render();
  await act(async () => void (await flush(20)));
  await act(async () => {
    dialog()!.parentElement!.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true }));
    await flush();
  });
  assert.equal(saved.length, 0);
  useApp.setState({ dialog: { kind: "whats-new" } });
  await render();
  await act(async () => void (await flush(20)));
  await click(button("Got it"));
  assert.equal(useApp.getState().dialog, null);
  assert.deepEqual(saved, [{ whatsNewSeen: "0.2.1" }]);
});

test("when it couldn't load, Got it closes without saying the notes were read", async () => {
  failWhatsNew = true;
  await render();
  await act(async () => void (await flush(20)));
  await click(button("Got it"));
  assert.equal(saved.length, 0);
  assert.equal(useApp.getState().dialog, null);
});

test("a dialog that opened by itself drops a click in its first moment, and Enter or Space, then answers normally", async () => {
  await render(WhatsNew, { auto: true });
  await act(async () => void (await flush(20)));
  await click(button("Try it"));
  assert.equal(useApp.getState().page, "home", "the click was meant for what was under it");
  assert.notEqual(useApp.getState().dialog, null);
  const keys = [];
  window.addEventListener("keydown", (event) => keys.push(event.key));
  await act(async () => {
    window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await flush();
  });
  assert.deepEqual(keys, ["Enter"].slice(0, 0), "swallowed before anything else sees it");
  const press = () =>
    act(async () => {
      dialog()!.parentElement!.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, cancelable: true }));
      await flush();
    });
  await press();
  assert.notEqual(useApp.getState().dialog, null, "a press on the backdrop was meant for the page too");
  passTime(800);
  await click(button("Try it"));
  assert.equal(useApp.getState().settingsSection, "general");
});

test("a dialog that opened by itself still closes at once with Esc", async () => {
  useApp.setState({ dialog: { kind: "whats-new", auto: true } });
  await render(WhatsNew, { auto: true });
  await escape();
  assert.equal(useApp.getState().dialog, null);
});

test("a dialog the person opened has no wait: the first click counts", async () => {
  await render(WhatsNew, { auto: false });
  await act(async () => void (await flush(20)));
  await click(button("Try it"));
  assert.equal(useApp.getState().settingsSection, "general");
});

// ---------- the corner ----------
const UPDATE = () => ({
  ...system,
  updateAvailable: true,
  installed: true,
  service: true,
  latest: { version: "0.2.3", url: "", notes: "", publishedAt: null },
});
const mountCorner = () => render(() => h("div", null, h(WhatsNewBadge), h(WhatsNewIconButton, { onlySeen: true })));
const corner = () => ({
  badge: document.querySelector<HTMLElement>(".wn-badge"),
  icon: document.querySelector<HTMLElement>(".wn-icon-button"),
});

test("unread notes: the badge says What's new and the version, with a dot; read: only the icon", async () => {
  useWhatsNew.setState({ status: "ready", answer: whatsNew });
  useApp.setState({ dialog: null, settings: { ...settings, whatsNewSeen: "0.2.0" } });
  await mountCorner();
  assert.match(corner().badge!.textContent!, /What's new\s*v0\.2\.1/);
  assert.equal(corner().badge!.querySelectorAll(".wn-dot").length, 1);
  assert.equal(corner().badge!.getAttribute("aria-label"), "What's new in v0.2.1, not read yet");
  assert.equal(corner().icon, null, "the row has the unread notes");
  await click(corner().badge);
  assert.deepEqual(useApp.getState().dialog, { kind: "whats-new" });
  useApp.setState({ dialog: null, settings: { ...settings, whatsNewSeen: "0.2.1" } });
  await act(async () => void (await flush()));
  assert.ok(corner().badge!.querySelector(".wn-dot")!.hasAttribute("data-leaving"), "the dot shrinks first");
  assert.ok(corner().badge!.hasAttribute("inert"), "and what is leaving takes no click");
  await act(async () => void (await flush(160)));
  assert.equal(corner().badge, null);
  assert.equal(corner().icon?.getAttribute("aria-label"), "Open what's new");
  assert.equal(corner().icon?.querySelectorAll(".wn-dot").length, 0);
});

test("while an update waits for its restart the corner has neither the badge nor the icon", async () => {
  useWhatsNew.setState({ status: "ready", answer: whatsNew });
  system = UPDATE();
  useApp.setState({ dialog: null, settings: { ...settings, whatsNewSeen: "0.2.0" } });
  await mountCorner();
  assert.equal(corner().badge, null);
  assert.equal(corner().icon, null);
  assert.equal(document.querySelectorAll(".wn-dot").length, 0);
});

// ---------- opening by itself ----------
const calm = (extra = {}) => ({
  wants: true,
  dialogOpen: false,
  guideBusy: false,
  statsPending: false,
  awaitsOwner: false,
  draftInProgress: false,
  hidden: false,
  idleFor: lib.IDLE_MS,
  ...extra,
});

test("the calm moment: it needs everything quiet and the person's hands off", () => {
  assert.equal(lib.whatsNewMayOpen(calm()), true);
  for (const key of ["wants", "dialogOpen", "guideBusy", "statsPending", "awaitsOwner", "draftInProgress", "hidden"])
    assert.equal(lib.whatsNewMayOpen(calm({ [key]: key !== "wants" })), false, key);
  assert.equal(lib.whatsNewMayOpen(calm({ idleFor: lib.IDLE_MS - 1 })), false);
});

test("what wants to open: an important unseen version, not again for one that opened, never for only fixes", () => {
  const important = whatsNew.versions[0];
  const fixes = { ...important, important: false };
  assert.equal(lib.wantsToOpen([important], null), true);
  assert.equal(lib.wantsToOpen([important], "0.2.1"), false);
  assert.equal(lib.wantsToOpen([fixes], null), false);
  assert.equal(
    lib.wantsToOpen([fixes, { ...important, version: "0.2.0" }], null),
    true,
    "an older important one counts",
  );
  assert.equal(lib.wantsToOpen([], null), false);
  assert.equal(lib.isUnseen("0.2.0", "0.2.1"), true);
  assert.equal(lib.isUnseen("0.2.1", "0.2.1"), false);
  assert.equal(lib.isUnseen(null, "0.2.1"), false);
});

test("a field with text in it is typing; an empty composer with the focus is the normal state", () => {
  const field = document.createElement("textarea");
  document.body.append(field);
  field.focus();
  assert.equal(lib.typingNow(document), false);
  field.value = "half a thought";
  assert.equal(lib.typingNow(document), true);
});

const mountHost = async () => {
  useApp.setState({ dialog: null, settings: { ...settings, whatsNewSeen: "0.2.0" } });
  await render(WhatsNewHost);
  await act(async () => void (await flush(30)));
};
const wait = async (ms: number) => {
  passTime(ms);
  await act(async () => void (await flush(ms > 100 ? 650 : ms)));
};

test("the host opens the dialog once by itself, after the hands are off, and not again", async () => {
  await mountHost();
  assert.equal(useApp.getState().dialog, null, "not at once: someone may be about to click");
  await wait(3000);
  assert.deepEqual(useApp.getState().dialog, { kind: "whats-new", auto: true });
  assert.equal(openedFor(), "0.2.1");
  useApp.setState({ dialog: null });
  await wait(3000);
  assert.equal(useApp.getState().dialog, null, "closed, it stays closed");
});

test("a draft in the open conversation holds it back; one forgotten in another conversation does not", async () => {
  useApp.setState({
    page: null,
    selected: "atlas",
    bots: {
      atlas: { slug: "atlas", name: "Atlas", color: "green", shape: "ball", hidden: false, mainThreadId: "t-atlas" },
      dev: { slug: "dev", name: "Dev", color: "pink", shape: "ball", hidden: false, mainThreadId: "t-dev" },
    },
  });
  const here = chatDraft(useApp.getState().bots.atlas, "t-atlas");
  chatDraft(useApp.getState().bots.dev, "t-dev").setText("an old idea");
  here.setText("my half-written question");
  await mountHost();
  await wait(3000);
  assert.equal(useApp.getState().dialog, null, "the open conversation's draft");
  here.setText("");
  await wait(3000);
  assert.notEqual(useApp.getState().dialog, null, "the other one can wait");
});

test("the host waits while an update waits for its restart, and comes when it is in", async () => {
  system = UPDATE();
  await mountHost();
  await wait(3000);
  assert.equal(useApp.getState().dialog, null);
  await act(async () => useSystemInfo.setState({ info: { ...system, updateAvailable: false } }));
  await wait(3000);
  assert.notEqual(useApp.getState().dialog, null);
});

// ---------- never over what waits on the person ----------
const question = {
  id: "i-question",
  type: "user_input_request",
  status: "waiting",
  requestId: "r-question",
  questions: [{ id: "q", question: "Which server?", options: [{ label: "One" }, { label: "Two" }] }],
  createdAt: "2026-12-10T10:00:00Z",
};
const approval = {
  ...question,
  id: "i-approval",
  type: "approval_request",
  requestId: "r-approval",
  requestKind: "command",
  prompt: "rm -rf build",
};
const secret = {
  id: "i-secret",
  type: "dynamic_tool",
  status: "waiting",
  secretStatus: "pending",
  label: "OpenAI key",
  createdAt: "2026-12-10T10:00:00Z",
};
const loaded = (item: any) => ({
  t: { items: { [item.id]: item }, runs: {}, requests: {}, subagents: {}, loaded: true },
});
const needsRow = (kind: "approval" | "question", extra = {}) => ({
  id: "t-dev",
  bot: useApp.getState().bots.dev,
  group: "needs",
  status: "Needs you",
  title: "Deploy",
  at: "2026-12-10T10:00:00Z",
  requestKind: kind,
  request: { kind: "inline", id: "r" },
  inApp: true,
  ...extra,
});

/** Each way something waits on the person: how it arrives, and how it goes. */
const WAITS: [string, () => void | Promise<void>, () => void | Promise<void>, any[]?][] = [
  ...([question, approval, secret] as any[]).map((item): (typeof WAITS)[number] => [
    `${item.id} in a loaded conversation`,
    () => useApp.setState({ threadData: loaded(item) }),
    () =>
      useApp.setState({
        threadData: loaded({ ...item, status: "completed", ...(item.secretStatus ? { secretStatus: "saved" } : {}) }),
      }),
  ]),
  [
    "a request of the open conversation, before its details load",
    () =>
      useApp.setState({
        page: null,
        selected: "atlas",
        selectedThreadId: "t-open",
        threads: { "t-open": { id: "t-open", pendingRuntimeRequest: { id: "r", kind: "command", blocking: true } } },
      }),
    () => useApp.setState({ threads: {}, selectedThreadId: null, selected: null, page: "home" }),
  ],
  [
    "a bot asking for a helper",
    () => useHelperRequests.setState({ requests: [{ id: "h1" }] }),
    () => useHelperRequests.setState({ requests: [] }),
  ],
  [
    "a connect card on screen",
    () => useWaitingCards.setState({ count: 1 }),
    () => useWaitingCards.setState({ count: 0 }),
  ],
  [
    "T3's first snapshot, still on its way: nobody knows what waits",
    () => useApp.setState({ shellPending: true }),
    () => useApp.setState({ shellPending: false }),
  ],
];
for (const [name, arrive, leave] of WAITS)
  test(`the host never opens over what waits on the person: ${name}`, async () => {
    helperRequests = name.includes("helper") ? [{ id: "h1" }] : [];
    await act(async () => void (await arrive()));
    await mountHost();
    await wait(3000);
    assert.equal(useApp.getState().dialog, null, "it waits");
    await act(async () => void (await leave()));
    await wait(3000);
    assert.notEqual(useApp.getState().dialog, null, "answered: it comes");
  });

test("the host never opens over a chat, room or helper that waits in Needs you, wherever the person is", async () => {
  for (const kind of ["approval", "question"] as const) {
    localStorage.clear();
    useApp.setState({ dialog: null, settings: { ...settings, whatsNewSeen: "0.2.0" } });
    const at = (list: any[]) =>
      act(async () => {
        root.render(h(WorkRows.Provider, { value: list }, h(WhatsNewHost)));
        await flush(30);
      });
    await at([needsRow(kind, { at: new Date().toISOString() })]);
    await wait(3000);
    assert.equal(useApp.getState().dialog, null, kind);
    // A question the helper's own bot answers isn't the person's, and a failure can wait behind a dialog.
    await at([
      needsRow("question", { at: new Date().toISOString(), waitsOnBot: true }),
      needsRow("question", { id: "x", group: "done", status: "Failed", at: new Date().toISOString() }),
    ]);
    await wait(3000);
    assert.notEqual(useApp.getState().dialog, null, `${kind}: answered`);
  }
});

test("the real cards of a question, a secret and a sign-in are covered by that state", async () => {
  useApp.setState({ dialog: null });
  // The store that draws the card is the store that holds the dialog back: a card can't be on screen with the state saying no.
  for (const [Card, kind, item] of [
    [QuestionCard, "question", question],
    [SecretCard, "secret", secret],
  ] as const) {
    const threadData = loaded(item);
    useApp.setState({ threadData });
    await act(async () => {
      root.render(h(Card, { entry: { kind, id: item.id, item, at: item.createdAt }, threadId: "t" }));
      await flush();
    });
    assert.ok(document.querySelector('[data-state="pending"], [data-kin-trusted]'), `${kind} is drawn as waiting`);
    assert.equal(threadAwaits(threadData.t), true, kind);
  }
  const original = globalThis.fetch;
  globalThis.fetch = (async (path: string, init?: RequestInit) =>
    String(path).includes("/api/executor")
      ? Response.json({
          kind: "app",
          app: { id: "gmail", slug: "gmail", name: "Gmail", status: "needs-connection", requirements: [] },
        })
      : original(path, init)) as typeof fetch;
  await act(async () => {
    root.render(h(ExecutorConnectCard, { url: "http://whats-new.test/connect/gmail" }));
    await flush(30);
  });
  assert.equal(document.querySelector("[data-phase]")!.getAttribute("data-phase"), "ready");
  assert.equal(useWaitingCards.getState().count, 1);
  await act(async () => root.render(null));
  assert.equal(useWaitingCards.getState().count, 0, "gone with the card");
});

test("a request that arrives while it is open: one that opened by itself makes way and comes back; the person's says so", async () => {
  await mountHost();
  await wait(3000);
  assert.deepEqual(useApp.getState().dialog, { kind: "whats-new", auto: true });
  await act(async () => {
    root.render(h("div", null, h(WhatsNewHost), h(WhatsNew, { auto: true })));
    await flush(30);
  });
  let clicked = 0;
  const below = document.createElement("button");
  below.addEventListener("click", () => clicked++);
  document.body.append(below);
  await act(async () => {
    useApp.setState({ threadData: loaded(approval) });
    await flush();
  });
  assert.equal(useApp.getState().dialog, null, "it made way");
  assert.equal(saved.length, 0, "unread");
  below.click();
  assert.equal(clicked, 0, "a click on its way to the dialog doesn't land on the request");
  await act(async () => {
    root.render(h(WhatsNewHost));
    await flush();
  });
  await wait(3000);
  assert.equal(useApp.getState().dialog, null, "still waiting");
  await act(async () => useApp.setState({ threadData: {} }));
  await wait(3000);
  assert.notEqual(useApp.getState().dialog, null, "answered: it comes back");
  // Opened by the person: it stays, and says it.
  await act(async () => {
    root.unmount();
    root = createRoot(host);
    useApp.setState({ dialog: { kind: "whats-new" }, threadData: loaded(approval) });
    root.render(h(WhatsNew, { auto: false }));
    await flush(30);
  });
  assert.match(dialog()!.querySelector('[role="status"].wn-waiting')!.textContent!, /Something is waiting for you\./);
  await click(button("See"));
  assert.equal(useApp.getState().page, "needs");
  assert.equal(useApp.getState().dialog, null);
});

// ---------- the moment, looked at again ----------
test("the moment is looked at again after the gateway's slow answer", async () => {
  let release: (() => void) | undefined;
  statsWait = new Promise((resolve) => (release = resolve));
  await mountHost();
  await wait(3000);
  const field = document.createElement("textarea");
  document.body.append(field);
  field.focus();
  field.value = "I went back to typing";
  release?.();
  await act(async () => void (await flush(50)));
  assert.equal(useApp.getState().dialog, null);
  field.remove();
  await wait(3000);
  assert.notEqual(useApp.getState().dialog, null);
});

test("another tab or device that already showed it: it doesn't open again", async () => {
  await mountHost();
  localStorage.setItem("kinbot.whatsNew.opened", "0.2.1"); // another tab, after this one was drawn
  await wait(3000);
  assert.equal(useApp.getState().dialog, null, "another tab");
  localStorage.clear();
  settings = { ...settings, whatsNewSeen: "0.2.1" }; // another device said Got it
  await wait(3000);
  assert.equal(useApp.getState().dialog, null, "another device");
  assert.equal(useApp.getState().settings.whatsNewSeen, "0.2.1", "and this page knows now");
});

const move = (x: number) =>
  window.dispatchEvent(Object.assign(new window.Event("pointermove"), { screenX: x, screenY: 1 }));
test("a pointer on the move and the return to the tab count as hands on", async () => {
  await mountHost();
  for (const touch of [() => move(10), () => document.dispatchEvent(new window.Event("visibilitychange"))]) {
    passTime(3000);
    touch();
    await act(async () => void (await flush(650)));
    assert.equal(useApp.getState().dialog, null);
  }
  passTime(3000);
  move(10); // the layout moved under a still mouse
  await act(async () => void (await flush(650)));
  assert.notEqual(useApp.getState().dialog, null);
});

test("a first load that failed is tried again when the network comes back", async () => {
  failWhatsNew = true;
  await mountHost();
  assert.equal(useWhatsNew.getState().status, "error");
  failWhatsNew = false;
  await act(async () => {
    window.dispatchEvent(new window.Event("online"));
    await flush(30);
  });
  assert.equal(useWhatsNew.getState().status, "ready");
});

// ---------- the corner's one source ----------
const updateIcon = () => document.querySelector(".update-button")!;
const restart = () => document.querySelector<HTMLElement>(".wn-restart");
test("the corner is Restart for X or What's new, from one answer: never both, never a request each", async () => {
  useWhatsNew.setState({ status: "ready", answer: whatsNew });
  useSystemInfo.setState({ info: null, asked: false });
  useApp.setState({ dialog: null });
  let release: (() => void) | undefined;
  const waiting = new Promise<void>((resolve) => (release = resolve));
  const original = globalThis.fetch;
  globalThis.fetch = (async (path: string, init?: RequestInit) => {
    if (String(path) === "/api/system") await waiting;
    return original(path, init);
  }) as typeof fetch;
  await render(() =>
    h(
      "div",
      null,
      h(UpdateButton, { pill: true }),
      h(UpdateButton, {}),
      h(WhatsNewBadge),
      h(WhatsNewIconButton),
      h(Harness),
    ),
  );
  assert.ok(restart() === null && corner().badge === null && corner().icon === null, "nobody knows yet: neither shows");
  release?.();
  await act(async () => void (await flush(20)));
  assert.equal(systemCalls, 1, "one request for all five");
  assert.ok(restart() === null && corner().badge !== null);
  const info = UPDATE();
  await act(async () => useSystemInfo.setState({ info }));
  assert.ok(restart() !== null && corner().badge === null && corner().icon === null, "at once, in the same answer");
});

test("the one reading stops in a hidden tab and is taken again on the way back", async () => {
  let hidden = true;
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  try {
    const stop = watchSystem();
    assert.equal(systemCalls, 0);
    hidden = false;
    document.dispatchEvent(new window.Event("visibilitychange"));
    await flush();
    assert.equal(systemCalls, 1);
    stop();
    document.dispatchEvent(new window.Event("visibilitychange"));
    await flush();
    assert.equal(systemCalls, 1, "nothing shows it any more");
  } finally {
    Reflect.deleteProperty(document, "hidden");
  }
});

test("Restart for X says the update is running and that it failed, with its popover closed and in Portuguese", async () => {
  setLocale("pt-BR");
  system = UPDATE();
  await render(() => h("div", null, h(UpdateButton, { pill: true }), h(UpdateButton, {})));
  assert.equal(restart()!.textContent, "Reiniciar para 0.2.3");
  assert.equal(restart()!.hasAttribute("aria-label"), false, "its name is what it shows");
  assert.equal(updateIcon().getAttribute("aria-label"), "Reiniciar para 0.2.3");
  await act(async () => useUpdateRun.setState({ version: "0.2.3" }));
  assert.equal(restart()!.textContent, "Atualizando para 0.2.3…");
  assert.equal(updateIcon().getAttribute("aria-label"), "Atualizando para 0.2.3…");
  await act(async () => useUpdateRun.setState({ version: null, error: "x" }));
  assert.equal(restart()!.textContent, "A atualização não terminou");
  await click(restart());
  const popover = document.querySelector(".update-popover")!.textContent!;
  assert.match(popover, /Atualização disponível/);
  assert.match(popover, /Tentar de novo/);
});

// ---------- reading ----------
test("notes on screen count as read by Got it while they are asked for again, or when that fails", async () => {
  useWhatsNew.setState({ status: "ready", answer: whatsNew });
  failWhatsNew = true;
  await render();
  await act(async () => void (await flush(20)));
  assert.equal(useWhatsNew.getState().status, "error");
  assert.equal(rows().length, 2, "the notes are still there");
  await click(button("Got it"));
  assert.deepEqual(saved, [{ whatsNewSeen: "0.2.1" }]);
});

test("GitHub didn't answer: it says the notes didn't load, not that there are none, and Try again asks GitHub", async () => {
  whatsNew.versions[0] = entry("0.2.1", { file: null, notes: null, important: false, unreached: true });
  await render();
  await act(async () => void (await flush(20)));
  assert.match(text(), /Couldn't load what's new right now\./);
  assert.doesNotMatch(text(), /has no notes/);
  const calls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (path: string, init?: RequestInit) => {
    calls.push(String(path));
    return original(path, init);
  }) as typeof fetch;
  await click(button("Try again"));
  await act(async () => void (await flush(20)));
  assert.deepEqual(calls, ["/api/system?check=1", "/api/whats-new?since=0.2.0"]);
  await click(button("Got it"));
  assert.equal(saved.length, 0, "unread: it asks again later");
});

test("while it loads, the hero already has the version", async () => {
  useSystemInfo.setState({ info: { version: "0.2.1" }, asked: true });
  failWhatsNew = true;
  await render();
  assert.match(text(), /Version 0\.2\.1/);
});

test("screen readers: rows are headings, a version's button says what it shows, the dialog has its title's name", async () => {
  whatsNew.versions = [entry("0.2.1"), entry("0.2.0", { important: false })];
  await render();
  assert.equal(dialog()!.querySelectorAll("h3 > .wn-version-head").length, 2);
  assert.equal(dialog()!.querySelectorAll("h4.wn-row-title").length, 4);
  const closed = dialog()!.querySelectorAll(".wn-version-head")[1];
  assert.equal(closed.hasAttribute("aria-label"), false);
  assert.match(closed.textContent!, /0\.2\.0.*2 new things/);
  await act(async () => root.unmount());
  root = createRoot(host);
  whatsNew.versions = [entry("0.2.1", { file: file({ important: false, items: [], fixes: [{ en: "One" }] }) })];
  await render();
  assert.equal(dialog()!.getAttribute("aria-label"), "Fixes and improvements");
});

test("the hero's faces are alive and the middle one smiles", async () => {
  await render();
  const states = [...dialog()!.querySelectorAll(".wn-crew [data-avatar-state]")].map((el) =>
    el.getAttribute("data-avatar-state"),
  );
  assert.deepEqual(states, ["idle", "happy"]);
});

test("more below the edge fades out, and no longer at the end", async () => {
  await render();
  const body = dialog()!.querySelector<HTMLElement>(".wn-body")!;
  const size = { clientHeight: 100, scrollHeight: 300, scrollTop: 0 };
  for (const key of ["clientHeight", "scrollHeight", "scrollTop"] as const)
    Object.defineProperty(body, key, { configurable: true, get: () => size[key] });
  const scroll = () =>
    act(async () => {
      body.dispatchEvent(new window.Event("scroll", { bubbles: true }));
      await flush();
    });
  await scroll();
  assert.equal(body.hasAttribute("data-more"), true);
  size.scrollTop = 200;
  await scroll();
  assert.equal(body.hasAttribute("data-more"), false);
});

test("the host stays out of the first-run guide, and of the session that saw it", async () => {
  useOnboardingStore.setState({ loaded: true, state: { status: "active" } });
  await mountHost();
  await wait(3000);
  assert.equal(useApp.getState().dialog, null, "the guide is open");
  useOnboardingStore.setState({ loaded: true, state: { status: "completed" } });
  await wait(3000);
  assert.equal(useApp.getState().dialog, null, "the session that ended it is still its first experience");
});

test("the host waits for the usage-stats question to be asked first, and for only fixes it only lights the dot", async () => {
  statsPending = true;
  await mountHost();
  await wait(3000);
  assert.equal(useApp.getState().dialog, null, "the question is waiting to be asked");
  await act(async () => root.unmount());
  root = createRoot(host);
  statsPending = false;
  whatsNew.versions[0] = entry("0.2.1", {
    important: false,
    file: file({ important: false, items: [], fixes: [{ en: "x" }] }),
  });
  localStorage.clear();
  await mountHost();
  await wait(3000);
  assert.equal(useApp.getState().dialog, null, "fixes only");
  assert.equal(useWhatsNew.getState().status, "ready");
});

test("the host asks for the versions since the one seen, nothing before the settings are in, and nothing when read", async () => {
  useApp.setState({ dialog: null, settings: null });
  await render(WhatsNewHost);
  await act(async () => void (await flush(30)));
  assert.equal(whatsNewCalls.length, 0);
  useApp.setState({ settings: { ...settings, whatsNewSeen: "0.2.0" } });
  await act(async () => void (await flush(30)));
  assert.deepEqual(whatsNewCalls, ["/api/whats-new?since=0.2.0"]);
});

// ---------- the update toast ----------
const Harness = () => {
  useAutoUpdateNotice();
  return null;
};
test("the toast after an automatic update opens it, a held-back update still goes to Settings", async () => {
  system.notice = {
    kind: "updated",
    version: "0.2.1",
    from: "0.2.0",
    url: "https://github.com/nitoba/kinbot/releases/tag/v0.2.1",
    at: "2026-12-06T10:00:00Z",
  };
  useApp.setState({ dialog: null });
  await render(Harness);
  const link = useApp.getState().toastLink;
  assert.match(String(useApp.getState().toast), /Updated to v0\.2\.1/);
  assert.ok(link?.label === "What's new" && typeof link.open === "function");
  link.open();
  assert.deepEqual(useApp.getState().dialog, { kind: "whats-new" });
  system.notice = {
    kind: "waited",
    version: "0.3.0",
    from: "0.2.1",
    url: "https://github.com/nitoba/kinbot/releases/tag/v0.3.0",
    at: "2026-12-07T10:00:00Z",
  };
  useApp.setState({ dialog: null, toast: null, toastLink: null });
  await act(async () => root.unmount());
  root = createRoot(host);
  await render(Harness);
  useApp.getState().toastLink!.open!();
  assert.ok(useApp.getState().page === "settings" && useApp.getState().settingsSection === "updates");
});
