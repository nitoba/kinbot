// (#125) Settings › Room router, the room's menu and what each bot is good at, mounted for real and driven the way a
// person does it. The gateway is the test's `fetch`: it answers the router's routes (and the room's) from what the test says.
// No assertion compares a DOM element itself; they read text, attributes and counts.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("router-ui", (path) =>
  [
    `export { RouterSection } from ${path("components/kinbot/RouterSection.tsx")};`,
    `export { RoomRouterMenu } from ${path("components/kinbot/RoomRouterMenu.tsx")};`,
    `export { RoomGoodAt } from ${path("components/kinbot/RoomGoodAt.tsx")};`,
    `export { useApp } from ${path("store.ts")};`,
    `export { resetRouterStore } from ${path("lib/kinbot/routerStore.ts")};`,
    `export { usePickPhase } from ${path("lib/kinbot/routerMotion.ts")};`,
  ].join("\n"),
);
const { h, mod, click, typeInto, buttonNamed, flush } = env;
const { RouterSection, RoomRouterMenu, RoomGoodAt, useApp, resetRouterStore, usePickPhase } = mod as any;
after(() => env.close());

const realFetch = globalThis.fetch;
type Call = { method: string; path: string; body?: any };
let calls: Call[] = [];
let router: any;
/** What the gateway answers to a test or a save: set per test. */
let tested: any;
let rooms: { id: string; name: string }[];

const NONE = {
  status: "none",
  provider: null,
  limit: 500,
  used: 0,
  pausedUntil: null,
  pauseReason: null,
  lastTest: null,
  rooms: [],
};
const SAVED = {
  kind: "builtin",
  label: "OpenRouter",
  model: "typesafe/jev-1.14",
  protocol: "systemone",
  vendor: "openrouter",
  url: "https://openrouter.ai/api/alpha/decisions",
  placement: { in: "header", name: "authorization", scheme: "Bearer" },
  keyHint: "sk-or-…7f2a",
  hasKey: true,
};
const READY = {
  ...NONE,
  status: "ready",
  provider: SAVED,
  used: 12,
  lastTest: { ms: 180, at: "2026-12-08T10:00:00.000Z" },
};
const WORKS = { ok: true, ms: 210, summary: "A deploy question went to Dev; “thanks” got no reply" };
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeEach(() => {
  calls = [];
  router = { ...NONE };
  tested = WORKS;
  rooms = [];
  resetRouterStore();
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    const path = String(url).split("?")[0]!;
    calls.push({ method, path, body });
    if (path === "/api/router" && method === "GET") return json(200, router);
    if (path === "/api/router/test") return json(200, { result: tested });
    if (path === "/api/router" && method === "PUT") {
      if (!tested.ok) return json(200, { result: tested, saved: false, router });
      router = { ...READY, provider: { ...SAVED, model: body.provider.model ?? SAVED.model }, rooms };
      return json(200, { result: tested, saved: true, router });
    }
    if (path === "/api/router" && method === "PATCH") {
      router = { ...router, limit: body.limit };
      return json(200, router);
    }
    if (path === "/api/router/resume") {
      router = { ...router, status: "ready", pausedUntil: null, pauseReason: null };
      return json(200, router);
    }
    if (path === "/api/router" && method === "DELETE") {
      const removedFrom = router.rooms;
      router = { ...NONE };
      return json(200, { ...router, removedFrom });
    }
    const room = /^\/api\/rooms\/([^/]+)$/.exec(path);
    if (room && method === "PATCH")
      return json(200, {
        room: {
          id: room[1],
          name: "infra",
          description: "",
          guidance: "",
          section: null,
          pinned: false,
          createdAt: "",
          settings: {
            mode: "panel",
            defaultResponder: body.settings?.defaultResponder ?? "lead",
            lead: "atlas",
            model: "inherit",
            mentionPolicy: "anywhere",
            allowCrossMentions: true,
            maxWaves: 3,
            maxReplies: 10,
            memberTimeoutMin: 10,
            turnDeadlineMin: 20,
            notifications: true,
          },
          members: [],
          formerMembers: [],
          turns: [],
        },
      });
    return json(404, { error: "not part of this test" });
  }) as typeof fetch;
  useApp.setState({ connection: "open", bots: {}, threads: {}, rooms: {}, selectedRoom: null, roomView: null });
});
afterEach(async () => {
  await env.unmount();
  globalThis.fetch = realFetch;
  window.localStorage.clear();
});

const q = (selector: string, within: ParentNode = document) => within.querySelector<HTMLElement>(selector);
const text = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const section = async () => {
  await env.mount(h(RouterSection));
  await env.act(async () => flush());
};
const field = (label: string) => document.querySelector<HTMLInputElement>(`[aria-label="${label}"], #${label}`);
const byId = (id: string) => document.getElementById(id) as HTMLInputElement | null;

// ── first time and the card ───────────────────────────────────────────────────────────────────────────────────

test("the first time is one card that says it is optional, and one button", async () => {
  await section();
  const first = q("[data-router-first]")!;
  assert.match(text(first), /Smarter replies in rooms · optional/);
  assert.match(text(first), /Rooms work without this\. The lead answers when nobody is @mentioned\./);
  assert.match(text(first), /Bring a key from TypeSafe, OpenRouter, Google or OpenAI, or your own address/);
  assert.match(text(first), /It decides in a fraction of a second, before any bot starts/);
  assert.match(text(first), /Bots never see the key, and it only reads the room's last few messages/);
  assert.equal(first.querySelectorAll("button").length, 1);
  assert.equal(q('[data-setting="room-router.model"]')!.getAttribute("aria-label"), "Decision model");
  assert.equal(q('[data-setting="room-router.limit"]'), null, "no limit row until there is a model");
});

test("with a model the card says it works, has Test and Edit, and the page has the limit and where the key is kept", async () => {
  router = { ...READY };
  await section();
  const card = q("[data-router-card]")!;
  assert.match(text(card), /OpenRouter · jev-1\.14/);
  assert.match(text(card), /key sk-or-…7f2a · Authorization: Bearer/);
  assert.equal(card.getAttribute("data-state"), "ready");
  assert.match(text(q("[data-status-tone]", card)), /Works · 180 ms/);
  assert.deepEqual([...card.querySelectorAll("button")].map(text), ["Test", "Edit"]);
  assert.equal((q('[aria-label="Daily limit"]') as HTMLInputElement).value, "500");
  assert.match(
    text(q("[data-router-note]")),
    /The key is kept with Kinbot's secrets\. Bots never see it\. It reads the room's last few messages \(text only\)\./,
  );
  assert.ok(!document.body.textContent!.includes("sk-or-v1"), "never the key");
});

test("Test on the card runs the two sample messages with the saved key and says what it proved", async () => {
  router = { ...READY };
  await section();
  await click(buttonNamed("Test"));
  await env.act(async () => flush());
  const sent = calls.find((c) => c.path === "/api/router/test")!;
  assert.equal(sent.body.apiKey, undefined, "the key stays on the gateway");
  assert.deepEqual(sent.body.provider, { kind: "builtin", vendor: "openrouter", model: "typesafe/jev-1.14" });
  assert.match(text(q("[data-notice=good]")), /Works.*A deploy question went to Dev; “thanks” got no reply · 210 ms/);
});

// ── add: the three kinds ──────────────────────────────────────────────────────────────────────────────────────

test("built in: four cards, the model chips, the key, the request that will be sent, then Test and Save", async () => {
  await section();
  await click(buttonNamed("Add a decision model"));
  assert.equal(q("[role=tab][aria-selected=true]")!.textContent!.includes("Built in"), true);
  assert.deepEqual(
    [...document.querySelectorAll("[data-vendor]")].map((el) => text(el)),
    [
      "TypeSafeJev · the fastest",
      "OpenRouterJev and Gemini, one key",
      "Googlegemini-decision-1",
      "OpenAIDecisions API",
    ],
  );
  assert.ok(buttonNamed("Test")!.disabled, "no key yet");
  await click(q('[data-vendor="openrouter"]'));
  assert.deepEqual([...document.querySelectorAll("[role=radiogroup][aria-label=Model] button")].map(text), [
    "typesafe/jev-1.14",
    "google/gemini-decision-1",
  ]);
  await typeInto(byId("router-key"), "sk-or-v1-abcdefghijkl7f2a");
  assert.equal(
    text(q("[data-router-preview]")),
    "What Kinbot will sendPOST https://openrouter.ai/api/alpha/decisions authorization: Bearer sk-or-…7f2a content-type: application/json",
  );
  await click(buttonNamed("Test"));
  await env.act(async () => flush());
  assert.match(text(q("[data-notice=good]")), /Works/);
  assert.deepEqual(calls.find((c) => c.path === "/api/router/test")!.body, {
    provider: { kind: "builtin", vendor: "openrouter", model: "typesafe/jev-1.14" },
    apiKey: "sk-or-v1-abcdefghijkl7f2a",
  });
  await click(buttonNamed("Save"));
  await env.act(async () => flush());
  assert.equal(q("[data-router-form]"), null, "back to the card");
  assert.match(text(q("[data-router-card]")), /OpenRouter · jev-1\.14/);
});

test("custom: the address, what it speaks, the key and where it goes, with the preview following every choice", async () => {
  await section();
  await click(buttonNamed("Add a decision model"));
  await click(q("[role=tab]:nth-of-type(2)"));
  await typeInto(byId("router-address"), "https://decide.mycompany.dev/v1/systemone");
  assert.deepEqual([...document.querySelectorAll("[role=radiogroup][aria-label=Speaks] [role=radio]")].map(text), [
    "Jev (systemone)",
    "Gemini decisions",
    "OpenAI decisions",
    "Any chat model (JSON)",
  ]);
  await typeInto(byId("router-key"), "sk-live-abcdefghijklmn7f2a");
  const preview = () => text(q("[data-router-preview]")).replace("What Kinbot will send", "");
  assert.equal(
    preview(),
    "POST https://decide.mycompany.dev/v1/systemone authorization: Bearer sk-live-…7f2a content-type: application/json",
  );
  await typeInto(byId("router-key-name"), "x-api-key");
  await click(document.querySelector('[role=radiogroup][aria-label="Written as"] [role=radio]:nth-of-type(2)'));
  assert.equal(
    preview(),
    "POST https://decide.mycompany.dev/v1/systemone x-api-key: sk-live-…7f2a content-type: application/json",
  );
  await click(document.querySelector('[role=radiogroup][aria-label="Written as"] [role=radio]:nth-of-type(3)'));
  await typeInto(byId("router-prefix"), "Api-Key");
  assert.match(preview(), /x-api-key: Api-Key sk-live-…7f2a/);
  await click(document.querySelector('[role=radiogroup][aria-label="Key goes in"] [role=radio]:nth-of-type(2)'));
  assert.equal(byId("router-key-name")!.value, "key");
  assert.match(preview(), /^POST https:\/\/decide\.mycompany\.dev\/v1\/systemone\?key=sk-live-…7f2a/);
  assert.match(text(q("[data-router-form]")), /A key in the address can end up in logs/);
  await click(document.querySelector("[role=radiogroup][aria-label=Speaks] [role=radio]:nth-of-type(4)"));
  assert.ok(buttonNamed("Save")!.disabled, "a chat model needs its name");
  await typeInto(byId("router-model"), "llama3.1:8b");
  assert.equal(buttonNamed("Save")!.disabled, false);
  await click(buttonNamed("Test"));
  await env.act(async () => flush());
  assert.deepEqual(calls.find((c) => c.path === "/api/router/test")!.body.provider, {
    kind: "custom",
    url: "https://decide.mycompany.dev/v1/systemone",
    protocol: "chat-json",
    model: "llama3.1:8b",
    placement: { in: "query", name: "key", scheme: "raw" },
  });
});

test("on this computer: no key field, LM Studio's note, and the key never leaves in the request", async () => {
  await section();
  await click(buttonNamed("Add a decision model"));
  await click(q("[role=tab]:nth-of-type(3)"));
  assert.equal(byId("router-key"), null);
  assert.match(
    text(q("[data-router-form]")),
    /LM Studio speaks Jev's language\. Ollama and others work through “Any chat model \(JSON\)”\./,
  );
  assert.equal(byId("router-address")!.value, "http://localhost:1234/v1/systemone");
  assert.match(
    text(q("[data-router-preview]")),
    /POST http:\/\/localhost:1234\/v1\/systemone \(no key\) content-type: application\/json/,
  );
  await click(buttonNamed("Test"));
  await env.act(async () => flush());
  assert.deepEqual(calls.find((c) => c.path === "/api/router/test")!.body, {
    provider: { kind: "local", url: "http://localhost:1234/v1/systemone", protocol: "systemone", model: "jev-latest" },
  });
});

// ── what a test says ──────────────────────────────────────────────────────────────────────────────────────────

const RESULTS: [string, any, string, string, string][] = [
  [
    "wrong key",
    {
      ok: false,
      kind: "auth",
      title: "The key wasn't accepted",
      detail: "OpenRouter answered 401. Check the key, or make a new one.",
    },
    "bad",
    "The key wasn't accepted",
    "Open OpenRouter keys",
  ],
  [
    "too slow",
    {
      ok: false,
      kind: "timeout",
      title: "No answer within 1.5 s",
      detail: "Rooms would wait on it. Try a closer server or a smaller model.",
    },
    "warn",
    "No answer within 1.5 s",
    "",
  ],
  [
    "redirected",
    {
      ok: false,
      kind: "redirect",
      title: "The address redirected to another site",
      detail: "decide.mycompany.dev → login.mycompany.dev. The key is never sent after a redirect.",
      redirect: { from: "decide.mycompany.dev", to: "login.mycompany.dev" },
    },
    "bad",
    "The address redirected to another site",
    "Edit address",
  ],
  [
    "unexpected reply",
    {
      ok: false,
      kind: "bad-reply",
      title: "It answered, but not like Jev",
      detail: "Pick what this address speaks under “Speaks”, or use Any chat model (JSON).",
    },
    "warn",
    "It answered, but not like Jev",
    "",
  ],
  [
    "unreachable",
    {
      ok: false,
      kind: "unreachable",
      title: "Nothing answered at localhost:1234",
      detail: "Is LM Studio open with a decision model loaded?",
    },
    "warn",
    "Nothing answered at localhost:1234",
    "",
  ],
];
for (const [name, result, tone, title, action] of RESULTS) {
  test(`test · ${name}: ${tone === "bad" ? "red" : "amber"}, in the provider's words, saving nothing${action ? `, with "${action}"` : ""}`, async () => {
    tested = result;
    await section();
    await click(buttonNamed("Add a decision model"));
    await click(q('[data-vendor="openrouter"]'));
    await typeInto(byId("router-key"), "sk-or-v1-abcdefghijkl7f2a");
    await click(buttonNamed("Save"));
    await env.act(async () => flush());
    const notice = q(`[data-notice=${tone}]`)!;
    assert.equal(text(notice.querySelector(".font-semibold")), title);
    assert.match(text(notice), new RegExp(result.detail.slice(0, 30).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.ok(q("[data-router-form]"), "the form stays: nothing was saved");
    assert.equal(q("[data-router-card]"), null);
    if (action) assert.ok(buttonNamed(action), `${action} is offered`);
    else assert.equal(q("[data-test-result]")!.querySelectorAll("button").length, 0);
    await click(buttonNamed("Test again"));
    await env.act(async () => flush());
    assert.equal(calls.filter((c) => c.path === "/api/router/test").length, 1);
  });
}

test("editing a saved custom model: a new address asks for the key again instead of sending the saved one", async () => {
  router = {
    ...READY,
    provider: {
      ...SAVED,
      kind: "custom",
      vendor: null,
      label: "decide.mycompany.dev",
      url: "https://decide.mycompany.dev/v1/systemone",
      placement: { in: "header", name: "x-api-key", scheme: "raw" },
    },
  };
  await section();
  await click(buttonNamed("Edit"));
  assert.equal(buttonNamed("Save")!.disabled, false);
  await typeInto(byId("router-address"), "https://other.example.net/v1/systemone");
  assert.ok(buttonNamed("Save")!.disabled, "the key has to be pasted again");
  assert.equal(byId("router-key")!.placeholder, "Paste the key again: it goes somewhere new");
  assert.ok(!text(q("[data-router-preview]")).includes("sk-or-…7f2a"));
  await typeInto(byId("router-key"), "sk-live-abcdefghijklmn7f2a");
  assert.equal(buttonNamed("Save")!.disabled, false);
});

test("what only the person may confirm is marked trusted: the provider form and Remove", async () => {
  router = { ...READY, rooms: [{ id: "r1", name: "infra" }] };
  await section();
  await click(buttonNamed("Edit"));
  assert.ok(q("[data-router-form][data-kin-trusted]"));
  await click(buttonNamed("Remove"));
  assert.ok(q("[data-router-remove][data-kin-trusted]"));
});

test("the page says what leaves the computer, on a phone too", async () => {
  router = { ...READY };
  await section();
  assert.match(text(q("[data-router-note]")), /It reads the room's last few messages \(text only\)\./);
});

test("an edit makes the last result stale, and Cancel leaves the saved model as it was", async () => {
  router = { ...READY };
  await section();
  await click(buttonNamed("Edit"));
  assert.equal(byId("router-key")!.placeholder, "sk-or-…7f2a · paste a new one to replace it");
  assert.equal(buttonNamed("Save")!.disabled, false, "the saved key stands in for a blank field");
  await click(buttonNamed("Test again"));
  await env.act(async () => flush());
  assert.ok(q("[data-notice=good]"));
  await click(q("[role=radiogroup][aria-label=Model] button:nth-of-type(2)"));
  assert.equal(q("[data-notice=good]"), null, "stale");
  await click(buttonNamed("Cancel"));
  assert.match(text(q("[data-router-card]")), /OpenRouter · jev-1\.14/);
});

// ── the states of a saved model ───────────────────────────────────────────────────────────────────────────────

test("paused after failures: the time it is back, why, and Try now", async () => {
  router = { ...READY, status: "paused", used: 412, pausedUntil: "2026-12-08T21:40:00", pauseReason: "timeout" };
  await section();
  const card = q("[data-router-card]")!;
  assert.equal(card.getAttribute("data-state"), "paused");
  assert.match(text(card), /412 of 500 today/);
  assert.match(text(card), /Paused · back \d\d:\d\d/);
  assert.match(text(card), /It didn't answer 3 times in a row \(timeout\)\. Rooms use their lead until then\./);
  assert.deepEqual([...card.querySelectorAll("button")].map(text), ["Try now"]);
  await click(buttonNamed("Try now"));
  await env.act(async () => flush());
  assert.ok(calls.some((c) => c.path === "/api/router/resume" && c.method === "POST"));
  assert.equal(q("[data-router-card]")!.getAttribute("data-state"), "ready");
});

test("daily limit reached: says until midnight, and Raise the limit lands on the limit field", async () => {
  router = { ...READY, status: "limit", used: 500 };
  await section();
  const card = q("[data-router-card]")!;
  assert.match(text(card), /Limit reached/);
  assert.match(text(card), /500 decisions today\. Rooms use their lead until midnight\./);
  await click(buttonNamed("Raise the limit"));
  assert.equal(document.activeElement?.getAttribute("aria-label"), "Daily limit");
});

test("the limit saves on Enter, and a number out of range is refused where it is typed", async () => {
  router = { ...READY };
  await section();
  const limit = q('[aria-label="Daily limit"]') as HTMLInputElement;
  await typeInto(limit, "5");
  await env.act(async () => {
    limit.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await flush();
  });
  assert.match(text(q('[data-setting="room-router.limit"]')), /Between 10 and 100000/);
  assert.equal(calls.filter((c) => c.method === "PATCH").length, 0);
  await typeInto(limit, "800");
  await env.act(async () => {
    limit.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await flush();
  });
  assert.deepEqual(calls.find((c) => c.method === "PATCH")!.body, { limit: 800 });
});

test("a key that can't be opened: 'Needs the key again', and Paste key goes to the key field", async () => {
  router = { ...READY, status: "key-unreadable" };
  await section();
  const card = q("[data-router-card]")!;
  assert.match(text(card), /Needs the key again/);
  assert.match(text(card), /The saved key couldn't be opened on this computer\. Paste it again\./);
  await click(buttonNamed("Paste key"));
  assert.ok(q("[data-router-form]"));
  assert.equal(document.activeElement?.id, "router-key");
});

test("Remove asks first, names the rooms and what happens to them, and deletes only when told to", async () => {
  router = {
    ...READY,
    rooms: [
      { id: "r1", name: "infra" },
      { id: "r2", name: "home" },
    ],
  };
  await section();
  await click(buttonNamed("Edit"));
  await click(buttonNamed("Remove"));
  const ask = q("[data-router-remove]")!;
  assert.equal(text(ask.querySelector(".font-semibold")), "Remove OpenRouter · jev-1.14?");
  assert.match(
    text(ask),
    /2 rooms use the router: #infra and #home\. Their lead will answer again\. The key is deleted\./,
  );
  assert.equal(calls.filter((c) => c.method === "DELETE").length, 0);
  await click(buttonNamed("Keep it"));
  assert.equal(calls.filter((c) => c.method === "DELETE").length, 0);
  assert.ok(q("[data-router-form]"), "Keep it goes back to the form");
  await click(buttonNamed("Remove"));
  await click(buttonNamed("Remove", q("[data-router-remove]")!));
  await env.act(async () => flush());
  assert.equal(calls.filter((c) => c.method === "DELETE").length, 1);
  assert.ok(q("[data-router-first]"), "back to the first-time card");
});

test("the phone's card is a line of status and two wide buttons, with no note", async () => {
  router = { ...READY };
  await section();
  const line = q("[data-status-line]")!;
  assert.match(text(line), /Works · 180 ms/);
  assert.match(line.className, /md:hidden/);
  assert.doesNotMatch(
    q("[data-router-note]")!.className,
    /max-md:hidden/,
    "what leaves the computer is said on a phone too",
  );
  assert.match(q("[data-router-card] button")!.className, /max-md:h-11/, "44 px targets");
});

// ── the room ──────────────────────────────────────────────────────────────────────────────────────────────────

const roomWith = (responder: string) => ({
  id: "r1",
  members: [
    { slug: "atlas", name: "Atlas" },
    { slug: "dev", name: "Dev" },
  ],
  settings: { defaultResponder: responder, lead: "atlas" },
});
const openMenu = async (responder = "lead") => {
  await env.mount(h(RoomRouterMenu, { room: roomWith(responder) }));
  await env.act(async () => flush());
  await click(q("[data-router-pill]"));
  await env.act(async () => flush());
};
const items = () =>
  [...document.querySelectorAll("[role=menuitemradio]")].map((el) => [
    el.getAttribute("data-responder"),
    el.getAttribute("aria-checked"),
    text(el),
  ]);

test("the room's menu hides 'The router picks' until a model is set up", async () => {
  await openMenu();
  assert.deepEqual(
    items().map((item) => item[0]),
    ["lead", "everyone", "mentions"],
  );
  assert.equal(text(q("[role=menu] > div")), "When nobody is @mentioned");
});

test("with a model the menu has all four, the chosen one checked, and the pill says who answers", async () => {
  router = { ...READY };
  await openMenu("router");
  assert.deepEqual(items(), [
    ["lead", "false", "The lead answersAtlas, as today"],
    ["router", "true", "The router picksThe bot that fits the message"],
    ["everyone", "false", "Everyone answers"],
    ["mentions", "false", "Nobody, until called"],
  ]);
  assert.match(text(q("[data-router-pill]")), /Router picks/);
});

test("while the router is paused the room keeps its choice and says the lead answers for now", async () => {
  router = { ...READY, status: "paused", pausedUntil: "2026-12-08T21:40:00", pauseReason: "timeout" };
  await openMenu("router");
  assert.equal(items()[1]![2], "The router picksPaused · Atlas (lead) answers for now");
  assert.equal(items()[1]![1], "true", "still the room's choice");
});

test("choosing an answer saves it for the room and closes the menu", async () => {
  router = { ...READY };
  await openMenu("lead");
  await click(q('[data-responder="router"]'));
  await env.act(async () => flush());
  assert.deepEqual(calls.find((c) => c.method === "PATCH" && c.path === "/api/rooms/r1")!.body, {
    settings: { defaultResponder: "router" },
  });
  assert.equal(q("[role=menu]"), null);
});

test("what each bot is good at: a line per bot, edited by the person, with the rule said", async () => {
  const edits: [string, string][] = [];
  const bots = [
    { slug: "atlas", name: "Atlas", color: "green", shape: "sphere" },
    { slug: "dev", name: "Dev", color: "blue", shape: "sphere" },
  ];
  await env.mount(
    h(RoomGoodAt, {
      roomName: "infra",
      members: bots,
      lines: { atlas: "Servers, backups, home network", dev: "Code, CI and deploys" },
      onChange: (slug: string, line: string) => edits.push([slug, line]),
    }),
  );
  const card = q("[data-good-at]")!;
  assert.match(text(card), /#infra · who answers what/);
  assert.equal((field("What Atlas is good at") as HTMLInputElement).value, "Servers, backups, home network");
  assert.match(
    text(card),
    /Filled from each bot's role the first time; edit to sharpen\. The router reads these lines\. You write them; a bot can't\s*change its own\./,
  );
  await typeInto(field("What Dev is good at"), "Code and CI");
  assert.deepEqual(edits, [["dev", "Code and CI"]]);
  assert.equal((field("What Dev is good at") as HTMLInputElement).maxLength, 160);
});

// ── the motion's phases ───────────────────────────────────────────────────────────────────────────────────────

function Probe({ turn, responder = "router" }: { turn: any; responder?: string }) {
  const { phase, chosen } = usePickPhase({ responder, turn, names: ["Atlas", "Dev"] });
  return h("i", { "data-phase": phase ?? "", "data-chosen": chosen.join(",") });
}
const turn = (over: object = {}) => ({
  id: "t1",
  status: "running",
  text: "Is the disk full again?",
  mentions: [],
  runs: [],
  ...over,
});
const phase = () => q("[data-phase]")!.getAttribute("data-phase");

test("the faces glance while it decides, perk the chosen bot, and settle", async () => {
  await env.mount(h(Probe, { turn: turn() }));
  assert.equal(phase(), "picking");
  await env.render(h(Probe, { turn: turn({ runs: [{ slug: "dev" }] }) }));
  assert.equal(phase(), "chosen");
  assert.equal(q("[data-phase]")!.getAttribute("data-chosen"), "dev");
  await new Promise((resolve) => setTimeout(resolve, 700));
  await env.act(async () => flush());
  assert.equal(phase(), "", "back to rest once the perk is over");
});

test("a thanks that gets no reply is a shrug, then rest", async () => {
  await env.mount(h(Probe, { turn: turn({ text: "thanks!" }) }));
  assert.equal(phase(), "picking");
  await env.render(h(Probe, { turn: turn({ text: "thanks!", status: "done" }) }));
  assert.equal(phase(), "nobody");
  await new Promise((resolve) => setTimeout(resolve, 800));
  await env.act(async () => flush());
  assert.equal(phase(), "");
});

test("nothing moves in a room that isn't on the router, or when a mention named the bot", async () => {
  await env.mount(h(Probe, { turn: turn(), responder: "lead" }));
  assert.equal(phase(), "");
  await env.render(h(Probe, { turn: turn({ text: "@Dev look" }) }));
  assert.equal(phase(), "");
  await env.render(h(Probe, { turn: turn({ text: "@Dev look", runs: [{ slug: "dev" }] }) }));
  assert.equal(phase(), "");
});
