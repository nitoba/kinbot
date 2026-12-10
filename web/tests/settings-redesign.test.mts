// What the redesigned Settings pages add (issue #211): the accounts cards in Models, the level cards in Permissions and the
// "you" card in General. Everything else they hold is covered by the other settings tests.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("settings-redesign", (path) =>
  [
    `export { ModelsSection, PermissionsSection } from ${path("components/kinbot/SettingsBots.tsx")};`,
    `export { AccountSection } from ${path("components/kinbot/account/SettingsAccount.tsx")};`,
    `export { useAccount } from ${path("lib/kinbot/account/accountStore.ts")};`,
    `export { useApp } from ${path("store.ts")};`,
    `export { setProviders, resetProvidersForTest } from ${path("lib/kinbot/providers.ts")};`,
  ].join("\n"),
);
const { h, mod, click, flush } = env;
const { ModelsSection, PermissionsSection, AccountSection, useAccount, useApp, setProviders, resetProvidersForTest } =
  mod as any;
after(() => env.close());

const globals = globalThis as Record<string, any>;
const realFetch = globals.fetch;
let writes: string[];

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
  account: { email: "sample@example.com", label: "Max plan", type: null },
  canInstall: false,
  signIn: "cli",
  task: null,
  ...patch,
});
const signedOut = () => provider({ id: "codex", driver: "codex", name: "ChatGPT", signedIn: false, account: null });
const missing = () =>
  provider({
    id: "antigravity",
    driver: "antigravity",
    name: "Gemini",
    installed: false,
    signedIn: false,
    account: null,
    canInstall: true,
  });
const settings = { userName: "Maria", autoReview: true, rules: { alwaysAsk: [], allowWithoutAsking: [] } };

beforeEach(() => {
  resetProvidersForTest();
  writes = [];
  globals.fetch = (async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    if (method !== "GET") writes.push(`${method} ${url}`);
    return { ok: false, status: 404, json: async () => ({ error: "Not found" }) };
  }) as typeof fetch;
  useApp.setState({ connection: "open", offline: false, providers: [], bots: {}, settings });
});
afterEach(async () => {
  await env.unmount();
  globals.fetch = realFetch;
});

const settle = () => env.act(async () => void (await flush(), await flush()));
const ids = () => [...document.querySelectorAll("[data-provider]")].map((el) => el.getAttribute("data-provider"));

test("Models: accounts set up here are cards, and the rest wait behind Add account", async () => {
  setProviders([provider(), signedOut(), missing()], true);
  await env.mount(h(ModelsSection, { settings }));
  await settle();
  assert.deepEqual(ids(), ["claudeAgent", "codex"]);
  const card = document.querySelector('[data-provider="codex"]')!;
  assert.equal(card.getAttribute("data-status"), "needs-sign-in");
  assert.ok(card.querySelector('[aria-label="Sign in ChatGPT"]'), "a signed-out account offers the way back in");
  const add = document.querySelector<HTMLButtonElement>("[data-add-account]")!;
  assert.equal(add.getAttribute("aria-expanded"), "false");
  await click(add);
  assert.equal(add.getAttribute("aria-expanded"), "true");
  assert.deepEqual(ids(), ["claudeAgent", "codex", "antigravity"]);
});

test("Models: with no account set up, nothing is hidden behind a button", async () => {
  setProviders([missing()], true);
  await env.mount(h(ModelsSection, { settings }));
  await settle();
  assert.deepEqual(ids(), ["antigravity"]);
  assert.ok(!document.querySelector("[data-add-account]"));
});

test("Models: a sign-in that failed says why, on a signed-out account too", async () => {
  const task = { kind: "sign-in", via: "cli", phase: "failed", step: null, progress: null, interaction: null };
  setProviders(
    [
      {
        ...signedOut(),
        task: { ...task, message: "The code expired.", startedAt: "2026-12-09T00:00:00Z", expiresAt: null },
      },
    ],
    true,
  );
  await env.mount(h(ModelsSection, { settings }));
  await settle();
  const card = document.querySelector('[data-provider="codex"]')!;
  assert.match(card.querySelector("[data-account-line]")!.textContent!, /The code expired\./);
  assert.ok(card.querySelector('[aria-label="Try again ChatGPT"]'));
});

const line = (id: string) => document.querySelector(`[data-provider="${id}"] [data-account-line]`)!.textContent!;

test("Models: a connected account shows its plan and its email, so two of one provider can be told apart", async () => {
  const second = { email: "work@example.com", label: "Pro", type: null };
  setProviders([provider(), provider({ id: "claude-work", account: second })], true);
  await env.mount(h(ModelsSection, { settings }));
  await settle();
  assert.match(line("claudeAgent"), /Max plan.*sample@example\.com/);
  assert.match(line("claude-work"), /Pro.*work@example\.com/);
});

test("Permissions: the three levels are explained, the default is marked, and opening the page writes nothing", async () => {
  await env.mount(h(PermissionsSection, { settings }));
  await settle();
  const cards = [...document.querySelectorAll(".kin-level-card")];
  assert.deepEqual(
    cards.map((card) => card.getAttribute("data-level")),
    ["ask-first", "auto-review", "full-access"],
  );
  assert.deepEqual(
    cards.map((card) => card.hasAttribute("data-current")),
    [false, true, false],
  );
  assert.deepEqual(writes, []);
});

test("Permissions: with approvals off the default is Full access, and its card says what still holds", async () => {
  await env.mount(h(PermissionsSection, { settings: { ...settings, autoReview: false } }));
  await settle();
  const current = document.querySelector(".kin-level-card[data-current]")!;
  assert.equal(current.getAttribute("data-level"), "full-access");
  assert.match(current.textContent!, /except where a Never rule blocks/);
  assert.match(current.textContent!, /only an instruction/);
});

test("Your account: Change name puts the cursor in the name, and saves nothing by itself", async () => {
  // An install from before accounts: the name is the card it always was, now at the top of Your account (issue #240).
  useAccount.setState({
    state: {
      status: "none",
      signedIn: false,
      needs: null,
      known: null,
      person: null,
      canCreate: true,
      appPassword: false,
      insecure: false,
      retryAfterMs: 0,
    },
  });
  await env.mount(h(AccountSection, { settings }));
  await settle();
  await click(document.querySelector("[data-profile-edit]"));
  const field = document.querySelector<HTMLInputElement>('input[aria-label="Your name"]')!;
  assert.ok(document.activeElement === field, "the field has the focus");
  assert.equal(field.value, "Maria");
  assert.deepEqual(writes, []);
});
