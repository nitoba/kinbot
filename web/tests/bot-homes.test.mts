// The bots whose conversation Kinbot isn't sure of (#237): what Needs you says about each, and what the owner can answer.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv<any>(
  "bot-homes",
  (path) => `export { BotHomesCard } from ${path("components/kinbot/BotHomes.tsx")};
             export { useNeedsExtras } from ${path("components/kinbot/NeedsExtras.tsx")};
             export { useNeedsCount } from ${path("components/kinbot/useNeedsYou.ts")};
             export { setLocale } from ${path("lib/i18n.ts")};
             export { useApp } from ${path("store.ts")};`,
);
const { h, mod, mount, unmount, click, act } = env;
after(() => env.close());

const bot = (slug: string, homeProblem?: string, extra: object = {}) => ({
  slug,
  name: slug[0]!.toUpperCase() + slug.slice(1),
  shape: "ball",
  color: "green",
  projectId: null,
  mainThreadId: null,
  ...(homeProblem ? { homeProblem } : {}),
  ...extra,
});
let bots: Record<string, unknown>[] = [];
let calls: { url: string; body: unknown }[] = [];
let fail = false;
const show = (next: Record<string, unknown>[]) => {
  bots = next;
  mod.useApp.setState({ bots: Object.fromEntries(next.map((entry) => [entry.slug, entry])) });
};
beforeEach(() => {
  calls = [];
  fail = false;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const answered = /^\/api\/bots\/(\w+)\/home$/.exec(url);
    if (answered) {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      if (fail) return Response.json({ error: "Gateway is restarting" }, { status: 503 });
      bots = bots.map((entry) => (entry.slug === answered[1] ? bot(answered[1]!) : entry));
      return Response.json({});
    }
    if (url === "/api/bots") return Response.json({ bots });
    return Response.json({}, { status: 404 });
  }) as typeof fetch;
});
afterEach(async () => {
  await unmount();
  mod.setLocale("en");
});
const settle = async () => {
  for (let round = 0; round < 4; round++)
    await act(async () => void (await new Promise((done) => setTimeout(done, 0))));
};
const rows = () =>
  [...document.querySelectorAll("[data-bot]")].map((row) => [
    row.getAttribute("data-bot"),
    [...row.querySelectorAll("button")].map((button) => button.textContent!.trim()),
  ]);

test("each bot says what is wrong, and offers only what can be done about it", async () => {
  show([
    bot("ok"),
    bot("soon", "unchecked"),
    bot("offline", "waiting", { mainThreadId: "t" }),
    bot("folder", "project"),
    bot("gone", "thread", { projectId: "p" }),
    bot("mine", "confirm", { homeTitle: "Weekly report" }),
    bot("moved", "confirm", { mainThreadId: "t" }),
    bot("late", "waiting"),
    bot("broken", "unreadable"),
  ]);
  await mount(h(mod.BotHomesCard));
  assert.deepEqual(rows(), [
    ["folder", ["Start a new conversation", "Check again"]],
    ["gone", ["Start a new conversation", "Check again"]],
    ["mine", ["Yes, use it", "Start a new conversation", "Check again"]],
    ["moved", ["Yes, use it", "No, leave it as it is", "Check again"]],
    ["late", ["Check again"]],
    ["broken", []],
  ]);
  const text = document.body.textContent!;
  assert.match(text, /Kinbot isn't sure which conversations are 6 bots'/);
  assert.match(text, /Is “Weekly report” its conversation\?/);
  assert.match(text, /says it moved there/);
});

test("an answer goes to the gateway and the bot leaves the card; one that fails stays", async () => {
  show([bot("gone", "thread")]);
  await mount(h(mod.BotHomesCard));
  fail = true;
  await click(document.querySelector('[aria-label="Start a new conversation: Gone"]'));
  await settle();
  assert.equal(rows().length, 1);
  fail = false;
  await click(document.querySelector('[aria-label="Start a new conversation: Gone"]'));
  await settle();
  assert.deepEqual(calls.at(-1), { url: "/api/bots/gone/home", body: { choice: "new" } });
  assert.equal(document.querySelector("[data-kind=homes]") === null, true);
});

test("Needs you lists them as one thing and counts it once, in Portuguese too", async () => {
  const seen: { ids: string[]; count: number }[] = [];
  const Probe = () => {
    seen.push({ ids: mod.useNeedsExtras().map((extra: { id: string }) => extra.id), count: mod.useNeedsCount() });
    return null;
  };
  show([bot("gone", "thread"), bot("folder", "project")]);
  await mount(h(Probe));
  await settle();
  assert.deepEqual(seen.at(-1), { ids: ["extra:homes"], count: 1 });
  await act(async () => show([bot("ok")]));
  assert.deepEqual(seen.at(-1), { ids: [], count: 0 });
  await unmount();
  mod.setLocale("pt-BR");
  show([bot("gone", "thread")]);
  await mount(h(mod.BotHomesCard));
  assert.match(document.body.textContent!, /não sabe ao certo qual é a conversa de 1 bot/);
  assert.ok(document.querySelector('[aria-label="Começar uma nova conversa: Gone"]'));
});
