// signed-out providers are shown with the button that fixes them (docs/design/ROUND-APP.md, R3), driven the way a
// person does it: Settings › Models' list, the sign-in dialog (link, code to paste, device code, install progress), the
// model picker's dimmed rows and "New bot" with no provider ready. The gateway is answered by the test's `fetch`; the
// gateway's own events are fed to the store the way the SSE would.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("providers-ui", (path) =>
  [
    `export { ProvidersList } from ${path("components/kinbot/ProvidersList.tsx")};`,
    `export { ProviderFlowDialog } from ${path("components/kinbot/ProviderFlow.tsx")};`,
    `export { ModelPicker } from ${path("components/ModelPicker.tsx")};`,
    `export { NewBot } from ${path("components/kinbot/NewBot.tsx")};`,
    `export { useApp, defaultModel, adoptProject } from ${path("store.ts")};`,
    `export { receive, resetProvidersForTest, setProviders, useProviders } from ${path("lib/kinbot/providers.ts")};`,
  ].join("\n"),
);
const { h, mod, click, typeInto, buttonNamed, flush } = env;
const {
  ProvidersList,
  ModelPicker,
  NewBot,
  useApp,
  defaultModel,
  adoptProject,
  receive,
  resetProvidersForTest,
  setProviders,
} = mod as any;
after(() => env.close());

const provider = (patch: Record<string, unknown>) => ({
  id: "codex",
  driver: "codex",
  name: "Codex",
  installed: true,
  version: "0.173.0",
  enabled: true,
  status: "ready",
  message: null,
  signedIn: true,
  account: { email: "sample@example.invalid", label: "ChatGPT Plus", type: "chatgpt" },
  canInstall: false,
  signIn: "cli",
  task: null,
  ...patch,
});
const task = (patch: Record<string, unknown>) => ({
  kind: "sign-in",
  via: "cli",
  phase: "waiting",
  step: null,
  progress: null,
  interaction: null,
  message: null,
  startedAt: "2026-12-06T12:00:00.000Z",
  expiresAt: null,
  ...patch,
});
const link = { kind: "link", url: "https://claude.ai/oauth/authorize?state=secret", acceptsCode: true, consent: false };

const claude = () =>
  provider({ id: "claudeAgent", driver: "claudeAgent", name: "Claude", signedIn: false, account: null });
const antigravity = () =>
  provider({
    id: "antigravity",
    driver: "antigravity",
    name: "Antigravity",
    installed: false,
    version: null,
    signedIn: false,
    account: null,
    canInstall: true,
    signIn: "t3",
  });
const cursor = () =>
  provider({
    id: "cursor",
    driver: "cursor",
    name: "Grok Build",
    enabled: false,
    installed: false,
    signedIn: false,
    account: null,
    signIn: "t3",
  });
const initial = () => [provider({}), claude(), antigravity(), cursor()];

// What the gateway holds, and every request the page made.
let gateway: any[];
let requests: { method: string; path: string; body: any }[];
let answers: Record<string, (body: any) => any>;
/** While set, the list can't be read. */
let listDown = false;
const realFetch = globalThis.fetch;

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
beforeEach(async () => {
  resetProvidersForTest();
  localStorage.clear();
  gateway = initial();
  requests = [];
  answers = {};
  listDown = false;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ method, path: String(url), body });
    if (method === "GET" && url === "/api/providers")
      return listDown ? json(502, { error: "T3 isn't answering." }) : json(200, { providers: gateway });
    const answer = answers[`${method} ${url}`];
    if (answer) return answer(body);
    return json(404, { error: "Not found" });
  }) as typeof fetch;
  useApp.setState({ providers: [], settings: {}, bots: {} });
});
afterEach(async () => {
  await env.unmount();
  globalThis.fetch = realFetch;
});

const rows = () => [...document.querySelectorAll<HTMLElement>("[data-provider]")];
const rowFor = (id: string) => document.querySelector<HTMLElement>(`[data-provider="${id}"]`)!;
const dialog = () => document.querySelector<HTMLElement>("[data-bot-modal]");
const text = (el: Element | null | undefined) => el?.textContent ?? "";
const gatewayEvent = (event: unknown) => env.act(async () => (receive(event), await flush()));

test("Settings › Models lists every provider with its state and the button that fixes it", async () => {
  await env.mount(h(ProvidersList));
  assert.deepEqual(
    rows().map((row) => row.getAttribute("data-provider")),
    ["codex", "claudeAgent", "antigravity", "cursor"],
    "signed-in, needs sign-in, not installed and off all show",
  );
  assert.match(text(rowFor("codex")), /Connected · sample@example\.invalid/);
  assert.match(text(rowFor("claudeAgent")), /Needs sign-in/);
  assert.ok(buttonNamed("Sign in", rowFor("claudeAgent")), "Sign in");
  assert.match(text(rowFor("antigravity")), /Not installed/);
  assert.ok(buttonNamed("Install", rowFor("antigravity")), "Install");
  assert.match(text(rowFor("cursor")), /Off/);
  assert.equal(rowFor("cursor").querySelectorAll("button").length, 0, "turned off in T3: no button");
  assert.equal(rowFor("codex").querySelectorAll("button").length, 0, "nothing to fix");
  assert.equal(rowFor("claudeAgent").getAttribute("data-status"), "needs-sign-in");
});

test("a list the gateway hasn't answered shows a placeholder, and a failed one says why with Try again", async () => {
  globalThis.fetch = (async () => json(502, { error: "T3 isn't answering." })) as unknown as typeof fetch;
  await env.mount(h(ProvidersList));
  assert.match(text(document.querySelector('[role="alert"]')), /T3 isn't answering/);
  gateway = initial();
  globalThis.fetch = (async () => json(200, { providers: gateway })) as unknown as typeof fetch;
  await click(buttonNamed("Try again"));
  assert.equal(rows().length, 4);
});

test("Sign in opens the flow: the link is a button that opens a new tab, with a field for the code", async () => {
  answers["POST /api/providers/claudeAgent/sign-in"] = () => json(202, { task: task({ interaction: link }) });
  await env.mount(h(ProvidersList));
  await click(buttonNamed("Sign in", rowFor("claudeAgent")));
  assert.ok(dialog(), "a dialog");
  assert.match(text(dialog()), /Sign in to Claude/);
  const open = dialog()!.querySelector<HTMLAnchorElement>("a[target=_blank]")!;
  assert.match(text(open), /Open sign-in page/);
  assert.equal(open.getAttribute("href"), link.url);
  assert.match(open.getAttribute("rel")!, /noopener/);
  assert.ok(dialog()!.querySelector('input[aria-label="Sign-in code"]'), "the field for the code");
  assert.ok(requests.some((r) => r.method === "POST" && r.path === "/api/providers/claudeAgent/sign-in"));
  assert.ok(!text(rowFor("claudeAgent")).includes("secret"), "the link's secret is never written as text");
  assert.match(text(rowFor("claudeAgent")), /Signing in…/, "the row follows the task behind the dialog");
});

test("a wrong code comes back on the same link; the right one ends in Connected, and the row follows", async () => {
  answers["POST /api/providers/claudeAgent/sign-in"] = () => json(202, { task: task({ interaction: link }) });
  answers["POST /api/providers/claudeAgent/sign-in/code"] = (body) =>
    body.code === "good"
      ? ((gateway[1] = {
          ...claude(),
          signedIn: true,
          account: { email: "me@example.invalid", label: "Claude Max", type: "max" },
        }),
        json(200, { task: task({ phase: "succeeded" }) }))
      : json(200, { task: task({ interaction: link, message: "That code wasn't accepted. Paste it again." }) });
  await env.mount(h(ProvidersList));
  await click(buttonNamed("Sign in", rowFor("claudeAgent")));
  const field = () => dialog()!.querySelector('input[aria-label="Sign-in code"]');
  await typeInto(field(), "nope");
  await click(buttonNamed("Continue", dialog()!));
  assert.deepEqual(requests.at(-1)!.body, { code: "nope" }, "the code goes to the gateway as typed");
  assert.match(text(dialog()!.querySelector('[role="alert"]')), /That code wasn't accepted/);
  assert.ok(dialog()!.querySelector("a[target=_blank]"), "the link stays");
  await typeInto(field(), "good");
  await click(buttonNamed("Continue", dialog()!));
  assert.match(text(dialog()), /Connected/);
  await gatewayEvent({ type: "providers", providers: gateway });
  assert.match(text(rowFor("claudeAgent")), /Connected · me@example\.invalid/);
  assert.equal(rowFor("claudeAgent").querySelectorAll("button").length, 0, "the button is gone");
  await click(buttonNamed("Done", dialog()!));
  assert.equal(dialog(), null, "Done closes it");
});

test("the stream's newer word on a task isn't overwritten by the older reply to the request that was out", async () => {
  answers["POST /api/providers/claudeAgent/sign-in"] = () => json(202, { task: task({ interaction: link }) });
  // The CLI re-prompts (the code was refused) and the stream says so before the reply to the code arrives.
  answers["POST /api/providers/claudeAgent/sign-in/code"] = () => {
    receive({
      type: "task",
      id: "claudeAgent",
      task: task({ interaction: link, message: "That code wasn't accepted again." }),
    });
    return json(200, { task: task({ phase: "running" }) });
  };
  await env.mount(h(ProvidersList));
  await click(buttonNamed("Sign in", rowFor("claudeAgent")));
  await typeInto(dialog()!.querySelector('input[aria-label="Sign-in code"]'), "nope");
  await click(buttonNamed("Continue", dialog()!));
  assert.match(
    text(dialog()!.querySelector('[role="alert"]')),
    /wasn't accepted again/,
    "the dialog is back on the link, with the reason",
  );
  assert.ok(dialog()!.querySelector('input[aria-label="Sign-in code"]'), "ready for another code");
});

test("Cancel stops the sign-in at the gateway and closes", async () => {
  answers["POST /api/providers/claudeAgent/sign-in"] = () => json(202, { task: task({ interaction: link }) });
  answers["DELETE /api/providers/claudeAgent/sign-in"] = () => json(200, { task: task({ phase: "cancelled" }) });
  await env.mount(h(ProvidersList));
  await click(buttonNamed("Sign in", rowFor("claudeAgent")));
  await click(buttonNamed("Cancel", dialog()!));
  assert.ok(requests.some((r) => r.method === "DELETE" && r.path === "/api/providers/claudeAgent/sign-in"));
  assert.equal(dialog(), null);
});

test("× stops a waiting sign-in too", async () => {
  answers["POST /api/providers/claudeAgent/sign-in"] = () => json(202, { task: task({ interaction: link }) });
  answers["DELETE /api/providers/claudeAgent/sign-in"] = () => json(200, { task: null });
  await env.mount(h(ProvidersList));
  await click(buttonNamed("Sign in", rowFor("claudeAgent")));
  await click(dialog()!.querySelector('button[aria-label="Close"]'));
  assert.ok(
    requests.some((r) => r.method === "DELETE"),
    "the CLI isn't left holding a port",
  );
  assert.equal(dialog(), null);
});

test("clicking outside the dialog or pressing Esc leaves a sign-in running: only Cancel and × stop it", async () => {
  answers["POST /api/providers/claudeAgent/sign-in"] = () => json(202, { task: task({ interaction: link }) });
  answers["DELETE /api/providers/claudeAgent/sign-in"] = () => json(200, { task: null });
  await env.mount(h(ProvidersList));
  await click(buttonNamed("Sign in", rowFor("claudeAgent")));
  // The person signed in on the other tab and clicks back on this window: the mousedown lands on the backdrop.
  await env.act(async () => {
    document
      .querySelector(".bot-modal-backdrop")!
      .dispatchEvent(new env.window.MouseEvent("mousedown", { bubbles: true }));
    await flush();
  });
  assert.ok(!dialog(), "the click closes the dialog");
  assert.ok(
    !requests.some((r) => r.method === "DELETE"),
    "and cancels nothing: the sign-in may be the one they finished",
  );
  assert.match(text(rowFor("claudeAgent")), /Signing in…/, "the row still follows it");
  await click(buttonNamed("Continue", rowFor("claudeAgent")));
  assert.match(text(dialog()), /Open sign-in page/, "Continue picks the same sign-in up");
  assert.equal(requests.filter((r) => r.method === "POST").length, 1, "without asking for another");
  await env.act(async () => {
    window.dispatchEvent(new env.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await flush();
  });
  assert.ok(!dialog(), "Esc closes it");
  assert.ok(!requests.some((r) => r.method === "DELETE"), "and cancels nothing either");
});

test("a device code is shown to be copied, with the page to open", async () => {
  answers["POST /api/providers/claudeAgent/sign-in"] = () =>
    json(202, {
      task: task({
        interaction: { kind: "device-code", url: "https://auth.example.invalid/device", userCode: "ABCD-1234" },
      }),
    });
  await env.mount(h(ProvidersList));
  await click(buttonNamed("Sign in", rowFor("claudeAgent")));
  assert.match(text(dialog()), /ABCD-1234/);
  assert.ok(buttonNamed(/Copy code/, dialog()!), "a copy button");
  assert.equal(
    dialog()!.querySelector("a[target=_blank]")!.getAttribute("href"),
    "https://auth.example.invalid/device",
  );
  assert.ok(!dialog()!.querySelector('input[aria-label="Sign-in code"]'), "nothing to paste: it finishes by itself");
});

test("a terminal's output and a credentials form are drawn too, and the form sends its values", async () => {
  answers["POST /api/providers/claudeAgent/sign-in"] = () =>
    json(202, { task: task({ interaction: { kind: "terminal", output: "Visit the page, then wait." } }) });
  await env.mount(h(ProvidersList));
  await click(buttonNamed("Sign in", rowFor("claudeAgent")));
  assert.match(text(dialog()!.querySelector("pre")), /Visit the page, then wait\./);
  await gatewayEvent({
    type: "task",
    id: "claudeAgent",
    task: task({ interaction: { kind: "credentials", fields: [{ name: "key", label: "API key", secret: true }] } }),
  });
  answers["POST /api/providers/claudeAgent/sign-in/code"] = () => json(200, { task: task({ phase: "running" }) });
  const input = dialog()!.querySelector<HTMLInputElement>("input[type=password]")!;
  assert.ok(input, "a secret field is a password field");
  await typeInto(input, "k-123");
  await click(buttonNamed("Sign in", dialog()!));
  assert.deepEqual(requests.at(-1)!.body, { values: { key: "k-123" } });
});

test("a secret field is not offered to a password manager as a saved login", async () => {
  answers["POST /api/providers/claudeAgent/sign-in"] = () =>
    json(202, {
      task: task({
        interaction: {
          kind: "credentials",
          fields: [
            { name: "user", label: "Account", secret: false },
            { name: "key", label: "API key", secret: true },
          ],
        },
      }),
    });
  await env.mount(h(ProvidersList));
  await click(buttonNamed("Sign in", rowFor("claudeAgent")));
  const secret = dialog()!.querySelector<HTMLInputElement>("input[type=password]")!;
  assert.equal(secret.getAttribute("autocomplete"), "new-password");
  const plain = dialog()!.querySelector<HTMLInputElement>("input[type=text]")!;
  assert.equal(plain.getAttribute("autocomplete"), "off");
});

test("a failed sign-in says why and offers Try again", async () => {
  answers["POST /api/providers/claudeAgent/sign-in"] = () =>
    json(202, { task: task({ phase: "failed", message: "The sign-in took too long and was stopped." }) });
  await env.mount(h(ProvidersList));
  await click(buttonNamed("Sign in", rowFor("claudeAgent")));
  assert.match(text(dialog()!.querySelector('[role="alert"]')), /took too long/);
  answers["POST /api/providers/claudeAgent/sign-in"] = () => json(202, { task: task({ interaction: link }) });
  await click(buttonNamed("Try again", dialog()!));
  assert.ok(dialog()!.querySelector("a[target=_blank]"), "a new try replaces the old ending");
});

test("a request the gateway refuses says what it said (not installed) and can be retried", async () => {
  answers["POST /api/providers/claudeAgent/sign-in"] = () =>
    json(409, { error: "Claude isn't installed on this machine.", code: "not-installed" });
  await env.mount(h(ProvidersList));
  await click(buttonNamed("Sign in", rowFor("claudeAgent")));
  assert.match(text(dialog()!.querySelector('[role="alert"]')), /isn't installed on this machine/);
  assert.ok(buttonNamed("Try again", dialog()!));
});

test("a list that was read before the install started doesn't hide it", async () => {
  answers["POST /api/providers/antigravity/install"] = () => {
    // The page's first read of the list lands after the task began (its snapshot has no task).
    setProviders(initial());
    return json(202, {
      task: task({
        kind: "install",
        via: "t3",
        phase: "running",
        step: "downloading",
        progress: { downloadedBytes: 10, totalBytes: 100 },
      }),
    });
  };
  await env.mount(h(ProvidersList));
  await click(buttonNamed("Install", rowFor("antigravity")));
  assert.match(text(dialog()), /Downloading…/);
  assert.match(text(rowFor("antigravity")), /Installing…/);
});

test("Install shows its progress, then offers the sign-in", async () => {
  answers["POST /api/providers/antigravity/install"] = () =>
    json(202, {
      task: task({
        kind: "install",
        via: "t3",
        phase: "running",
        step: "downloading",
        progress: { downloadedBytes: 40, totalBytes: 100 },
      }),
    });
  await env.mount(h(ProvidersList));
  await click(buttonNamed("Install", rowFor("antigravity")));
  assert.match(text(dialog()), /Install Antigravity/);
  const bar = dialog()!.querySelector('[role="progressbar"]')!;
  assert.equal(bar.getAttribute("aria-valuenow"), "40");
  assert.match(text(dialog()), /Downloading…/);
  const done = task({ kind: "install", via: "t3", phase: "succeeded" });
  gateway[2] = { ...antigravity(), installed: true, task: done };
  await gatewayEvent({ type: "task", id: "antigravity", task: done });
  await gatewayEvent({ type: "providers", providers: gateway });
  assert.match(text(dialog()), /Antigravity is installed/);
  answers["POST /api/providers/antigravity/sign-in"] = () =>
    json(202, {
      task: task({
        via: "t3",
        interaction: { kind: "link", url: "https://fixture.invalid/authorize", acceptsCode: false, consent: false },
      }),
    });
  await click(buttonNamed(/Sign in to Antigravity/, dialog()!));
  assert.ok(dialog()!.querySelector("a[target=_blank]"), "the sign-in link");
  assert.match(text(dialog()), /Waiting for you to finish in the other tab/);
});

test("T3's consent question is asked before the link is shown", async () => {
  answers["POST /api/providers/claudeAgent/sign-in"] = () =>
    json(202, { task: task({ interaction: { ...link, consent: true } }) });
  answers["POST /api/providers/claudeAgent/sign-in/code"] = () => json(200, { task: task({ interaction: link }) });
  await env.mount(h(ProvidersList));
  await click(buttonNamed("Sign in", rowFor("claudeAgent")));
  assert.ok(!dialog()!.querySelector("a[target=_blank]"), "no link before the yes");
  await click(buttonNamed("Continue", dialog()!));
  assert.deepEqual(requests.at(-1)!.body, { action: "accept" });
  assert.ok(dialog()!.querySelector("a[target=_blank]"));
});

// ---------- the model picker ----------

const models = (id: string, driver: string, name: string, slug: string) => ({
  instanceId: id,
  driver,
  displayName: name,
  enabled: true,
  status: "ready",
  models: [{ slug, name: `${name} model` }],
});

test("the model picker dims a provider that can't run, with 'Sign in to use', and offers only the ones that can", async () => {
  useApp.setState({
    providers: [models("codex", "codex", "Codex", "gpt5"), models("claudeAgent", "claudeAgent", "Claude", "opus")],
  });
  listDown = true;
  await env.mount(
    h(ModelPicker, { value: { instanceId: "codex", model: "gpt5", options: [] }, onChange: () => {}, title: "Model" }),
  );
  await click(document.querySelector(".model-trigger"));
  assert.deepEqual(
    [...document.querySelectorAll(".model-tab")].map((el) => el.textContent),
    ["All", "Favorites", "Codex", "Claude"],
    "before the gateway answers nothing is hidden",
  );
  listDown = false;
  await env.act(async () => (setProviders(initial()), await flush()));
  assert.deepEqual(
    [...document.querySelectorAll(".model-tab")].map((el) => el.textContent),
    ["All", "Favorites", "Codex"],
    "Claude can't run",
  );
  await click([...document.querySelectorAll<HTMLElement>(".model-tab")].find((el) => el.textContent === "All"));
  const locked = [...document.querySelectorAll<HTMLElement>("[data-locked]")];
  assert.deepEqual(
    locked.map((el) => el.getAttribute("data-locked")),
    ["claudeAgent", "antigravity"],
    "off isn't offered",
  );
  assert.ok(buttonNamed("Sign in to use", locked[0]), "Sign in to use");
  assert.ok(buttonNamed("Install to use", locked[1]), "Install to use");
  assert.ok(locked[0].querySelector(".opacity-55"), "the provider itself is dimmed");
  assert.ok(
    ![...document.querySelectorAll(".model-name")].some((el) => /Claude/.test(el.textContent!)),
    "its models can't be picked",
  );
});

test("Sign in to use opens the flow above the picker", async () => {
  useApp.setState({ providers: [models("codex", "codex", "Codex", "gpt5")] });
  answers["POST /api/providers/claudeAgent/sign-in"] = () => json(202, { task: task({ interaction: link }) });
  await env.mount(
    h(ModelPicker, { value: { instanceId: "codex", model: "gpt5", options: [] }, onChange: () => {}, title: "Model" }),
  );
  await click(document.querySelector(".model-trigger"));
  await env.act(async () => (setProviders(initial()), await flush()));
  await click([...document.querySelectorAll<HTMLElement>(".model-tab")].find((el) => el.textContent === "All"));
  await click(buttonNamed("Sign in to use"));
  assert.equal(document.querySelectorAll("[data-bot-modal]").length, 2, "the picker stays, the flow is above it");
  assert.match(text([...document.querySelectorAll("[data-bot-modal]")].at(-1)), /Sign in to Claude/);
});

// ---------- the default model ----------

test("a new bot never gets a model from a provider that can't run", async () => {
  const codex = models("codex", "codex", "Codex", "gpt-6.1-sol");
  const opus = models("claudeAgent", "claudeAgent", "Claude", "claude-opus-5-5");
  useApp.setState({ providers: [opus, codex], settings: {} });
  assert.equal(defaultModel().instanceId, "claudeAgent", "before the gateway says, the usual choice");
  await env.act(
    async () => (setProviders(initial().map((p: any) => (p.id === "codex" ? { ...p } : p))), await flush()),
  );
  assert.equal(defaultModel().instanceId, "codex", "Claude is signed out, so Codex");
  useApp.setState({ settings: { defaultModel: { instanceId: "claudeAgent", model: "claude-opus-5-5" } } });
  assert.equal(defaultModel().instanceId, "codex", "even the saved default is set aside while it can't run");
  useApp.setState({ settings: { defaultModel: { instanceId: "codex", model: "gpt-6.1-sol" } } });
  assert.equal(defaultModel().instanceId, "codex", "a saved default that can run stays");
  useApp.setState({ settings: {} });
  await env.act(
    async () => (setProviders([claude(), antigravity(), provider({ signedIn: false, account: null })]), await flush()),
  );
  assert.equal(defaultModel(), null, "nothing can run: no model, never the hard-coded one");
});

test("a new bot starts on Opus 5.6, and on 5.5 only where Claude doesn't list 5.6 yet", async () => {
  const claudeWith = (...slugs: string[]) => {
    const one = models("claudeAgent", "claudeAgent", "Claude", slugs[0]);
    return { ...one, models: slugs.map((slug) => ({ ...one.models[0], slug })) };
  };
  const codex = models("codex", "codex", "Codex", "gpt-6.1-sol");
  useApp.setState({ providers: [codex, claudeWith("claude-opus-5-5", "claude-opus-5-6")], settings: {} });
  assert.equal(defaultModel().model, "claude-opus-5-6");
  assert.deepEqual(defaultModel().options, [{ id: "effort", value: "medium" }]);
  useApp.setState({ providers: [codex, claudeWith("claude-opus-5-5")] });
  assert.equal(defaultModel().model, "claude-opus-5-5", "an older Claude keeps Claude, not another provider");
});

test("with no model in T3's list the hard-coded one only stands in for a provider that can run", async () => {
  useApp.setState({ providers: [], settings: {} });
  await env.act(async () => (setProviders([claude()]), await flush()));
  assert.equal(defaultModel(), null, "Claude is signed out");
  await env.act(
    async () => (setProviders([provider({ id: "claudeAgent", driver: "claudeAgent", name: "Claude" })]), await flush()),
  );
  assert.equal(defaultModel().instanceId, "claudeAgent");
});

// ---------- New bot ----------

test("New bot with no provider ready asks to sign in, keeps Create off, and fills the model once one is", async () => {
  useApp.setState({ providers: [], settings: {}, bots: {} });
  gateway = [claude(), antigravity()];
  await env.act(async () => (setProviders(gateway), await flush()));
  await env.mount(h(NewBot));
  await click(document.querySelector('.kin-new-bot [role="tab"][data-id="scratch"]')); // past the templates (#287)
  await typeInto(document.querySelector("#kin-new-bot-name"), "Atlas");
  await click(buttonNamed("Next"));
  const notice = document.querySelector('[role="group"][aria-label="No provider is ready"]')!;
  assert.ok(notice, "it says what to do");
  assert.ok(buttonNamed("Sign in", notice) && buttonNamed("Install", notice), "a button for each provider that could");
  const create = buttonNamed(/^Create/);
  assert.ok(create!.disabled, "no bot without a model");
  answers["POST /api/providers/claudeAgent/sign-in"] = () => json(202, { task: task({ interaction: link }) });
  await click(buttonNamed("Sign in", notice));
  assert.match(text([...document.querySelectorAll("[data-bot-modal]")].at(-1)), /Sign in to Claude/);
  // The sign-in ends: the gateway says so, and T3 lists Claude's models.
  await env.act(async () => {
    useApp.setState({ providers: [models("claudeAgent", "claudeAgent", "Claude", "claude-opus-5-5")] });
    setProviders([provider({ id: "claudeAgent", driver: "claudeAgent", name: "Claude" }), antigravity()]);
    await flush();
  });
  assert.ok(!document.querySelector('[role="group"][aria-label="No provider is ready"]'), "the notice is gone");
  assert.ok(!buttonNamed(/^Create/)!.disabled, "Create is on");
  assert.doesNotMatch(
    text(document.querySelector(".model-trigger")),
    /Choose a model/,
    "the picker shows the model that filled in",
  );
});

test("New bot opened before the gateway answers re-checks its untouched model when the list arrives", async () => {
  useApp.setState({
    providers: [
      models("claudeAgent", "claudeAgent", "Claude", "claude-opus-5-5"),
      models("codex", "codex", "Codex", "gpt-6.1-sol"),
    ],
    settings: {},
    bots: {},
  });
  assert.equal(defaultModel().instanceId, "claudeAgent", "nothing known yet: the usual choice");
  await env.mount(h(NewBot));
  await click(document.querySelector('.kin-new-bot [role="tab"][data-id="scratch"]')); // past the templates (#287)
  await typeInto(document.querySelector("#kin-new-bot-name"), "Atlas");
  await click(buttonNamed("Next"));
  // GET /api/providers answers: Claude is signed out.
  await env.act(async () => (setProviders(initial()), await flush()));
  answers["POST /api/bots"] = (body) =>
    json(200, { slug: "atlas", name: "Atlas", mainThreadId: "thread-1", model: body.model });
  answers["GET /api/bots"] = () => json(200, { bots: [] });
  await click(buttonNamed(/^Create/));
  const created = requests.find((r) => r.method === "POST" && r.path === "/api/bots");
  assert.equal(created?.body.model.instanceId, "codex", "the bot is created on the provider that runs");
});

// ---------- adopting a project ----------

test("a project is not adopted onto a model when no provider can run one, but keeps its own thread's model", async () => {
  useApp.setState({ providers: [], settings: {}, bots: {} });
  await env.act(async () => (setProviders([claude(), antigravity()]), await flush()));
  answers["POST /api/bots/adopt"] = () => json(200, { slug: "keeper", name: "Keeper", mainThreadId: "thread-1" });
  answers["GET /api/bots"] = () => json(200, { bots: [] });
  const input = { projectId: "project-1", name: "Keeper", shape: "sphere", color: "teal" };
  await assert.rejects(adoptProject({ ...input, threadId: null }), /Sign in/);
  assert.ok(
    !requests.some((r) => r.path === "/api/bots/adopt"),
    "nothing is sent for a new conversation with no model",
  );
  await adoptProject({ ...input, threadId: "thread-1" });
  const sent = requests.find((r) => r.path === "/api/bots/adopt")!;
  assert.equal(sent.body.model, null, "an existing thread already has its model");
});
