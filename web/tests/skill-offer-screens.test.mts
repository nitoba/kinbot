// (section 51) The offer's card and "See first" for a bot other people talk with: no yes from the card alone, and who may hear what
// it learns is said for the bots that are chosen, as the choice changes, and sent with the yes.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("skill-offer-screens", (path) =>
  [
    `export { SkillOfferCard } from ${path("components/kinbot/SkillOfferCard.tsx")};`,
    `export { useSkillOffers } from ${path("lib/kinbot/skillOffers.ts")};`,
    `export { useApp } from ${path("store.ts")};`,
  ].join("\n"),
);
const { h, click, buttonNamed } = env;
const { SkillOfferCard, useSkillOffers, useApp } = env.mod as any;
after(() => env.close());

const offer = {
  id: "0ffe4000-0000-4000-8000-000000000001",
  bot: { slug: "atlas", name: "Atlas" },
  state: "open",
  text: { title: "Check the bill", when: "When a bill comes.", steps: ["Read it."] },
  gist: "Reads the bill",
  hash: "h",
  times: 3,
  since: null,
  sources: [{ threadId: "t", title: "October" }],
  outside: [],
  place: { threadId: "t", roomId: null, people: false },
  similar: null,
  learned: [],
  missed: [],
};
let sent: { path: string; body: any }[] = [];
let accept: () => { status: number; body: unknown };
/** Who can be heard, by bot: what the gateway answers when it is asked. */
let heardNow: Record<string, boolean>;
const realFetch = globalThis.fetch;

beforeEach(() => {
  sent = [];
  heardNow = { atlas: true, dev: false, money: true };
  accept = () => ({ status: 200, body: { offer: { ...offer, state: "learned" } } });
  useApp.setState({ bots: {} });
  globalThis.fetch = (async (input: string, init: RequestInit = {}) => {
    const path = String(input);
    if (init.body) sent.push({ path, body: JSON.parse(String(init.body)) });
    const bots = Object.entries({ atlas: "Atlas", dev: "Dev", money: "Money" }).map(([slug, name]) => ({
      slug,
      name,
      remote: false,
      heard: heardNow[slug],
    }));
    const found = path.endsWith("/accept")
      ? accept()
      : path.endsWith(offer.id)
        ? { status: 200, body: { offer, name: "check-the-bill", bots, current: null } }
        : { status: 200, body: { offers: [offer], off: [], heard: ["atlas"] } };
    return new Response(JSON.stringify(found.body), {
      status: found.status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
});
afterEach(async () => {
  globalThis.fetch = realFetch;
  await env.unmount();
});
const show = async (heard: string[]) => {
  useSkillOffers.setState({ offers: [offer], off: [], heard, loaded: true });
  await env.mount(h(SkillOfferCard, { offer, here: "t" }));
};
const settle = () => env.act(async () => void (await new Promise((resolve) => setTimeout(resolve, 30))));
const note = () => document.querySelector("[data-heard]")?.textContent?.trim() ?? null;

test("a bot only its owner talks with can learn from the card", async () => {
  await show([]);
  assert.ok(buttonNamed("Learn"));
  assert.doesNotMatch(document.body.textContent!, /may hear this/);
});

test("one other people talk with is read first, and the card says why", async () => {
  await show(["atlas"]);
  assert.equal(buttonNamed("Learn"), undefined);
  assert.match(document.body.textContent!, /Whoever talks with Atlas may hear this/);
  assert.ok(buttonNamed("See first"));
});

test("See first says who may hear it for the bots that are chosen, and sends what it said", async () => {
  await show(["atlas"]);
  await click(buttonNamed("See first"));
  await settle();
  assert.equal(note(), "Whoever talks with Atlas may hear this");
  await click(buttonNamed("Dev"));
  assert.equal(note(), "Whoever talks with Atlas may hear this", "nobody else talks with Dev");
  await click(buttonNamed("Money"));
  assert.equal(note(), "Whoever talks with Atlas and Money may hear this");
  await click(buttonNamed("Atlas"));
  await click(buttonNamed("Money"));
  assert.equal(note(), null, "only Dev is left");
  await click(buttonNamed("Money"));
  await click(buttonNamed(/^Teach/));
  await settle();
  const yes = sent.find((one) => one.path.endsWith("/accept"))!.body;
  assert.deepEqual([yes.bots, yes.heard], [["dev", "money"], ["money"]]);
});

test("somebody who came since is said before the yes counts", async () => {
  heardNow = { atlas: false, dev: false, money: false };
  await show([]);
  await click(buttonNamed("See first"));
  await settle();
  assert.equal(note(), null);
  heardNow = { ...heardNow, atlas: true };
  accept = () => ({ status: 409, body: { error: "…", code: "heard" } });
  await click(buttonNamed(/^Teach/));
  await settle();
  assert.equal(note(), "Whoever talks with Atlas may hear this");
  assert.match(document.body.textContent!, /Somebody else talks with this bot now/);
});

test("what came from the bot's own diary is called that, not something nobody could check", async () => {
  const noted = { ...offer, outside: [{ kind: "diary", label: "" }] };
  useSkillOffers.setState({ offers: [noted], off: [], heard: [], loaded: true });
  await env.mount(h(SkillOfferCard, { offer: noted, here: "t" }));
  assert.match(document.body.textContent!, /Part of it came from Atlas's diary/);
  assert.doesNotMatch(document.body.textContent!, /couldn't check|can't tell/);
  assert.ok(buttonNamed("Read the steps"));
});

test("a change to the instructions shows every line, and its yes says who the card said may hear it", async () => {
  const diff = [
    { op: "-", text: "Use the old list." },
    ...Array.from({ length: 30 }, (_, n) => ({ op: "+", text: `Line ${n}` })),
  ];
  const change = {
    ...offer,
    text: { title: "Adjusted how I answer", when: "Shorter answers.", steps: [] },
    instructions: { diff },
  };
  useSkillOffers.setState({ offers: [change], off: [], heard: ["atlas"], loaded: true });
  await env.mount(h(SkillOfferCard, { offer: change, here: "t" }));
  assert.match(document.body.textContent!, /May I change my instructions\?/);
  assert.match(document.body.textContent!, /Whoever talks with Atlas may hear this/);
  assert.equal(document.querySelectorAll(".chg-diff-lines li").length, 31, "none is left out");
  await click(buttonNamed("Change"));
  await settle();
  assert.deepEqual(sent.find((one) => one.path.endsWith("/accept"))!.body, { hash: "h", heard: ["atlas"] });
});
