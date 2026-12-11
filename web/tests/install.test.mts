// "Install app" (docs/design/ROUND-APP.md, R4). The install store with a stand-in for the page (the event, the
// display mode, the browser's name), and the button mounted in happy-dom for each state: only while the browser says the
// app can be installed, never once it is, and a short note for Firefox on Linux.
import assert from "node:assert/strict";
import { after, mock, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("install", (path) =>
  [
    `export { createInstallStore, isFirefoxOnLinux, isSafariOnMac, isInstalledWindow, watchInstall, ACCEPTED_MS } from ${path("lib/kinbot/install.ts")};`,
    `export { InstallApp, InstallView, firefoxNote } from ${path("components/kinbot/InstallApp.tsx")};`,
  ].join("\n"),
);
const { h, click, mount, unmount, buttonNamed, flush, act } = env;
const {
  createInstallStore,
  isFirefoxOnLinux,
  isSafariOnMac,
  isInstalledWindow,
  watchInstall,
  ACCEPTED_MS,
  InstallApp,
  InstallView,
  firefoxNote,
} = env.mod as any;
after(() => env.close());

const CHROME = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const FIREFOX = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";

/** A page: events go to `target`, `modes` lists the display modes that match now. */
function page(userAgent = CHROME, modes: string[] = []) {
  const target = new env.window.EventTarget();
  const changes = new Set<() => void>();
  return Object.assign(target, {
    navigator: { userAgent } as { userAgent: string; standalone?: boolean },
    modes,
    matchMedia(query: string) {
      const mode = /display-mode: ([\w-]+)/.exec(query)![1];
      return {
        get matches() {
          return modes.includes(mode);
        },
        addEventListener: (_: string, listener: () => void) => void changes.add(listener),
        removeEventListener: (_: string, listener: () => void) => void changes.delete(listener),
      };
    },
    changeMode(next: string[]) {
      modes = next;
      for (const listener of changes) listener();
    },
  });
}
/** What Chromium fires: a cancelable event with `prompt()` and `userChoice`. */
function installEvent(outcome: "accepted" | "dismissed" = "accepted") {
  const event = new env.window.Event("beforeinstallprompt", { cancelable: true }) as Event & Record<string, any>;
  event.prompts = 0;
  event.prompt = async () => void event.prompts++;
  event.userChoice = Promise.resolve({ outcome });
  return event;
}

test("nothing to show until the browser offers the install; the event is held, not shown by the browser", () => {
  const p = page();
  const store = createInstallStore(p);
  assert.ok(store.get().kind === "none", "no event yet: no button");
  const event = installEvent();
  p.dispatchEvent(event);
  assert.ok(store.get().kind === "ready");
  assert.ok(event.defaultPrevented, "Chromium's own mini bar is held back");
  store.stop();
});

test("an app window and an installed app never show the button", () => {
  for (const mode of ["standalone", "minimal-ui", "window-controls-overlay"]) {
    const p = page(CHROME, [mode]);
    const store = createInstallStore(p);
    p.dispatchEvent(installEvent());
    assert.ok(store.get().kind === "installed", `${mode} is an app window`);
    store.stop();
  }
  const ios = page(CHROME);
  ios.navigator.standalone = true;
  assert.ok(isInstalledWindow(ios));

  const p = page();
  const store = createInstallStore(p);
  p.dispatchEvent(installEvent());
  p.dispatchEvent(new env.window.Event("appinstalled"));
  assert.ok(store.get().kind === "installed", "installed from the tab: the button goes");
  store.stop();
});

test("opening the app window flips the display mode and takes the button away", () => {
  const p = page();
  const store = createInstallStore(p);
  p.dispatchEvent(installEvent());
  assert.ok(store.get().kind === "ready");
  p.changeMode(["standalone"]);
  assert.ok(store.get().kind === "installed");
  store.stop();
});

test("Firefox on Linux can't install: it gets a note, other Firefox and other browsers get nothing", () => {
  assert.ok(isFirefoxOnLinux(FIREFOX));
  assert.ok(!isFirefoxOnLinux("Mozilla/5.0 (Android 15; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0"));
  assert.ok(!isFirefoxOnLinux("Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0"));
  assert.ok(!isFirefoxOnLinux(CHROME));
  const store = createInstallStore(page(FIREFOX));
  assert.ok(store.get().kind === "firefox");
  store.stop();
});

const SAFARI =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15";
test("Safari on a Mac installs from its menu: 17 or newer, and neither Chrome, an iPad nor an iPhone", () => {
  assert.ok(isSafariOnMac({ userAgent: SAFARI }));
  assert.ok(!isSafariOnMac({ userAgent: SAFARI.replace("17.0", "16.6") }), "before Add to Dock");
  assert.ok(!isSafariOnMac({ userAgent: SAFARI, maxTouchPoints: 5 }), "an iPad");
  assert.ok(!isSafariOnMac({ userAgent: CHROME }));
  const chromeOnMac = SAFARI.replace("Version/17.0", "Chrome/143.0.0.0");
  assert.ok(!isSafariOnMac({ userAgent: chromeOnMac }));
  const safari = createInstallStore(page(SAFARI));
  assert.ok(safari.get().kind === "safari");
  safari.stop();
});

test("Safari's row says where its menu has it, and the rail shows nothing", async () => {
  await mount(h(InstallView, { variant: "row", kind: "safari", step: "idle", onInstall: () => {} }));
  await click(buttonNamed(/^Install app/));
  assert.ok(/File, then Add to Dock/.test(document.querySelector("[role=note]")?.textContent ?? ""));
  await env.render(h(InstallView, { variant: "rail", kind: "safari", step: "idle", onInstall: () => {} }));
  await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 200))));
  assert.ok(!document.querySelector("button"));
  await unmount();
});

test("installing: the browser's dialog opens once, accepted waits for the app, dismissed starts over", async () => {
  const p = page();
  const store = createInstallStore(p);
  const event = installEvent("accepted");
  p.dispatchEvent(event);
  const done = store.install();
  assert.ok(store.get().step === "asking", "the browser's dialog is open");
  assert.ok((await store.install()) === "unavailable", "a second click while it is open does nothing");
  assert.ok((await done) === "accepted");
  assert.ok(event.prompts === 1);
  assert.ok(store.get().kind === "ready" && store.get().step === "accepted", "installing, until the browser says so");
  p.dispatchEvent(new env.window.Event("appinstalled"));
  assert.ok(store.get().kind === "installed" && store.get().step === "idle");
  store.stop();

  const q = page();
  const second = createInstallStore(q);
  q.dispatchEvent(installEvent("dismissed"));
  assert.ok((await second.install()) === "dismissed");
  assert.ok(second.get().kind === "none", "an event works once: no button until the browser offers again");
  assert.ok((await second.install()) === "unavailable");
  q.dispatchEvent(installEvent());
  assert.ok(second.get().kind === "ready", "offered again, the button comes back");
  second.stop();
});

test("accepted but the browser never says it installed: the button stops saying Installing", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const p = page();
    const store = createInstallStore(p);
    p.dispatchEvent(installEvent("accepted"));
    await store.install();
    assert.ok(store.get().step === "accepted");
    mock.timers.tick(ACCEPTED_MS);
    assert.ok(store.get().step === "idle" && store.get().kind === "none");
    store.stop();
  } finally {
    mock.timers.reset();
  }
});

test("the button, mounted: it follows the browser's event and goes once the app is installed", async () => {
  watchInstall(env.window);
  await mount(h(InstallApp, { variant: "row" }));
  assert.ok(!buttonNamed(/^Install app/), "no event: nothing");
  const event = new env.window.Event("beforeinstallprompt", { cancelable: true }) as any;
  event.prompts = 0;
  event.prompt = async () => void event.prompts++;
  event.userChoice = Promise.resolve({ outcome: "accepted" });
  await act(async () => {
    env.window.dispatchEvent(event);
    await flush();
  });
  const button = buttonNamed(/^Install app/);
  assert.ok(button, "the browser can install it: the button shows");
  await click(button);
  assert.ok(event.prompts === 1, "pressing it opens the browser's install dialog");
  assert.ok(buttonNamed(/^Installing/)?.disabled, "accepted: it says so, and can't be pressed again");
  await act(async () => {
    env.window.dispatchEvent(new env.window.Event("appinstalled"));
    await new Promise((resolve) => setTimeout(resolve, 200));
  });
  assert.ok(!buttonNamed(/Install/), "installed: the button leaves");
  await unmount();
});

test("the rail's button is the same one, round", async () => {
  await mount(h(InstallView, { variant: "rail", kind: "ready", step: "idle", onInstall: () => (pressed += 1) }));
  let pressed = 0;
  const button = document.querySelector<HTMLButtonElement>("button[aria-label='Install app']");
  assert.ok(button?.classList.contains("kin-install-rail"));
  await click(button);
  assert.ok(pressed === 1);
  await env.render(h(InstallView, { variant: "rail", kind: "ready", step: "asking", onInstall: () => {} }));
  assert.ok(document.querySelector<HTMLButtonElement>("button[aria-label='Install app']")?.disabled);
  await unmount();
});

test("Firefox's row explains instead of installing, and the rail shows nothing", async () => {
  let pressed = 0;
  await mount(h(InstallView, { variant: "row", kind: "firefox", step: "idle", onInstall: () => (pressed += 1) }));
  assert.ok(!document.querySelector("[role=note]"), "the note waits for the click");
  await click(buttonNamed(/^Install app/));
  assert.ok(document.querySelector("[role=note]")?.textContent === firefoxNote());
  assert.ok(/Chromium, Edge or Brave/.test(firefoxNote()));
  assert.ok(pressed === 0, "there is nothing to install in Firefox");
  assert.ok(buttonNamed(/^Install app/)?.getAttribute("aria-expanded") === "true");
  await click(buttonNamed(/^Install app/));
  assert.ok(!document.querySelector("[role=note]"), "a second click folds it");
  await env.render(h(InstallView, { variant: "rail", kind: "firefox", step: "idle", onInstall: () => {} }));
  await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 200)))); // the row's leave
  assert.ok(!document.querySelector("button"), "no room for a note on the rail");
  await unmount();
});

test("there is no button for an installed app or a browser that can't install", async () => {
  for (const kind of ["installed", "none"]) {
    await mount(h(InstallView, { variant: "row", kind, step: "idle", onInstall: () => {} }));
    assert.ok(!document.querySelector("button"), kind);
    await unmount();
  }
});
