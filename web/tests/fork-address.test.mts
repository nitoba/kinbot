// "Kinbot has a new address" (issue #88): the watcher with stand-ins for the gateway and the browser's storage, and the card mounted
// in happy-dom. It offers the name only when it differs from the page's own origin, remembers "Not now" per address, and says what
// to do about an installed app and notifications.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { forkEnv } from "./fork-harness.mts";

const env = await forkEnv("address", (path) =>
  [
    `export { createAddressWatcher, offerable, DISMISS_KEY } from ${path("lib/fork/address.ts")};`,
    `export { AddressNoticeView } from ${path("components/fork/AddressNotice.tsx")};`,
  ].join("\n"),
);
const { h, click, mount, unmount, buttonNamed, act, flush } = env;
const { createAddressWatcher, offerable, DISMISS_KEY, AddressNoticeView } = env.mod as any;
after(() => env.close());

const OLD = "http://127.0.0.1:3780";
const NEW = "https://kinbot.localhost";
const memory = () => {
  const data = new Map<string, string>();
  return { data, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
};

test("offerable: a valid address on another origin only, scheme and port decide, anything else is nothing", () => {
  assert.equal(offerable(NEW, OLD), NEW);
  assert.equal(offerable("https://kinbot.localhost/path?x=1", OLD), NEW);
  assert.equal(offerable(NEW, NEW), null, "this page is already there");
  assert.equal(offerable("http://127.0.0.1:3780/", OLD), null);
  assert.equal(
    offerable("https://kinbot.localhost:1355", NEW),
    "https://kinbot.localhost:1355",
    "same name, another port: another origin",
  );
  for (const bad of [null, undefined, "", "kinbot.localhost", "javascript:alert(1)", "ftp://kinbot.localhost", 42, {}])
    assert.equal(offerable(bad, OLD), null, String(bad));
});

test("the watcher asks once, offers the name from the old address, and never from the name itself", async () => {
  let asked = 0;
  const ask = async () => (asked++, { url: NEW });
  const fromOld = createAddressWatcher({ origin: OLD, ask, storage: memory() });
  assert.deepEqual(fromOld.get(), { url: null, dismissed: false });
  await fromOld.load();
  assert.deepEqual(fromOld.get(), { url: NEW, dismissed: false });
  const fromNew = createAddressWatcher({ origin: NEW, ask, storage: memory() });
  await fromNew.load();
  assert.equal(fromNew.get().url, null, "already at the new address: nothing to say");
  assert.equal(asked, 2);
});

test("an old gateway, an error, a gateway with no name or a storage that throws leave the app as it was", async () => {
  for (const ask of [
    async () => null,
    async () => ({ url: null }),
    async () => ({ url: "nonsense" }),
    async () => Promise.reject(new Error("offline")),
  ]) {
    const watcher = createAddressWatcher({ origin: OLD, ask, storage: memory() });
    await watcher.load();
    assert.deepEqual(watcher.get(), { url: null, dismissed: false });
  }
  const broken = {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("blocked");
    },
  };
  const watcher = createAddressWatcher({ origin: OLD, ask: async () => ({ url: NEW }), storage: broken });
  await watcher.load();
  assert.deepEqual(watcher.get(), { url: NEW, dismissed: false });
  watcher.dismiss();
  assert.equal(watcher.get().dismissed, true, "hidden for now even when it can't be remembered");
});

test("Not now is remembered for that address, and a different address asks again", async () => {
  const storage = memory();
  const first = createAddressWatcher({ origin: OLD, ask: async () => ({ url: NEW }), storage });
  await first.load();
  let notified = 0;
  first.subscribe(() => void notified++);
  first.dismiss();
  assert.equal(notified, 1);
  assert.equal(storage.data.get(DISMISS_KEY), NEW);
  const later = createAddressWatcher({ origin: OLD, ask: async () => ({ url: NEW }), storage });
  await later.load();
  assert.deepEqual(later.get(), { url: NEW, dismissed: true }, "the next visit stays quiet");
  const other = createAddressWatcher({
    origin: OLD,
    ask: async () => ({ url: "https://kinbot.localhost:1355" }),
    storage,
  });
  await other.load();
  assert.equal(other.get().dismissed, false, "another address is news again");
  const nothing = createAddressWatcher({ origin: OLD, ask: async () => ({ url: null }), storage });
  await nothing.load();
  nothing.dismiss();
  assert.equal(storage.data.get(DISMISS_KEY), NEW, "nothing to dismiss: nothing written");
});

test("the card says what changed and what to do, links to the address, and Not now (or the cross) closes it", async () => {
  let dismissed = 0;
  const onDismiss = () => void dismissed++;
  await mount(h(AddressNoticeView, { url: NEW, open: true, onDismiss }));
  const card = document.querySelector("[role=status]");
  assert.ok(card, "the card is there");
  assert.equal(card.getAttribute("aria-label"), "Kinbot has a new address");
  const text = card.textContent;
  assert.ok(/Kinbot has a new address/.test(text));
  assert.ok(/kinbot\.localhost/.test(text) && !/https:\/\/kinbot/.test(text), "the address without its scheme");
  assert.ok(/This address keeps working too/.test(text));
  assert.ok(/installed the app or turned on notifications/.test(text) && /do both again at the new address/.test(text));
  assert.ok(
    card.classList.contains("pop-in") && card.classList.contains("fixed"),
    "it arrives like the app's overlays",
  );
  const link = card.querySelector("a");
  assert.equal(link?.getAttribute("href"), NEW);
  assert.ok(/Open new address/.test(link?.textContent ?? ""));
  assert.ok(card.querySelector(".kin-address-icon"), "the globe that turns on hover");
  assert.ok(!card.querySelector("[class*=animate-spin]"));
  await click(buttonNamed("Not now"));
  assert.equal(dismissed, 1);
  await click(document.querySelector("button[aria-label=Close]"));
  assert.equal(dismissed, 2);
  await unmount();
});

test("the card leaves with the app's motion, and renders nothing without an address", async () => {
  await mount(h(AddressNoticeView, { url: null, open: false, onDismiss() {} }));
  assert.ok(!document.querySelector("[role=status]"));
  await unmount();
  await mount(h(AddressNoticeView, { url: NEW, open: true, onDismiss() {} }));
  assert.ok(document.querySelector("[role=status]:not([data-leaving])"));
  await act(async () => {
    await mount(h(AddressNoticeView, { url: NEW, open: false, onDismiss() {} }));
    await flush();
  });
  await unmount();
});
