// Settings › Models: "Add account" from its button to a connected card, and what a card opens.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("add-account", (path) =>
  [
    `export { ProviderCards } from ${path("components/kinbot/ProviderCards.tsx")};`,
    `export { useApp } from ${path("store.ts")};`,
    `export { receive, resetProvidersForTest } from ${path("lib/kinbot/providers.ts")};`,
  ].join("\n"),
);
const { h, mod, click, typeInto, buttonNamed, flush } = env;
const { ProviderCards, useApp, receive, resetProvidersForTest } = mod as any;
after(() => env.close());

const provider = (patch: Record<string, unknown> = {}) => ({
  id: "claudeAgent",
  driver: "claudeAgent",
  name: "Claude",
  installed: true,
  version: "1",
  enabled: true,
  status: "ready",
  message: null,
  signedIn: true,
  account: { email: "first@example.invalid", label: "Max plan", type: null },
  canInstall: false,
  signIn: "t3",
  canSignOut: true,
  canAddAnother: true,
  canRemove: false,
  task: null,
  ...patch,
});
const out = { signedIn: false, account: null, status: "error", canSignOut: false, canAddAnother: false };
const codex = (patch = {}) => provider({ id: "codex", driver: "codex", name: "Codex", canAddAnother: false, ...patch });
const off = () => provider({ id: "cursor", driver: "cursor", name: "Grok Build", enabled: false, ...out });
const missing = () => provider({ id: "opencode", driver: "opencode", name: "OpenCode", installed: false, ...out });
const SECOND = "claudeAgent_kinbot-work";
const second = (patch = {}) => provider({ id: SECOND, name: "Work", ...out, canRemove: true, ...patch });
const task = (patch: Record<string, unknown> = {}) => ({
  kind: "sign-in",
  via: "t3",
  phase: "waiting",
  step: null,
  progress: null,
  interaction: { kind: "link", url: "https://claude.ai/oauth?x=1", acceptsCode: true, consent: false },
  message: null,
  startedAt: "2026-12-11T12:00:00.000Z",
  expiresAt: null,
  ...patch,
});

let gateway: any[];
let requests: string[];
let answers: Record<string, (body: any) => any>;
const realFetch = globalThis.fetch;
const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
beforeEach(() => {
  resetProvidersForTest();
  gateway = [codex(), off(), missing(), provider()];
  requests = [];
  answers = {};
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    if (method === "GET") return url === "/api/providers" ? json(200, { providers: gateway }) : json(404, {});
    requests.push(`${method} ${url}`);
    return (
      answers[`${method} ${url}`]?.(init.body ? JSON.parse(String(init.body)) : undefined) ??
      json(404, { error: "Not found" })
    );
  }) as typeof fetch;
  useApp.setState({ providers: [{ instanceId: "codex", models: [{ slug: "a", name: "Model A" }] }] });
});
afterEach(async () => {
  await env.unmount();
  globalThis.fetch = realFetch;
});

const settle = () => env.act(async () => void (await flush(), await flush()));
const open = async () => (await env.mount(h(ProviderCards)), await settle());
const dialog = () => document.querySelector<HTMLElement>("[data-bot-modal]");
const step = () => dialog()?.querySelector("[data-add-step]")?.getAttribute("data-add-step");
const cards = () =>
  [...document.querySelectorAll("[data-provider]:not([data-ghost])")].map((el) => el.getAttribute("data-provider"));
const pick = (id: string) => click(dialog()!.querySelector(`[data-pick="${id}"]`));
const add = () => click(document.querySelector("[data-add-account]"));
const says = (words: RegExp) => assert.match(dialog()?.textContent ?? "", words);
const card = (id: string) => click(document.querySelector(`[data-provider="${id}"] [data-open-account]`));
const event = (next: unknown) => env.act(async () => (receive(next), await flush()));

test("Add account opens a dialog with everything that can be connected, and the list behind stays as it was", async () => {
  await open();
  assert.deepEqual(cards(), ["claudeAgent", "codex"]);
  await add();
  assert.equal(step(), "pick");
  assert.deepEqual(
    [...dialog()!.querySelectorAll("[data-pick]")].map((el) => el.getAttribute("data-pick")),
    ["claudeAgent", "codex", "cursor", "opencode"],
  );
  says(/Claude.*Connected.*Codex.*Connected.*Grok Build.*Turn on.*OpenCode.*See how/);
  assert.deepEqual(cards(), ["claudeAgent", "codex"]);
});

test("another Claude: a name, its own sign-in, and its card", async () => {
  await open();
  await add();
  await pick("claudeAgent");
  assert.equal(step(), "have");
  says(/first@example\.invalid/);
  let sent: unknown;
  answers["POST /api/providers"] = (body) => ((sent = body), gateway.push(second()), json(201, { id: SECOND }));
  answers[`POST /api/providers/${SECOND}/sign-in`] = () => json(202, { task: task() });
  await typeInto(dialog()!.querySelector("input"), "Work");
  await click(buttonNamed("Continue", dialog()!));
  await settle();
  assert.deepEqual(sent, { driver: "claudeAgent", name: "Work" });
  assert.equal(step(), "flow");
  assert.ok(dialog()!.querySelector('a[href^="https://claude.ai"]'));
  assert.ok(!requests.includes("POST /api/providers/claudeAgent/sign-in"), "the first account is left alone");
  gateway = gateway.map((one) =>
    one.id === SECOND ? second({ signedIn: true, account: { email: "work@example.invalid" } }) : one,
  );
  await event({ type: "task", id: SECOND, task: task({ phase: "succeeded", interaction: null }) });
  await settle();
  says(/Connected! Your bots can use it now/);
  await click(buttonNamed("Done", dialog()!));
  assert.ok(!dialog());
  assert.deepEqual(cards(), ["claudeAgent", SECOND, "codex"]);
  assert.equal(document.querySelector("[data-new]")?.getAttribute("data-provider"), SECOND);
  assert.ok(!requests.some((one) => one.startsWith("DELETE")));
});

test("a name that is taken says so, and cancelling the sign-in leaves no account behind", async () => {
  await open();
  await add();
  await pick("claudeAgent");
  answers["POST /api/providers"] = () => json(409, { error: "x", code: "name-taken" });
  await typeInto(dialog()!.querySelector("input"), "Work");
  await click(buttonNamed("Continue", dialog()!));
  await settle();
  says(/already have an account with that name/);
  answers["POST /api/providers"] = () => (gateway.push(second()), json(201, { id: SECOND }));
  answers[`POST /api/providers/${SECOND}/sign-in`] = () => json(202, { task: task() });
  answers[`DELETE /api/providers/${SECOND}/sign-in`] = () => json(200, { task: task({ phase: "cancelled" }) });
  answers[`DELETE /api/providers/${SECOND}`] = () => (
    (gateway = gateway.filter((one) => one.id !== SECOND)),
    json(200, {})
  );
  await click(buttonNamed("Continue", dialog()!));
  await settle();
  await click(buttonNamed("Cancel", dialog()!));
  await settle();
  assert.ok(!dialog());
  assert.deepEqual(requests.slice(-2), [`DELETE /api/providers/${SECOND}/sign-in`, `DELETE /api/providers/${SECOND}`]);
  assert.deepEqual(cards(), ["claudeAgent", "codex"]);
});

for (const [how, leave] of [
  ["×", () => click(dialog()!.querySelector('[aria-label="Close"]'))],
  ["Back", () => click(dialog()!.querySelector('[aria-label="Back"]'))],
] as const)
  test(`leaving with ${how} while the account is being made leaves none behind`, async () => {
    await open();
    await add();
    await pick("claudeAgent");
    const made = Promise.withResolvers<unknown>();
    answers["POST /api/providers"] = () => made.promise;
    answers[`DELETE /api/providers/${SECOND}`] = () => (
      (gateway = gateway.filter((one) => one.id !== SECOND)),
      json(200, {})
    );
    await typeInto(dialog()!.querySelector("input"), "Work");
    await click(buttonNamed("Continue", dialog()!));
    await leave();
    assert.ok(!requests.some((one) => one.startsWith("DELETE")));
    gateway.push(second());
    made.resolve(json(201, { id: SECOND }));
    await settle();
    await settle();
    assert.deepEqual(requests, ["POST /api/providers", `DELETE /api/providers/${SECOND}`]);
    assert.equal(step(), how === "×" ? undefined : "pick");
    assert.deepEqual(cards(), ["claudeAgent", "codex"]);
  });

test("a click outside while a sign-in waits leaves it going", async () => {
  await open();
  await add();
  await pick("claudeAgent");
  answers["POST /api/providers"] = () => (gateway.push(second()), json(201, { id: SECOND }));
  answers[`POST /api/providers/${SECOND}/sign-in`] = () => json(202, { task: task() });
  await typeInto(dialog()!.querySelector("input"), "Work");
  await click(buttonNamed("Continue", dialog()!));
  await settle();
  await env.act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await flush();
  });
  assert.ok(!dialog());
  assert.ok(!requests.some((one) => one.startsWith("DELETE")));
  assert.ok(buttonNamed("Continue", document.querySelector(`[data-provider="${SECOND}"]`)!));
});

test("one that is off is turned on and signed in to; what can't be done here says how in T3 Code", async () => {
  await open();
  await add();
  answers["POST /api/providers/cursor/turn-on"] = () => {
    gateway = gateway.map((one) => (one.id === "cursor" ? { ...off(), enabled: true } : one));
    return json(200, {});
  };
  answers["POST /api/providers/cursor/sign-in"] = () => json(202, { task: task() });
  await pick("cursor");
  await settle();
  await settle();
  assert.equal(step(), "flow");
  says(/Sign in to Grok Build/);
  await click(buttonNamed("Cancel", dialog()!));
  await add();
  await pick("opencode");
  assert.equal(step(), "stuck");
  assert.ok(dialog()!.querySelector('[data-in-t3] a[href*="t3"]'));
  await click(dialog()!.querySelector('[aria-label="Back"]'));
  await pick("codex");
  says(/can’t add a second Codex account yet/);
});

test("the cards keep their order and don't leave when T3 lists them otherwise", async () => {
  await open();
  gateway = [missing(), provider(), codex({ installed: false, ...out })];
  await event({ type: "providers", providers: gateway });
  assert.deepEqual(cards(), ["claudeAgent", "codex"]);
});

test("with no account yet, the button is the way in", async () => {
  gateway = [missing(), off()];
  await open();
  assert.deepEqual(cards(), []);
  await add();
  assert.equal(step(), "pick");
});

test("a card opens its account: sign in again ends only when that sign-in does", async () => {
  await open();
  await card("codex");
  says(/Model A/);
  answers["POST /api/providers/codex/sign-in"] = () => json(202, { task: task() });
  await click(buttonNamed(/^Sign in again/, dialog()!));
  await settle();
  assert.ok(requests.includes("POST /api/providers/codex/sign-in"));
  assert.ok(dialog()!.querySelector('[data-flow="link"]'));
  answers["POST /api/providers/codex/sign-in"] = () => json(502, { error: "T3 isn't answering." });
  await event({
    type: "task",
    id: "codex",
    task: task({ phase: "failed", message: "The sign-in took too long and was stopped." }),
  });
  says(/Try again to get a new link/);
  await click(buttonNamed("Try again", dialog()!));
  await settle();
  assert.ok(!dialog()!.querySelector('[data-flow="connected"]'), "still signed in isn't signed in again");
  says(/T3 isn't answering/);
});

test("signing out asks first, and an account that isn't working says why", async () => {
  await open();
  await card("codex");
  await click(buttonNamed("Sign out", dialog()!));
  says(/Bots that use it stop/);
  assert.deepEqual(requests, []);
  answers["POST /api/providers/codex/sign-out"] = () => {
    gateway = gateway.map((one) => (one.id === "codex" ? codex(out) : one));
    return json(200, {});
  };
  await click(buttonNamed("Sign out", dialog()!.querySelector("[data-asking]")!));
  await settle();
  assert.match(dialog()!.querySelector("[data-why]")!.textContent!, /Nobody is signed in to Codex/);
  assert.ok(buttonNamed("Sign in", dialog()!));
});

test("an account added here can be taken out once it is signed out", async () => {
  gateway.push(second());
  await open();
  await card(SECOND);
  await click(buttonNamed("Remove this account", dialog()!));
  answers[`DELETE /api/providers/${SECOND}`] = () => (
    (gateway = gateway.filter((one) => one.id !== SECOND)),
    json(200, {})
  );
  await click(buttonNamed("Remove this account", dialog()!.querySelector("[data-asking]")!));
  await settle();
  assert.ok(!dialog());
  assert.deepEqual(cards(), ["claudeAgent", "codex"]);
});
