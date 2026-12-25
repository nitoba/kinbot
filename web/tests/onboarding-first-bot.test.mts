// The onboarding's first-bot step and the last step it leads to, driven the way a person does: the real page in happy-dom,
// the gateway answered by the test (docs/design/ROUND-APP.md, R6). `createBot` publishes the bot before it returns, so the step
// must not read "the bots are already here" while its own bot is being made; and a bot T3 gave no first chat is not described as
// waiting in one. Never `assert.equal` on a DOM node: a failing one prints the whole tree.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { applyOnboarding, parseAction, seedState, type OnboardingState } from "../../shared/onboarding.mts";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("onboarding-first-bot", (path) =>
  [
    `export { Onboarding } from ${path("components/kinbot/Onboarding.tsx")};`,
    `export { useApp } from ${path("store.ts")};`,
    `export { setProviders, resetProvidersForTest } from ${path("lib/kinbot/providers.ts")};`,
    `export { loadOnboarding, resetOnboardingForTest } from ${path("lib/kinbot/onboarding.ts")};`,
    `export { t3 } from ${path("lib/t3.ts")};`,
  ].join("\n"),
);
const { h, mod, click, typeInto, buttonNamed, flush } = env;
const { Onboarding, useApp, setProviders, resetProvidersForTest, loadOnboarding, resetOnboardingForTest } = mod as any;
const { t3 } = mod as any;
after(() => env.close());

const globals = globalThis as Record<string, any>;
const realFetch = globals.fetch;
const realMedia = env.window.matchMedia;
const json = (value: unknown, status = 200) => Response.json(value, { status });

const botOf = (slug: string, name: string, extra: Record<string, unknown> = {}) => ({
  slug,
  name,
  label: "",
  projectId: `p-${slug}`,
  mainThreadId: `${slug}-main`,
  color: "green",
  shape: "ball",
  hidden: false,
  primary: false,
  pinned: false,
  section: null,
  workspaceRoot: `/bots/${slug}`,
  ...extra,
});
const t3Providers = [
  {
    instanceId: "claudeAgent",
    driver: "claudeAgent",
    displayName: "Claude",
    models: [{ slug: "claude-opus-5-5", name: "Claude Opus 5.5", isDefault: true }],
  },
];
const signedIn = {
  id: "claudeAgent",
  driver: "claudeAgent",
  name: "Claude",
  installed: true,
  version: "1",
  enabled: true,
  status: "ready",
  message: null,
  signedIn: true,
  account: { email: "maria@example.com", label: null, type: null },
  canInstall: false,
  signIn: "cli",
  task: null,
};

let server: OnboardingState;
let posted: unknown[];
let bots: Record<string, any>;
let noConversation: boolean;
/** The access call waits here until the test lets it go, so what the page shows meanwhile can be read. */
let accessGate: Promise<void> | null;
let accessStatus: number;
/** The chats the page asked for, the answer they get and what holds it. */
let chats: string[];
let chatStatus: number;
let chatGate: Promise<void> | null;
let dispatched: any[];

const answer = async (path: string, init: RequestInit = {}) => {
  const method = init.method ?? "GET";
  const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
  if (path === "/api/onboarding" && method === "GET") return json({ state: server });
  if (path === "/api/onboarding" && method === "POST") {
    posted.push(body);
    const action = parseAction(body) as ReturnType<typeof parseAction> & { value: any };
    if ("error" in action) return json({ error: action.error }, 400);
    server = applyOnboarding(server, action.value, server.updatedAt + 10);
    return json({ state: server });
  }
  if (path === "/api/providers") return json({ providers: [signedIn] });
  if (path === "/api/bots" && method === "POST") {
    const slug = String(body.name).toLowerCase().replace(/\W+/g, "-");
    bots[slug] = botOf(slug, body.name, {
      primary: body.primary,
      mainThreadId: noConversation ? null : `${slug}-main`,
    });
    return json(bots[slug]);
  }
  if (path === "/api/bots") return json({ bots: Object.values(bots) });
  if (path === "/api/bot-identities") return json({ bots: [] });
  if (/^\/api\/bots\/[^/]+\/access$/.test(path) && method === "PUT") {
    await accessGate;
    return accessStatus === 200 ? json({ ok: true }) : json({ error: "The gateway is busy." }, accessStatus);
  }
  if (/^\/api\/bots\/[^/]+$/.test(path) && method === "PUT") return json({});
  if (/^\/api\/bots\/[^/]+\/chats$/.test(path) && method === "POST") {
    chats.push(path);
    await chatGate;
    if (chatStatus !== 200) return json({ error: "The gateway is busy." }, chatStatus);
    useApp.setState({ threads: { [body.threadId]: { id: body.threadId, projectId: "p-atlas", title: "New chat" } } });
    return json({ threadId: body.threadId });
  }
  return json({});
};

beforeEach(() => {
  resetOnboardingForTest();
  resetProvidersForTest();
  server = { ...seedState("new", 1), at: "bot", outcomes: { t3: "done", providers: "done" } };
  posted = [];
  bots = {};
  noConversation = false;
  accessGate = null;
  accessStatus = 200;
  chats = [];
  chatStatus = 200;
  chatGate = null;
  dispatched = [];
  t3.call = async () => ({});
  t3.dispatch = async (command: unknown) => (dispatched.push(command), { sequence: 1 });
  t3.stream = () => ({ cancel() {}, done: Promise.resolve(), live: () => false });
  globals.fetch = answer;
  env.window.matchMedia = ((query: string) => {
    const list = realMedia.call(env.window, query);
    return new Proxy(list, {
      get: (target, key) => {
        if (key === "matches") return query.includes("reduce");
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }) as typeof realMedia;
  useApp.setState({
    connection: "open",
    offline: false,
    providers: t3Providers,
    settings: { userName: "Maria", sections: [], theme: "system", autoReview: true, defaultModel: null },
    bots: {},
    historicalBots: {},
    threads: {},
    threadData: {},
    selected: null,
    toast: null,
  });
  setProviders([signedIn], true);
});
afterEach(async () => {
  await env.unmount();
  globals.fetch = realFetch;
  env.window.matchMedia = realMedia;
});

const text = (el: Element | null | undefined) => el?.textContent ?? "";
const title = () => text(document.querySelector(".kin-ob-title"));
const primary = () => document.querySelector<HTMLButtonElement>(".kin-ob-primary")!;
const settle = () => env.act(async () => void (await flush(), await flush(), await flush()));
const show = async () => {
  await env.act(async () => void (await loadOnboarding(), await flush()));
  await env.mount(h(Onboarding));
  await settle();
};
const passedOver = { op: "skip", step: "connect" };
const nameIt = (name: string) => typeInto(document.querySelector(".kin-ob-bot-form input"), name);

test("the form stays up while its own bot is being made: the bot is published before the step is done", async () => {
  await show();
  assert.equal(title(), "Meet your first bot");
  await nameIt("Atlas");
  let release!: () => void;
  accessGate = new Promise((resolve) => (release = resolve));
  await click(primary());
  await settle();
  // The bot is in the store now, and its access level is still on its way.
  assert.ok(useApp.getState().bots.atlas, "the bot is published");
  assert.ok(document.querySelector(".kin-ob-bot"), "the form is still on the page");
  assert.ok(!document.querySelector(".kin-ob-existing"), 'no "already here" card in the middle of making it');
  assert.doesNotMatch(text(document.body), /Your bots are already here/);
  assert.ok(
    primary().disabled || primary().getAttribute("aria-busy") === "true",
    "and the button is busy, not Continue",
  );
  assert.deepEqual(posted, [], "nothing is completed yet");
  await env.act(async () => (release(), await flush(), await flush()));
  await settle();
  // No other app here has a tool to bring, so "Connect your apps" is passed over.
  assert.deepEqual(posted, [{ op: "complete", step: "bot", botSlug: "atlas" }, passedOver]);
  assert.equal(title(), "Install the app");
});

test("when the access level can't be set the error shows in the form, and the crew isn't marked done", async () => {
  await show();
  await nameIt("Atlas");
  accessStatus = 500;
  await click(primary());
  await settle();
  assert.ok(document.querySelector(".kin-ob-bot"), "the form is still mounted to say it");
  assert.match(text(document.querySelector("[role=alert].kin-ob-error")), /Atlas is made, but its access isn't set/);
  assert.deepEqual(posted, [], "the step isn't completed, with or without a slug");
  assert.equal(title(), "Meet your first bot");
  // Trying again sets the access and moves on, with the one bot (no second one).
  accessStatus = 200;
  await click(primary());
  await settle();
  assert.deepEqual(posted, [{ op: "complete", step: "bot", botSlug: "atlas" }, passedOver]);
  assert.equal(Object.keys(bots).length, 1);
});

test("a person who already has bots is still offered to keep them, and Make another bot opens the form", async () => {
  bots = { robin: botOf("robin", "Robin", { primary: true }) };
  useApp.setState({ bots });
  await show();
  assert.match(text(document.body), /Your bots are already here/);
  assert.ok(!document.querySelector(".kin-ob-bot"));
  await click(buttonNamed("Make another bot"));
  assert.ok(document.querySelector(".kin-ob-bot"));
  assert.ok(!document.querySelector(".kin-ob-existing"));
});

test('Continue on the "already here" card completes the step with no slug', async () => {
  bots = { robin: botOf("robin", "Robin", { primary: true }) };
  useApp.setState({ bots });
  await show();
  await click(buttonNamed("Continue"));
  await settle();
  assert.deepEqual(posted, [{ op: "complete", step: "bot" }, passedOver]);
});

test("a bot T3 gave no conversation is said in a toast like the dialog does, and the last step still starts one", async () => {
  noConversation = true;
  await show();
  await nameIt("Atlas");
  await click(primary());
  await settle();
  assert.deepEqual(
    posted,
    [{ op: "complete", step: "bot", botSlug: "atlas" }, passedOver],
    "the bot exists, so the guide goes on",
  );
  assert.match(String(useApp.getState().toast), /Kinbot's engine didn't start its conversation/);
  // The last step, with this bot.
  server = { ...server, at: "ready", outcomes: { ...server.outcomes, bot: "done", app: "skipped", notify: "skipped" } };
  await env.unmount();
  resetOnboardingForTest();
  await show();
  assert.equal(title(), "What have you been putting off?");
  assert.doesNotMatch(text(document.body), /waiting in its first chat/);
  // Start makes a chat of its own, so a bot with no first chat can still begin with the answer.
  assert.ok(document.querySelector(".kin-ob-later-go"));
});

test("the last step names the bot that starts with the answer", async () => {
  bots = { atlas: botOf("atlas", "Atlas", { primary: true }) };
  useApp.setState({ bots });
  server = { ...server, at: "ready", botSlug: "atlas", outcomes: { t3: "done", providers: "done", bot: "done" } };
  await show();
  assert.match(text(document.querySelector(".kin-ob-lede")), /Tell Atlas\. It starts there, today\./);
  assert.match(text(document.querySelector(".kin-ob-later-note")), /Atlas opens a chat with it and gets started\./);
  assert.equal(text(primary()).trim(), "Skip");
});

test('"Not now" skips the first bot: nothing is made, and the guide goes on', async () => {
  await show();
  await click(buttonNamed("Not now"));
  await settle();
  assert.deepEqual(posted, [{ op: "skip", step: "bot" }, passedOver]);
  assert.deepEqual(Object.keys(bots), []);
  assert.equal(title(), "Install the app");
});

// ---------- the answer to "What have you been putting off?" (issue #287) ----------

const ready = async () => {
  bots = { atlas: botOf("atlas", "Atlas", { primary: true }) };
  useApp.setState({ bots });
  server = { ...server, at: "ready", botSlug: "atlas", outcomes: { t3: "done", providers: "done", bot: "done" } };
  await show();
};
const start = () => document.querySelector<HTMLButtonElement>(".kin-ob-later-go")!;
const typeAnswer = () => typeInto(document.querySelector(".kin-ob-later-box"), "Plan my week");
const finishes = () => posted.filter((action: any) => action.op === "finish").length;
const sent = () =>
  dispatched.filter((command) => /plan my week/i.test(JSON.stringify(command.message ?? command.text ?? "")));

test("Start makes the bot's first chat with the answer, sends it once and ends the guide; nothing goes before that", async () => {
  await ready();
  assert.deepEqual([chats, dispatched, posted], [[], [], []], "showing the page asks for nothing");
  await typeAnswer();
  let release!: () => void;
  chatGate = new Promise((resolve) => (release = resolve));
  const button = start();
  // Two presses in the same instant, as a double click lands before the page can redraw.
  await env.act(async () => (button.click(), button.click(), await flush()));
  assert.equal(chats.length, 1, "a double click makes one chat");
  assert.ok(
    document.querySelector<HTMLTextAreaElement>(".kin-ob-later-box")!.disabled,
    "the answer waits while it goes",
  );
  assert.ok(primary().disabled, "nor can Skip be pressed");
  assert.equal(finishes(), 0, "the guide isn't over before the chat exists");
  await env.act(async () => (release(), await flush(), await flush()));
  await settle();
  assert.equal(chats.length, 1);
  assert.equal(sent().length, 1, "the message is sent once");
  assert.equal(finishes(), 1);
});

test("an answer whose chat can't be made says why, sends nothing, and can be tried again", async () => {
  await ready();
  await typeAnswer();
  chatStatus = 503;
  await click(start());
  await settle();
  assert.match(String(useApp.getState().toast), /The gateway is busy/);
  assert.deepEqual(sent(), []);
  assert.equal(finishes(), 0);
  assert.equal(title(), "What have you been putting off?", "the person stays with the answer");
  assert.equal(document.querySelector<HTMLTextAreaElement>(".kin-ob-later-box")!.value, "Plan my week");
  assert.ok(!start().disabled && !primary().disabled);
  chatStatus = 200;
  await click(start());
  await settle();
  assert.equal(sent().length, 1);
  assert.equal(finishes(), 1);
});
