// fork: what the Browser view says about itself, in every state of the sheet (#119): the pill, the bar's chip, the overlay.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fitBox, browserStatus, pagePoint, recTimer, type StreamLink } from "../src/lib/fork/browserState.ts";
import {
  loadPlace,
  parseWindowHash,
  placeFor,
  savePlace,
  windowUrl,
  markPrivacySeen,
  seenPrivacy,
} from "../src/lib/fork/browserPlace.ts";

const base = {
  link: "live" as StreamLink,
  control: { canOperate: true, controller: "agent" as const },
  paused: false,
  working: true,
  ended: false,
  recording: null,
  name: "Atlas",
};
const status = (extra: Partial<Parameters<typeof browserStatus>[0]> = {}) => browserStatus({ ...base, ...extra });
const words = (extra: Partial<Parameters<typeof browserStatus>[0]> = {}) => {
  const { pill, chip, overlay } = status(extra);
  return [pill?.label ?? null, chip.label, overlay];
};

test("every state of the sheet says the same thing in the pill, the chip and over the picture", () => {
  assert.deepEqual(words({ link: "connecting", control: null }), ["Connecting", "Connecting…", "connecting"]);
  assert.deepEqual(words({ link: "reconnecting" }), ["Reconnecting", "Reconnecting", "reconnecting"]);
  assert.deepEqual(words({ paused: true }), ["Paused", "Atlas has control", "paused"]);
  assert.deepEqual(words({ working: false, ended: true, control: { canOperate: true, controller: "unclaimed" } }), [
    "Done",
    "Atlas finished",
    null,
  ]);
  assert.deepEqual(words({ control: { canOperate: true, controller: "you" } }), [
    "You’re in control",
    "You have control",
    null,
  ]);
  assert.deepEqual(words({ control: { canOperate: true, controller: "another-viewer" } }), [
    "Watching",
    "Another viewer has control",
    null,
  ]);
  assert.deepEqual(words({ control: { canOperate: false, controller: "agent" } }), ["Live", "Read-only", null]);
  assert.deepEqual(words({ link: "gone", control: null }), ["Closed", "No tab", "closed"]);
  assert.deepEqual(words({ link: "unavailable", control: null }), [null, "Not available", "unavailable"]);
  assert.deepEqual(words({ link: "failed", control: null }), [null, "Not connected", "failed"]);
  assert.deepEqual(words({}), ["Live", "Atlas has control", null]);
});

test("a recording turns the Live pill into a red timer; control still wins over everything else", () => {
  assert.deepEqual(status({ recording: "01:42" }).pill, { label: "Rec 01:42", tone: "danger" });
  assert.equal(
    status({ control: { canOperate: true, controller: "you" }, paused: true }).pill?.label,
    "You’re in control",
  );
  assert.equal(recTimer("2026-12-08T10:00:00.000Z", Date.parse("2026-12-08T10:01:42.900Z")), "01:42");
  assert.equal(recTimer(null, 0), null);
});

test("the picture is letterboxed in its box, and a page point lands on it", () => {
  const fit = fitBox({ width: 800, height: 600 }, { width: 1280, height: 800 })!;
  assert.deepEqual([fit.left, fit.width, fit.height], [0, 800, 500]);
  assert.equal(fit.top, 50);
  assert.deepEqual(pagePoint({ x: 640, y: 400 }, { width: 1280, height: 800 }, fit), { x: 400, y: 300 });
  assert.equal(fitBox({ width: 0, height: 10 }, { width: 1, height: 1 }), null);
});

test("the place is remembered on this device; a phone has one place; the window address round-trips", () => {
  const items = new Map<string, string>();
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key: string) => items.get(key) ?? null,
        setItem: (key: string, value: string) => void items.set(key, value),
      },
    },
  });
  assert.equal(loadPlace(), "chat");
  savePlace("floating");
  assert.equal(loadPlace(), "floating");
  items.set("kinbot.browser.place", "nowhere");
  assert.equal(loadPlace(), "chat");
  assert.equal(placeFor("beside", true), "chat");
  assert.equal(placeFor("beside", false), "beside");
  assert.equal(seenPrivacy(), false);
  markPrivacySeen();
  assert.equal(seenPrivacy(), true);
  const url = windowUrl("atlas", "environment:x:thread/1", "https://kin.test/chat?x=1#old");
  assert.equal(url, "https://kin.test/chat#browser/atlas/environment%3Ax%3Athread%2F1");
  assert.deepEqual(parseWindowHash(new URL(url).hash), { slug: "atlas", threadId: "environment:x:thread/1" });
  assert.equal(parseWindowHash("#settings"), null);
});
