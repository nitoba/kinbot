// "New version · Reload" (docs/design/ROUND-APP.md, R4). The watcher with a stand-in for the page's service worker
// (a worker taking over from another one, the window coming back, the gateway coming back, the ten-minute look), and the
// notice mounted in happy-dom: it appears when a newer version takes over, Reload reloads, "Later" hides it.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("app-update", (path) =>
  [
    `export { createUpdateWatcher, watchAppUpdate, CHECK_MS } from ${path("lib/kinbot/appUpdate.ts")};`,
    `export { UpdateNotice } from ${path("components/kinbot/UpdateNotice.tsx")};`,
  ].join("\n"),
);
const { h, click, mount, unmount, buttonNamed, act, flush } = env;
const { createUpdateWatcher, watchAppUpdate, CHECK_MS, UpdateNotice } = env.mod as any;
after(() => env.close());

/** The pieces of the page the watcher uses, each one a target the test can poke. */
function page(controller: unknown = "worker-1") {
  const sw = Object.assign(new env.window.EventTarget(), {
    controller,
    updates: 0,
    updateFails: false,
    registered: true,
    activeWorker: undefined as unknown,
  });
  const doc = Object.assign(new env.window.EventTarget(), { visibilityState: "visible" });
  const win = new env.window.EventTarget();
  const timers: { listener: () => void; ms: number; cleared: boolean }[] = [];
  const reconnects = new Set<() => void>();
  let reloads = 0;
  return {
    sw,
    doc,
    win,
    timers,
    reconnect: () => reconnects.forEach((listener) => listener()),
    get reloads() {
      return reloads;
    },
    env: {
      serviceWorker: Object.assign(sw, {
        getRegistration: async () =>
          sw.registered
            ? {
                update: async () => {
                  sw.updates++;
                  if (sw.updateFails) throw new Error("offline");
                },
                active: sw.activeWorker,
              }
            : undefined,
      }),
      document: doc,
      window: Object.assign(win, {
        setInterval(listener: () => void, ms: number) {
          timers.push({ listener, ms, cleared: false });
          return timers.length - 1;
        },
        clearInterval(id: number) {
          timers[id].cleared = true;
        },
      }),
      onReconnect: (listener: () => void) => {
        reconnects.add(listener);
        return () => void reconnects.delete(listener);
      },
      reload: () => void reloads++,
    },
    takeOver: (next: unknown) => {
      sw.controller = next;
      sw.dispatchEvent(new env.window.Event("controllerchange"));
    },
  };
}
const settle = () => act(async () => void (await flush()));

test("a worker that takes over from another is a new version; the first claim of a first visit is not", () => {
  const first = page(null);
  const watcher = createUpdateWatcher(first.env);
  first.takeOver("worker-1");
  assert.ok(!watcher.get().ready, "a first visit: the app arriving, not an update");
  first.takeOver("worker-2");
  assert.ok(watcher.get().ready, "worker-2 replaced worker-1");
  watcher.stop();

  const open = page("worker-1");
  const next = createUpdateWatcher(open.env);
  open.takeOver("worker-1");
  assert.ok(!next.get().ready, "the same worker again changes nothing");
  open.takeOver(null);
  assert.ok(!next.get().ready, "a worker that went away is not a new version");
  next.stop();
});

test("the window looks for a newer version when it comes back, when the network or gateway returns, and every ten minutes", async () => {
  const p = page();
  const watcher = createUpdateWatcher(p.env);
  p.doc.dispatchEvent(new env.window.Event("visibilitychange"));
  await settle();
  assert.equal(p.sw.updates, 1, "visible again: look");
  p.doc.visibilityState = "hidden";
  p.doc.dispatchEvent(new env.window.Event("visibilitychange"));
  await settle();
  assert.equal(p.sw.updates, 1, "hidden: nothing to look for");
  p.win.dispatchEvent(new env.window.Event("online"));
  await settle();
  assert.equal(p.sw.updates, 2, "the network came back");
  p.reconnect();
  await settle();
  assert.equal(p.sw.updates, 3, "the gateway came back: where an upgrade ends");
  assert.ok(p.timers.length === 1 && p.timers[0].ms === CHECK_MS && CHECK_MS === 600_000);
  p.timers[0].listener();
  await settle();
  assert.equal(p.sw.updates, 3, "the timer does not look while the window is hidden");
  p.doc.visibilityState = "visible";
  p.timers[0].listener();
  await settle();
  assert.equal(p.sw.updates, 4, "the timer looks while it is open");
  watcher.stop();
  assert.ok(p.timers[0].cleared);
  p.reconnect();
  p.win.dispatchEvent(new env.window.Event("online"));
  await settle();
  assert.equal(p.sw.updates, 4, "stopped: no more looking");
});

test("a failed look is quiet, and a page with no worker has nothing to ask", async () => {
  const p = page();
  const watcher = createUpdateWatcher(p.env);
  p.sw.updateFails = true;
  await watcher.check();
  assert.equal(p.sw.updates, 1);
  assert.ok(!watcher.get().ready, "offline: nothing happens, nothing throws");
  p.sw.registered = false;
  await watcher.check();
  assert.equal(p.sw.updates, 1);
  watcher.stop();
});

test("the notice: hidden until a newer version is in, Reload reloads, Later hides it until the next one", async () => {
  const p = page("worker-1");
  watchAppUpdate(p.env);
  await mount(h(UpdateNotice));
  assert.ok(!document.querySelector("[role=status]"), "nothing to say yet");
  await act(async () => {
    p.takeOver("worker-2");
    await flush();
  });
  const notice = document.querySelector("[role=status]");
  assert.ok(notice, "a newer version took over");
  assert.ok(/New version/.test(notice.textContent) && /Reload/.test(notice.textContent));
  assert.ok(
    notice.classList.contains("pop-in") && notice.classList.contains("fixed"),
    "it arrives like the app's overlays",
  );

  await click(document.querySelector("button[aria-label=Later]"));
  assert.ok(!document.querySelector("[role=status]"), "later: hidden");
  assert.equal(p.reloads, 0, "later does not reload");

  await act(async () => {
    p.takeOver("worker-3");
    await flush();
  });
  assert.ok(document.querySelector("[role=status]"), "the next version brings it back");
  await click(buttonNamed("Reload"));
  assert.equal(p.reloads, 1, "Reload reloads the window once");
  assert.ok(buttonNamed(/Reloading/)?.disabled, "and can't be pressed twice");
  assert.ok(document.querySelector("[role=status] [aria-busy=true]"), "the button says it is at it");
  await unmount();
});

test("the service worker no longer navigates the open windows when it activates", async () => {
  const worker = await readFile(new URL("../src/sw.ts", import.meta.url), "utf8");
  const activate = worker.slice(
    worker.indexOf('addEventListener("activate"'),
    worker.indexOf('addEventListener("fetch"'),
  );
  assert.ok(activate.includes("self.clients.claim()"), "it still takes over the open window");
  assert.ok(
    !/\.navigate\(/.test(activate),
    "the page tells the person (New version · Reload) instead of being reloaded",
  );
});

test("after a hard reload (no controller, a worker installed) the next worker to claim the page is a new version", async () => {
  const p = page(null);
  p.sw.activeWorker = "worker-1";
  const watcher = createUpdateWatcher(p.env);
  await settle();
  p.takeOver("worker-2");
  assert.ok(watcher.get().ready, "Shift+Reload left the page on the old build: still say so");
  watcher.stop();
});

test("a lazy chunk of the old build that fails to load brings the notice back, even after Later", () => {
  const p = page();
  const watcher = createUpdateWatcher(p.env);
  p.takeOver("worker-2");
  watcher.dismiss();
  assert.ok(watcher.get().dismissed);
  p.win.dispatchEvent(new env.window.Event("vite:preloadError"));
  assert.ok(watcher.get().ready && !watcher.get().dismissed, "the reload is what brings the chunk back");
  watcher.stop();
});
