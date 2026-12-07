// fork: the gateway's stuck-thread watchdog in Kinbot's screens: the notice in the conversation (amber, the bot as the
// subject, Dismiss or Open chat), the chip on a Work card, and the one poll behind them. What the gateway sends is
// parsed here, entry by entry, because one bad entry must not hide the others. No assertion compares a DOM element.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { forkEnv } from "./fork-harness.mts";

type Mod = {
  StuckNotice: unknown;
  StuckChip: unknown;
  watchdog: typeof import("../src/lib/fork/watchdog.ts");
};
const env = await forkEnv<Mod>(
  "watchdog",
  (path) => `export { StuckNotice, StuckChip } from ${path("components/fork/StuckNotice.tsx")};
             export * as watchdog from ${path("lib/fork/watchdog.ts")};`,
);
const { h, mod } = env;
const realFetch = globalThis.fetch;
let calls = 0;
let payload: unknown = {};
const bot = { slug: "atlas", name: "Atlas", projectId: "p1", mainThreadId: "main", color: "green", shape: "sphere" };
const quiet = { signal: "quiet", detail: "No progress for over an hour" };

beforeEach(() => {
  calls = 0;
  payload = { main: quiet };
  globalThis.fetch = (async (url: string) => {
    if (String(url) !== "/api/watchdog") throw new Error(`unexpected request ${url}`);
    calls += 1;
    return Response.json(payload);
  }) as typeof fetch;
});
afterEach(async () => {
  await env.unmount();
});
after(async () => {
  globalThis.fetch = realFetch;
  await env.close();
});

const notice = () => document.querySelector<HTMLElement>(".kin-stuck");

test("the gateway's answer is read entry by entry: a bad one drops, the rest stand", () => {
  const parsed = mod.watchdog.parseStuck({
    good: quiet,
    card: { signal: "card", detail: "Waiting for an answer for over 2 hours" },
    unknown: { signal: "melting", detail: "x" },
    noDetail: { signal: "quiet", detail: "  " },
    notAnObject: "quiet",
    nothing: null,
  });
  assert.deepEqual(Object.keys(parsed).toSorted(), ["card", "good"]);
  assert.deepEqual(mod.watchdog.parseStuck([quiet]), {});
  assert.deepEqual(mod.watchdog.parseStuck("nope"), {});
});

test("the bot is the subject, and a card that waited long is a reminder, not a fault", () => {
  assert.equal(mod.watchdog.stuckTitle("Atlas", "quiet"), "Atlas may be stuck");
  assert.equal(mod.watchdog.stuckTitle("Atlas", "looping"), "Atlas may be stuck");
  assert.equal(mod.watchdog.stuckTitle("Atlas", "card"), "Atlas is still waiting for you");
  assert.equal(mod.watchdog.stuckSentence("No progress for over an hour"), "No progress for over an hour.");
  assert.equal(mod.watchdog.stuckSentence("Done."), "Done.");
});

test("a running task that may be stuck says so in its own chat, and Dismiss puts it away", async () => {
  await env.mount(h(mod.StuckNotice, { bot, threadId: "main", active: true }));
  await env.act(async () => env.flush());
  assert.ok(notice(), "the notice is drawn");
  assert.equal(notice()!.querySelector("h3")!.textContent, "Atlas may be stuck");
  assert.match(notice()!.textContent!, /No progress for over an hour\./);
  assert.equal(notice()!.getAttribute("data-signal"), "quiet");
  assert.ok(!notice()!.querySelector("a"), "inside its own chat there is nowhere to open");
  await env.click(env.buttonNamed("Dismiss"));
  assert.equal(notice(), null);
  // The region that announces a notice stays mounted, so the next one is read out.
  assert.ok(document.querySelector('[role="status"][aria-atomic="true"]'));
});

test("from another screen the notice opens the chat it is about", async () => {
  await env.mount(h(mod.StuckNotice, { bot, threadId: "main", currentThreadId: "other", active: true }));
  await env.act(async () => env.flush());
  const link = notice()!.querySelector("a")!;
  assert.equal(link.textContent, "Open chat");
  assert.equal(link.getAttribute("href"), "?thread=main");
  assert.ok(!env.buttonNamed("Dismiss"));
});

test("nothing is asked of the gateway, and nothing is drawn, while the task is not running", async () => {
  await env.mount(h(mod.StuckNotice, { bot, threadId: "main", active: false }));
  await env.act(async () => env.flush());
  assert.equal(calls, 0);
  assert.equal(notice(), null);
  assert.equal(document.querySelector('[role="status"]'), null);
});

test("a thread the watchdog does not flag shows nothing, and the one it flags shows its notice", async () => {
  await env.mount(h(mod.StuckNotice, { bot, threadId: "calm", active: true }));
  await env.act(async () => env.flush());
  assert.equal(notice(), null);
  await env.render(h(mod.StuckNotice, { bot, threadId: "main", active: true }));
  await env.act(async () => env.flush());
  assert.ok(notice());
});

test("a Work card shows the same signal in one line, and only for the thread it is about", async () => {
  await env.mount(h("div", null, h(mod.StuckChip, { threadId: "main" }), h(mod.StuckChip, { threadId: "calm" })));
  await env.act(async () => env.flush());
  const chips = [...document.querySelectorAll<HTMLElement>("[data-signal]")];
  assert.equal(chips.length, 1);
  assert.match(chips[0].textContent!, /May be stuck/);
  assert.match(chips[0].textContent!, /No progress for over an hour/);
  assert.equal(calls, 1, "two chips share one poll");
});
