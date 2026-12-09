// fork (#125): the words and rules of the room router's page, with no screen: what the form sends and previews, what a card
// says in each state, what the room's menu offers and when, and when the faces glance. The page is tested in
// fork-router-ui.test.mts; the gateway side in server/fork-router-*.test.mts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  blankForm,
  cardLine,
  cardState,
  cardTitle,
  changedLines,
  draftOf,
  formOf,
  formReady,
  inputOf,
  isPicking,
  keysLink,
  keyStillApplies,
  pickProtocol,
  pickVendor,
  previewOf,
  removeText,
  responderOptions,
  startLines,
  type ProviderView,
  type RouterView,
} from "../src/lib/fork/router.ts";
import { withKey } from "../../shared/fork-router.mts";

const view = (over: Partial<RouterView> = {}): RouterView => ({
  status: "ready",
  provider: {
    kind: "builtin",
    label: "OpenRouter",
    model: "typesafe/jev-1.14",
    protocol: "systemone",
    vendor: "openrouter",
    url: "https://openrouter.ai/api/alpha/decisions",
    placement: { in: "header", name: "authorization", scheme: "Bearer" },
    keyHint: "sk-or-…7f2a",
    hasKey: true,
  },
  limit: 500,
  used: 412,
  pausedUntil: null,
  pauseReason: null,
  lastTest: { ms: 180, at: "2026-12-08T10:00:00.000Z" },
  rooms: [],
  ...over,
});

test("the card's title and line are the board's: the vendor and the model's version, then the key's hint and where it goes", () => {
  const provider = view().provider as ProviderView;
  assert.equal(cardTitle(provider), "OpenRouter · jev-1.14");
  assert.equal(cardLine(provider), "key sk-or-…7f2a · Authorization: Bearer");
  assert.equal(cardLine({ ...provider, hasKey: false, keyHint: null, placement: null }), "no key · this computer");
});

test("each state of the card says what is wrong in a sentence and offers the one thing that fixes it", () => {
  const ready = cardState(view());
  assert.deepEqual([ready.tone, ready.pill, ready.note, ready.fix], ["good", "Works · 180 ms", null, null]);
  const paused = cardState(view({ status: "paused", pausedUntil: "2026-12-08T21:40:00", pauseReason: "timeout" }));
  assert.equal(paused.tone, "warn");
  assert.match(paused.pill, /^Paused · back \d\d:\d\d$/);
  assert.equal(paused.note, "It didn't answer 3 times in a row (timeout). Rooms use their lead until then.");
  assert.equal(paused.fix?.label, "Try now");
  assert.equal(paused.count, "412 of 500 today");
  const limit = cardState(view({ status: "limit", used: 500 }));
  assert.deepEqual([limit.pill, limit.fix?.label], ["Limit reached", "Raise the limit"]);
  assert.equal(limit.note, "500 decisions today. Rooms use their lead until midnight.");
  const key = cardState(view({ status: "key-unreadable" }));
  assert.deepEqual([key.tone, key.pill, key.fix?.label], ["bad", "Needs the key again", "Paste key"]);
  assert.match(key.note!, /The saved key couldn't be opened on this computer/);
});

test("Remove names the rooms that use the router and says their lead answers again", () => {
  assert.deepEqual(removeText("OpenRouter · jev-1.14", [{ name: "infra" }, { name: "home" }]), {
    title: "Remove OpenRouter · jev-1.14?",
    body: "2 rooms use the router: #infra and #home. Their lead will answer again. The key is deleted.",
  });
  assert.match(
    removeText("x", [{ name: "infra" }]).body,
    /^1 room uses the router: #infra\. Its lead will answer again\./,
  );
  assert.match(removeText("x", [{ name: "a" }, { name: "b" }, { name: "c" }]).body, /#a, #b and #c/);
  assert.match(removeText("x", []).body, /^No room uses the router\./);
});

test("the form sends the three kinds as the gateway takes them, and the key only when one was typed", () => {
  const builtin = {
    ...blankForm("builtin"),
    vendor: "openrouter" as const,
    model: "google/gemini-decision-1",
    key: " sk-or-v1-secret ",
  };
  assert.deepEqual(inputOf(builtin), {
    provider: { kind: "builtin", vendor: "openrouter", model: "google/gemini-decision-1" },
    apiKey: "sk-or-v1-secret",
  });
  assert.equal(inputOf({ ...builtin, key: "" }).apiKey, undefined, "blank keeps the saved key");
  const custom = {
    ...blankForm("custom"),
    url: " https://decide.mycompany.dev/v1/systemone ",
    protocol: "gemini-decisions" as const,
    where: "header" as const,
    name: "x-api-key",
    scheme: "raw" as const,
    key: "k",
  };
  assert.deepEqual(draftOf(custom), {
    kind: "custom",
    url: "https://decide.mycompany.dev/v1/systemone",
    protocol: "gemini-decisions",
    model: "jev-latest",
    placement: { in: "header", name: "x-api-key", scheme: "raw" },
  });
  assert.deepEqual(
    (draftOf({ ...custom, scheme: "prefix", prefix: " Api-Key " }) as { placement: unknown }).placement,
    {
      in: "header",
      name: "x-api-key",
      scheme: "prefix",
      prefix: "Api-Key",
    },
  );
  assert.deepEqual((draftOf({ ...custom, where: "query", name: "key" }) as { placement: unknown }).placement, {
    in: "query",
    name: "key",
    scheme: "raw",
  });
  const local = { ...blankForm("local"), key: "should-never-go" };
  assert.deepEqual(inputOf(local), {
    provider: { kind: "local", url: "http://localhost:1234/v1/systemone", protocol: "systemone", model: "jev-latest" },
  });
});

test("a protocol brings its own model unless the person typed one; another card brings its first model", () => {
  const form = blankForm("custom");
  assert.equal(pickProtocol(form, "openai-decisions").model, "gpt-6-luna");
  assert.equal(pickProtocol({ ...form, model: "my-model" }, "gemini-decisions").model, "my-model");
  assert.equal(pickProtocol(form, "chat-json").model, "");
  const google = pickVendor(blankForm("builtin"), "gemini");
  assert.deepEqual([google.vendor, google.model], ["gemini", "gemini-decision-1"]);
});

test("Test and Save need what the kind needs, and a saved key stands in for a blank field", () => {
  assert.equal(formReady(blankForm("builtin"), false), false);
  assert.equal(formReady({ ...blankForm("builtin"), key: "k" }, false), true);
  assert.equal(formReady(blankForm("builtin"), true), true, "editing without retyping the key");
  assert.equal(formReady({ ...blankForm("local") }, false), true, "this computer needs no key");
  assert.equal(formReady({ ...blankForm("local"), url: "" }, false), false);
  const chat = { ...blankForm("local"), protocol: "chat-json" as const, model: "" };
  assert.equal(formReady(chat, false), false, "a chat model needs its name");
  assert.equal(
    formReady({ ...blankForm("custom"), url: "https://x.example.com/", key: "k", scheme: "prefix", prefix: "" }, false),
    false,
  );
});

test("the preview is the request as it will be sent, with the key by its hint only", () => {
  const form = {
    ...blankForm("custom"),
    url: "https://decide.mycompany.dev/v1/systemone",
    name: "x-api-key",
    scheme: "raw" as const,
    key: "sk-live-abcdefghijklmnop7f2a",
  };
  assert.deepEqual(previewOf(form, null), [
    "POST https://decide.mycompany.dev/v1/systemone",
    "x-api-key: sk-live-…7f2a",
    "content-type: application/json",
  ]);
  const builtin = { ...blankForm("builtin"), vendor: "openrouter" as const, key: "sk-or-v1-0000000000007f2a" };
  assert.deepEqual(previewOf(builtin, null), [
    "POST https://openrouter.ai/api/alpha/decisions",
    "authorization: Bearer sk-or-…7f2a",
    "content-type: application/json",
  ]);
  assert.ok(!previewOf(builtin, null).join("").includes("0000000000"));
  assert.deepEqual(previewOf(blankForm("local"), null), [
    "POST http://localhost:1234/v1/systemone",
    "(no key)",
    "content-type: application/json",
  ]);
  // A saved key's hint stands in until a new one is typed.
  assert.ok(
    previewOf({ ...builtin, key: "" }, view().provider as ProviderView)
      .join("\n")
      .includes("sk-or-…7f2a"),
  );
  // The same function builds the real request.
  assert.equal(
    withKey("https://a.example.com/x", "K", { in: "header", name: "x-api-key", scheme: "raw" }).headers["x-api-key"],
    "K",
  );
});

test("editing a saved provider opens its own form, key blank", () => {
  const saved = {
    ...(view().provider as ProviderView),
    kind: "custom" as const,
    vendor: null,
    label: "decide.mycompany.dev",
    url: "https://decide.mycompany.dev/v1/systemone",
    placement: { in: "header" as const, name: "x-api-key", scheme: "prefix" as const, prefix: "Api-Key" },
  };
  const form = formOf(saved);
  assert.deepEqual(
    [form.tab, form.url, form.name, form.scheme, form.prefix, form.key],
    ["custom", saved.url, "x-api-key", "prefix", "Api-Key", ""],
  );
  assert.equal(keysLink(blankForm("builtin"))?.label, "Open TypeSafe keys");
  assert.equal(keysLink(blankForm("custom")), null);
});

const ids = (options: { id: string }[]) => options.map((option) => option.id);

test("the room's menu offers the router only once a decision model is set up, and says when it is paused", () => {
  assert.deepEqual(ids(responderOptions({ leadName: "Atlas", router: null, current: "lead" })), [
    "lead",
    "everyone",
    "mentions",
  ]);
  assert.deepEqual(
    ids(responderOptions({ leadName: "Atlas", router: view({ provider: null, status: "none" }), current: "lead" })),
    ["lead", "everyone", "mentions"],
  );
  const ready = responderOptions({ leadName: "Atlas", router: view(), current: "router" });
  assert.deepEqual(ids(ready), ["lead", "router", "everyone", "mentions"]);
  assert.deepEqual(
    ready.slice(0, 2).map((o) => [o.title, o.sub]),
    [
      ["The lead answers", "Atlas, as today"],
      ["The router picks", "The bot that fits the message"],
    ],
  );
  const paused = responderOptions({ leadName: "Atlas", router: view({ status: "paused" }), current: "router" }).find(
    (o) => o.id === "router",
  )!;
  assert.equal(paused.sub, "Paused · Atlas (lead) answers for now");
  assert.equal(paused.warn, true);
  assert.match(
    responderOptions({ leadName: "Atlas", router: view({ status: "limit" }), current: "router" })[1]!.sub,
    /^Limit reached · Atlas \(lead\)/,
  );
  // A room that already uses it keeps the choice even if the page couldn't read the router.
  assert.deepEqual(ids(responderOptions({ leadName: "Atlas", router: null, current: "router" })), [
    "lead",
    "router",
    "everyone",
    "mentions",
  ]);
});

test("what each bot is good at starts from the room's lines, then the bot's role, and only edits are sent", () => {
  const members = [{ slug: "atlas" }, { slug: "dev" }];
  const start = startLines(members, { atlas: "Servers" }, { atlas: "Role A", dev: "Code, CI and deploys" });
  assert.deepEqual(start, { atlas: "Servers", dev: "Code, CI and deploys" });
  assert.equal(startLines(members, undefined, { dev: "x".repeat(300) }).dev.length, 160);
  assert.equal(changedLines(start, { ...start }), null);
  assert.deepEqual(changedLines(start, { ...start, dev: "Code and CI" }), { dev: "Code and CI" });
});

const turn = (over: object = {}) => ({
  status: "running",
  text: "Is the disk full again?",
  mentions: [],
  runs: [],
  ...over,
});

test("the faces glance only while a person's message that names nobody waits for the router", () => {
  const names = ["Atlas", "Dev"];
  assert.equal(isPicking({ responder: "router", turn: turn(), names }), true);
  assert.equal(isPicking({ responder: "lead", turn: turn(), names }), false, "a room not on the router");
  assert.equal(
    isPicking({ responder: "router", turn: turn({ runs: [{ slug: "dev" }] }), names }),
    false,
    "a member has started",
  );
  assert.equal(isPicking({ responder: "router", turn: turn({ status: "done" }), names }), false);
  assert.equal(
    isPicking({ responder: "router", turn: turn({ mentions: ["dev"] }), names }),
    false,
    "a mention wins before the router",
  );
  assert.equal(isPicking({ responder: "router", turn: turn({ text: "@Dev look" }), names }), false);
  assert.equal(isPicking({ responder: "router", turn: turn({ text: "hello @all" }), names }), false);
  assert.equal(isPicking({ responder: "router", turn: null, names }), false);
});

test("the router's stylesheet moves only behind no-preference, uses tokens, and has no spinner", () => {
  const css = readFileSync(fileURLToPath(new URL("../src/fork-router.css", import.meta.url)), "utf8");
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(stripped, /#[0-9a-fA-F]{3,8}\b/, "no hex colour");
  assert.doesNotMatch(stripped, /\brgba?\(|\bhsla?\(/, "no raw colour function");
  assert.doesNotMatch(stripped, /spin|rotate\(\s*360|infinite/i, "nothing that spins or loops");
  const outside = stripped.replace(/@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*\n\}\n?/, "");
  assert.doesNotMatch(outside, /@keyframes|animation\s*:|transition\s*:/, "every animation is inside no-preference");
  for (const name of ["glance", "perk", "rest", "shrug", "check"])
    assert.match(stripped, new RegExp(`@keyframes kin-router-${name}\\b`), name);
  assert.match(stripped, /kin-router-perk 180ms/);
  assert.match(stripped, /kin-router-glance 300ms/);
  assert.match(stripped, /kin-router-check 160ms/);
});

test("the saved key stands in, and shows in the preview, only where it was meant to go", () => {
  const saved = {
    ...(view().provider as ProviderView),
    kind: "custom" as const,
    vendor: null,
    label: "decide.mycompany.dev",
    url: "https://decide.mycompany.dev/v1/systemone",
    placement: { in: "header" as const, name: "x-api-key", scheme: "raw" as const },
  };
  const same = formOf(saved);
  assert.equal(keyStillApplies(saved, same), true);
  assert.equal(keyStillApplies(saved, { ...same, model: "another" }), true, "a model change moves nothing");
  assert.equal(
    keyStillApplies(saved, { ...same, url: "https://evil.example.net/v1/systemone" }),
    false,
    "another host",
  );
  assert.equal(
    keyStillApplies(saved, { ...same, url: "http://decide.mycompany.dev/v1/systemone" }),
    false,
    "another scheme",
  );
  assert.equal(
    keyStillApplies(saved, { ...same, where: "query", name: "key" }),
    false,
    "from a header into the address",
  );
  assert.equal(keyStillApplies(saved, { ...same, name: "x-other" }), false);
  assert.equal(keyStillApplies(saved, { ...same, scheme: "Bearer" }), false);
  assert.equal(keyStillApplies(saved, { ...same, tab: "builtin" }), false);
  assert.equal(keyStillApplies(null, same), false);
  assert.ok(previewOf(same, saved).join("\n").includes("sk-or-…7f2a"));
  const moved = { ...same, url: "https://evil.example.net/v1/systemone" };
  assert.ok(
    !previewOf(moved, saved).join("\n").includes("sk-or-…7f2a"),
    "the hint isn't shown beside an address it won't go to",
  );
  assert.match(previewOf(moved, saved).join("\n"), /\(the key goes here\)/);
  assert.equal(formReady(moved, keyStillApplies(saved, moved)), false, "Save waits for the key");
  assert.equal(
    keyStillApplies(view().provider as ProviderView, { ...blankForm("builtin"), vendor: "openrouter" }),
    true,
  );
  assert.equal(keyStillApplies(view().provider as ProviderView, { ...blankForm("builtin"), vendor: "openai" }), false);
});
