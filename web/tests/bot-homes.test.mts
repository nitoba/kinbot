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
    if (url === "/api/bot-homes/remake") {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      bots = bots.map((entry) => bot(String(entry.slug), "confirm"));
      return Response.json({ remade: true });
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

const start = () => click(document.querySelector('[aria-label="Start a new conversation: Gone"]'));
const inDialog = (label: string) =>
  click([...document.querySelectorAll("[role=dialog] button")].find((button) => button.textContent!.trim() === label));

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
    bot("twin", "taken", { homeMachine: "nas" }),
    bot("away", "confirm", { homeTitle: "Trips", homeMachine: "nas" }),
    bot("asleep", "waiting", { homeMachine: "nas" }),
    bot("lost", "waiting", { homeMachine: "unknown" }),
    bot("news", "confirm", { mainThreadId: "t", homeMachine: "nas" }),
  ]);
  mod.useApp.setState({ machines: [{ environmentId: "nas", label: "NAS", local: false, status: "unreachable" }] });
  await mount(h(mod.BotHomesCard));
  assert.deepEqual(rows(), [
    ["folder", ["Start a new conversation", "Check again"]],
    ["gone", ["Start a new conversation", "Check again"]],
    ["mine", ["Yes, use it", "Start a new conversation", "Check again"]],
    ["moved", ["Yes, use it", "No, leave it as it is", "Check again"]],
    ["late", ["Check again"]],
    ["twin", ["Start a new conversation", "Check again"]],
    ["away", ["Yes, use it", "Start a new conversation", "Check again"]],
    ["asleep", ["Check again"]],
    ["lost", ["Check again"]],
    ["news", ["Yes, use it", "No, leave it as it is", "Check again"]],
  ]);
  const text = document.body.textContent!;
  assert.match(text, /Kinbot isn't sure which conversations are 10 bots'/);
  assert.match(text, /Is “Weekly report” its conversation\?/);
  assert.match(text, /Another of your machines says it moved there/);
  assert.match(text, /NAS says it moved there/);
  assert.match(text, /Is “Trips”, on NAS, its conversation\?/);
  assert.match(text, /on NAS, is another bot's/);
  assert.match(text, /NAS is off or isn't answering/);
  assert.match(text, /another computer is off or isn't answering/);
});

test("an answer goes to the gateway and the bot leaves the card; one that fails stays", async () => {
  show([bot("gone", "thread")]);
  await mount(h(mod.BotHomesCard));
  // A second step says what becomes of the old conversation; leaving it changes nothing.
  await start();
  assert.match(document.querySelector("[role=dialog]")!.textContent!, /stays in T3 Code/);
  await inDialog("Cancel");
  await settle();
  assert.deepEqual(calls, []);
  fail = true;
  await start();
  await inDialog("Start a new conversation");
  await settle();
  assert.equal(calls.length, 1);
  assert.equal(rows().length, 1);
  fail = false;
  await start();
  await inDialog("Start a new conversation");
  await settle();
  assert.deepEqual(calls.at(-1), { url: "/api/bots/gone/home", body: { choice: "new" } });
  assert.equal(document.querySelector("[data-kind=homes]") === null, true);
});

test("a list that can't be read is one thing to do for every bot, in plain words", async () => {
  show([bot("alpha", "unreadable"), bot("beta", "unreadable")]);
  await mount(h(mod.BotHomesCard));
  assert.equal(rows().length, 0);
  assert.match(document.body.textContent!, /conversations are safe in T3 Code/);
  await click(
    [...document.querySelectorAll("button")].find((button) => /Make the list again/.test(button.textContent!)),
  );
  await settle();
  assert.deepEqual(calls, [{ url: "/api/bot-homes/remake", body: {} }]);
  assert.equal(rows().length, 2);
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
