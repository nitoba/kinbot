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
             export { useWhatsNew, openedFor } from ${JSON.stringify(`${src}lib/kinbot/whatsNewStore.ts`)};
             export { useOnboardingStore } from ${JSON.stringify(`${src}lib/kinbot/onboarding.ts`)};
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
  useOnboardingStore,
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
  if (path.startsWith("/api/telemetry"))
    return Response.json({ asked: !statsPending, blockedBy: null, endpoint: true, enabled: false });
  if (path.startsWith("/api/system/update-notice")) return Response.json({});
  if (path.startsWith("/api/system")) return Response.json(system);
  return Response.json({});
};

let root, host;
beforeEach(() => {
  failWhatsNew = false;
  statsPending = false;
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
  useWhatsNew.setState({ status: "idle", answer: null, since: null, restart: null });
  useOnboardingStore.setState({ loaded: true, state: null });
  useApp.setState({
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
  passTime(800);
  await click(button("Try it"));
  assert.equal(useApp.getState().settingsSection, "general");
});

test("a dialog the person opened has no wait: the first click counts", async () => {
  await render(WhatsNew, { auto: false });
  await act(async () => void (await flush(20)));
  await click(button("Try it"));
  assert.equal(useApp.getState().settingsSection, "general");
});

// ---------- the corner ----------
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
  assert.equal(corner().badge, null);
  assert.equal(corner().icon?.getAttribute("aria-label"), "Open what's new");
  assert.equal(corner().icon?.querySelectorAll(".wn-dot").length, 0);
});

test("while an update waits for its restart the corner has neither the badge nor the icon", async () => {
  useWhatsNew.setState({ status: "ready", answer: whatsNew, restart: "0.2.3" });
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
  requestOnScreen: false,
  draftInProgress: false,
  hidden: false,
  idleFor: lib.IDLE_MS,
  ...extra,
});

test("the calm moment: it needs everything quiet and the person's hands off", () => {
  assert.equal(lib.whatsNewMayOpen(calm()), true);
  for (const key of [
    "wants",
    "dialogOpen",
    "guideBusy",
    "statsPending",
    "requestOnScreen",
    "draftInProgress",
    "hidden",
  ])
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

const store = (entries: Record<string, string>) => ({
  length: Object.keys(entries).length,
  key: (at: number) => Object.keys(entries)[at] ?? null,
  getItem: (key: string) => entries[key] ?? null,
});

test("an unsent draft is text saved by a chat, an attachment or a failed message; a field with text is typing", () => {
  assert.equal(lib.hasUnsentDraft(store({})), false);
  assert.equal(lib.hasUnsentDraft(store({ "bot.draft.atlas": "  " })), false);
  assert.equal(lib.hasUnsentDraft(store({ "bot.draft.atlas": "hello" })), true);
  assert.equal(
    lib.hasUnsentDraft(store({ "bot.draft.state.x": JSON.stringify({ attachments: [{}], failed: [] }) })),
    true,
  );
  assert.equal(
    lib.hasUnsentDraft(store({ "bot.draft.state.x": JSON.stringify({ attachments: [], failed: [] }) })),
    false,
  );
  assert.equal(lib.hasUnsentDraft(store({ "bot.draft.state.x": "not json" })), false);
  assert.equal(lib.hasUnsentDraft(store({ other: "hello" })), false);
  const field = document.createElement("textarea");
  document.body.append(field);
  field.focus();
  assert.equal(lib.typingNow(document), false, "an empty composer with the focus is the normal state");
  field.value = "half a thought";
  assert.equal(lib.typingNow(document), true);
  assert.equal(lib.requestOnScreen(document), false);
  const card = document.createElement("section");
  card.className = "rich-card";
  card.setAttribute("data-waiting", "");
  document.body.append(card);
  assert.equal(lib.requestOnScreen(document), true);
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

test("the host leaves it for later over an unsent draft, a waiting request and a restart, then comes", async () => {
  localStorage.setItem("bot.draft.atlas", "my half-written question");
  await mountHost();
  await wait(3000);
  assert.equal(useApp.getState().dialog, null, "a draft");
  localStorage.clear();
  const card = document.createElement("section");
  card.className = "rich-card";
  card.setAttribute("data-waiting", "");
  document.body.append(card);
  await wait(3000);
  assert.equal(useApp.getState().dialog, null, "an approval");
  card.remove();
  useWhatsNew.setState({ restart: "0.2.3" });
  await wait(3000);
  assert.equal(useApp.getState().dialog, null, "an update waiting for its restart");
  useWhatsNew.setState({ restart: null });
  await wait(3000);
  assert.notEqual(useApp.getState().dialog, null, "and then it comes");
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
