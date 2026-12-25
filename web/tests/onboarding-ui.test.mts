// The onboarding as a person meets it (docs/design/ROUND-APP.md, R6), through the real page in happy-dom: the guide's store
// (optimistic apply, the gateway's answer, another device's), the rail and its locks, each step's rules (Continue waits for an AI
// account, a T3 that doesn't answer says so in plain words, "Skip this step too"), Home's resume card and the last step's
// hand-off to the first bot. The gateway is the test's `fetch`, running the same reducer the real one does. Reduced motion is
// on, so a step swaps at once and no clock matters. Never `assert.equal` on a DOM node: a failing one prints the whole tree.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { applyOnboarding, parseAction, seedState, type OnboardingState } from "../../shared/onboarding.mts";
import { readFileSync } from "node:fs";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("onboarding-ui", (path) =>
  [
    `export { Onboarding } from ${path("components/kinbot/Onboarding.tsx")};`,
    `export { useCrew } from ${path("lib/kinbot/useCrew.ts")};`,
    `export { FinishSetup } from ${path("components/kinbot/FinishSetup.tsx")};`,
    `export { PhoneNudge } from ${path("components/kinbot/OnboardingPhone.tsx")};`,
    `export { useApp } from ${path("store.ts")};`,
    `export { useAccount, resetAccountForTest } from ${path("lib/kinbot/account/accountStore.ts")};`,
    `export { setProviders, resetProvidersForTest } from ${path("lib/kinbot/providers.ts")};`,
    `export { loadOnboarding, onboard, receiveOnboarding, resetOnboardingForTest, useOnboardingStore } from ${path("lib/kinbot/onboarding.ts")};`,
  ].join("\n"),
);
const { h, mod, click, typeInto, buttonNamed, flush } = env;
const { Onboarding, useCrew, FinishSetup, PhoneNudge, useApp, setProviders, resetProvidersForTest } = mod as any;
const { useAccount, resetAccountForTest } = mod as any;
const { loadOnboarding, onboard, receiveOnboarding, resetOnboardingForTest, useOnboardingStore } = mod as any;
after(() => env.close());

const globals = globalThis as Record<string, any>;
const realFetch = globals.fetch;
const realMedia = env.window.matchMedia;
let server: OnboardingState;
let posted: unknown[];
/** What the gateway finds in the other AI apps (issue #82), and what the guide asked it to import. */
let foundSources: unknown[];
let imports: any[];
/** How the sources route answers: a number is a failing status; `unavailable` is a profile of its own. */
let sourcesStatus: number;
let sourcesUnavailable: string | undefined;
let failPosts: boolean;
let clock: number;
/** What the gateway says the providers are. */
let gateway: unknown[];
/** Draw the page for a phone (the layout query matches). */
let phone: boolean;
/** The device is a phone (a coarse pointer): the phone step is the phone's own (issue #288). */
let coarse: boolean;
/** What the gateway knows about the phone, and the way in (Settings › Remote access). */
let phoneStatus: Record<string, unknown>;
let access: Record<string, unknown>;

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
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
  account: { email: "maria@example.com", label: null, type: null },
  canInstall: false,
  signIn: "cli",
  task: null,
  ...patch,
});
const signedOut = () => provider({ signedIn: false, account: null });

beforeEach(() => {
  resetAccountForTest();
  resetOnboardingForTest();
  resetProvidersForTest();
  server = seedState("new", 1);
  posted = [];
  foundSources = [];
  imports = [];
  sourcesStatus = 200;
  sourcesUnavailable = undefined;
  failPosts = false;
  clock = 1_000;
  gateway = [];
  phone = false;
  coarse = false;
  phoneStatus = { seen: false, installed: false, phones: 0, test: null };
  access = {
    password: { set: true, fromEnv: false },
    tailscale: { installed: true, enabled: true, url: "https://kinbot.tail.ts.net", serving: true },
    tunnel: { enabled: false, url: null, error: null, available: true },
    cloudflareAccess: null,
    landingOnly: false,
  };
  globals.fetch = (async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    if (url === "/api/onboarding" && method === "GET") return json(200, { state: server });
    if (url === "/api/onboarding" && method === "POST") {
      posted.push(JSON.parse(String(init.body)));
      if (failPosts) return json(500, { error: "The gateway is busy." });
      const action = parseAction(JSON.parse(String(init.body))) as ReturnType<typeof parseAction> & { value: any };
      if ("error" in action) return json(400, { error: action.error });
      server = applyOnboarding(server, action.value, (clock += 10));
      return json(200, { state: server });
    }
    if (url === "/api/providers") return json(200, { providers: gateway });
    if (url === "/api/access") return json(200, access);
    if (url === "/api/phone") return json(200, phoneStatus);
    if (url === "/api/phone/test" && method === "POST") {
      const asked = JSON.parse(String(init.body));
      posted.push({ phoneTest: asked });
      // As the gateway: a test still on its way isn't sent twice, unless "Send again" asks.
      const last = phoneStatus.test as { sentAt: number; arrivedAt: number | null } | null;
      const pending = !!last && last.arrivedAt === null && Date.now() - last.sentAt < 30_000;
      if (asked.again || !pending) phoneStatus = { ...phoneStatus, test: { sentAt: Date.now(), arrivedAt: null } };
      return json(200, { sent: 1, ...phoneStatus });
    }
    if (url === "/api/mcp/import/sources")
      return sourcesStatus === 200
        ? json(200, { sources: foundSources, ...(sourcesUnavailable ? { unavailable: sourcesUnavailable } : {}) })
        : json(sourcesStatus, {
            error: sourcesStatus === 403 ? "Import works on the computer where Kinbot runs." : "boom",
          });
    if (url === "/api/mcp/import" && method === "POST") {
      const items = JSON.parse(String(init.body)).items as { key: string }[];
      imports.push(items);
      return json(200, {
        results: items.map((item) => ({
          key: item.key,
          ok: true,
          name: item.key.split("|").at(-1),
          leftOut: [],
          enabled: true,
        })),
      });
    }
    if (url === "/api/executor/settings")
      return json(200, {
        source: "none",
        backend: "cloud",
        configured: false,
        organization: null,
        url: null,
        hasToken: false,
        tokenHint: null,
        tokensUrl: "https://app.executor.sh/account/tokens",
      });
    return json(404, { error: "Not found" });
  }) as typeof fetch;
  // Reduced motion: a step swaps at once.
  env.window.matchMedia = ((query: string) => {
    const list = realMedia.call(env.window, query);
    return new Proxy(list, {
      get: (target, key) => {
        if (key === "matches")
          return (
            query.includes("reduce") ||
            (phone && query.includes("max-width: 760px")) ||
            (coarse && query.includes("pointer: coarse"))
          );
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }) as typeof realMedia;
  // What the page asks about the device (lib/kinbot/activity.ts) reads the global one.
  globals.matchMedia = env.window.matchMedia;
  useApp.setState({ connection: "open", offline: false, providers: [], settings: { userName: "Maria" }, bots: {} });
});
afterEach(async () => {
  await env.unmount();
  globals.fetch = realFetch;
  env.window.matchMedia = realMedia;
  delete globals.matchMedia;
});

const text = (el: Element | null | undefined) => el?.textContent ?? "";
const title = () => text(document.querySelector(".kin-ob-title"));
const primary = () => document.querySelector<HTMLButtonElement>(".kin-ob-primary")!;
const railItem = (id: string) => document.querySelector<HTMLElement>(`.kin-ob-rail li[data-step="${id}"]`)!;
const stored = () => useOnboardingStore.getState().state as OnboardingState;
const settle = () => env.act(async () => void (await flush(), await flush()));
const open = async (patch: Partial<OnboardingState> = {}, list: unknown[] | null = null) => {
  server = { ...server, ...patch };
  if (list) {
    gateway = list;
    setProviders(list, true);
  }
  await env.act(async () => void (await loadOnboarding(), await flush()));
  await env.mount(h(Onboarding));
  await settle();
};

// ---------- the store ----------

test("an action applies at once, then the gateway's answer settles it", async () => {
  await env.act(async () => void (await loadOnboarding()));
  assert.equal(stored().at, "t3");
  let pending!: Promise<void>;
  await env.act(async () => {
    pending = onboard({ op: "complete", step: "t3" });
  });
  assert.equal(stored().at, "providers", "moved before the gateway answered");
  await env.act(async () => void (await pending));
  assert.equal(stored().updatedAt, server.updatedAt, "and then holds the gateway's own state");
  assert.deepEqual(posted, [{ op: "complete", step: "t3" }]);
});

test("a gateway that refuses an action puts the page back on what it holds, and says so", async () => {
  await env.act(async () => void (await loadOnboarding()));
  failPosts = true;
  await env.act(async () => void (await onboard({ op: "complete", step: "t3" })));
  assert.equal(stored().at, "t3");
  assert.equal(useOnboardingStore.getState().error, "The gateway is busy.");
});

test("what another device did arrives on the stream; an older state and a state mid-action are ignored", async () => {
  await env.act(async () => void (await loadOnboarding()));
  const other = applyOnboarding(server, { op: "complete", step: "t3" }, 5_000);
  await env.act(async () => receiveOnboarding(other));
  assert.equal(stored().at, "providers");
  await env.act(async () => receiveOnboarding({ ...server, updatedAt: 1 }));
  assert.equal(stored().at, "providers", "older than what the page knows");
  await env.act(async () => receiveOnboarding({ nope: true }));
  assert.equal(stored().at, "providers", "not a state");
});

test("a read sent before an action and answered after it doesn't move the page back", async () => {
  await env.act(async () => void (await loadOnboarding()));
  const old = server;
  const real = globals.fetch;
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  // The next read is held on the gateway's side with the state it had when it was sent.
  globals.fetch = (async (url: string, init: RequestInit = {}) => {
    if (url === "/api/onboarding" && (init.method ?? "GET") === "GET")
      return held.then(() => json(200, { state: old }));
    return real(url, init);
  }) as typeof fetch;
  let read!: Promise<void>;
  await env.act(async () => {
    read = loadOnboarding();
  });
  await env.act(async () => void (await onboard({ op: "complete", step: "t3" })));
  assert.equal(stored().at, "providers");
  await env.act(async () => (release(), await read));
  assert.equal(stored().at, "providers", "the late read is older than the answer to the action");
  assert.equal(stored().updatedAt, server.updatedAt);
});

test("a guide finished on another device while this one shows it is remembered, and a restart forgets it", async () => {
  await env.act(async () => void (await loadOnboarding()));
  await env.act(async () => receiveOnboarding(applyOnboarding(server, { op: "finish" }, 9_000)));
  assert.equal(useOnboardingStore.getState().elsewhere, true);
  await env.act(async () => receiveOnboarding(applyOnboarding(stored(), { op: "restart" }, 9_500)));
  assert.equal(useOnboardingStore.getState().elsewhere, false);
});

test("a gateway with no guide leaves the page loaded with no state", async () => {
  globals.fetch = (async () => json(404, { error: "Not found" })) as unknown as typeof fetch;
  await env.act(async () => void (await loadOnboarding()));
  assert.equal(useOnboardingStore.getState().loaded, true);
  assert.equal(useOnboardingStore.getState().state, null);
});

// ---------- the page ----------

test("the rail lists the five steps of the usual path and the page opens on the current one", async () => {
  await open({ at: "providers", outcomes: { t3: "done" } }, [provider()]);
  assert.equal(title(), "Connect an AI account");
  assert.deepEqual(
    [...document.querySelectorAll(".kin-ob-rail li")].map((li) => li.getAttribute("data-step")),
    ["providers", "bot", "app", "notify", "ready"],
  );
  assert.equal(railItem("providers").getAttribute("aria-current"), "step");
  assert.match(text(document.querySelector(".kin-ob-eyebrow")), /STEP 1 OF 5/);
  assert.ok(buttonNamed("Skip setup for now"));
});

test("with an account made, its step opens the rail as done and the others are counted after it (issue #240)", async () => {
  useAccount.setState({ state: { status: "ready", signedIn: true, person: { name: "Maria" } } });
  await open({ at: "providers", outcomes: { t3: "done" } }, [provider()]);
  assert.deepEqual(
    [...document.querySelectorAll(".kin-ob-rail li")].map((li) => li.getAttribute("data-step")),
    ["account", "providers", "bot", "app", "notify", "ready"],
  );
  assert.equal(railItem("account").getAttribute("data-status"), "done");
  assert.match(text(railItem("account")), /Create your access/);
  assert.equal(railItem("providers").getAttribute("aria-current"), "step");
  assert.equal(text(railItem("providers").querySelector(".kin-ob-dot")), "2");
  assert.match(text(document.querySelector(".kin-ob-eyebrow")), /STEP 2 OF 6/);
  assert.ok(!railItem("account").querySelector("button"), "it is not a place to go back to");
});

test("with a tool another app holds, Connect your apps is on the path", async () => {
  foundSources = foundTools();
  await open({ at: "providers", outcomes: { t3: "done" } }, [provider()]);
  assert.ok(railItem("connect"));
  assert.match(text(document.querySelector(".kin-ob-eyebrow")), /STEP 1 OF 6/);
});

test("Continue waits for one AI account, says so, and goes on once there is one", async () => {
  await open({ at: "providers", outcomes: { t3: "done" } }, [signedOut()]);
  assert.ok(primary().disabled, "nothing connected: Continue waits");
  assert.match(text(document.querySelector(".kin-ob-note")), /Connect one to continue/);
  assert.equal(railItem("bot").getAttribute("data-status"), "locked");
  assert.match(text(railItem("bot")), /Needs an AI account/);
  await env.act(async () => ((gateway = [provider()]), setProviders(gateway, true), await flush()));
  assert.ok(!primary().disabled);
  assert.match(text(document.querySelector(".kin-ob-note")), /1 connected/);
  await click(primary());
  await settle();
  assert.deepEqual(posted, [{ op: "complete", step: "providers" }]);
  assert.equal(title(), "Meet your first bot");
});

test("skipping the AI step locks the first bot, and the locked card leads back or skips it too", async () => {
  await open({ at: "providers", outcomes: { t3: "done" } }, [signedOut()]);
  await click(buttonNamed("Skip this step"));
  await settle();
  assert.deepEqual(posted, [{ op: "skip", step: "providers" }]);
  assert.equal(title(), "Meet your first bot");
  assert.match(text(document.body), /Needs an AI account/);
  assert.match(text(railItem("providers")), /Skipped · come back anytime/);
  assert.ok(primary().disabled);
  await click(buttonNamed("Connect an AI account"));
  await settle();
  assert.equal(title(), "Connect an AI account", "back to the step that fixes it");
  await click(buttonNamed("Skip this step"));
  await settle();
  await click(buttonNamed("Skip this step too"));
  await settle();
  assert.equal(title(), "Install the app", "with no tool to bring, the apps step is passed over");
  assert.match(text(railItem("bot")), /Skipped/);
});

const dialog = () => document.querySelector("[data-bot-modal]");

test("Escape closes the provider sign-in dialog opened from the guide", async () => {
  await open({ at: "providers", outcomes: { t3: "done" } }, [signedOut()]);
  await click(buttonNamed("Sign in", document.querySelector('[data-provider="claudeAgent"]')!));
  await settle();
  assert.ok(dialog(), "the dialog is open, in the guide");
  await env.act(async () => {
    const target = (document.activeElement ?? document.body) as HTMLElement;
    target.dispatchEvent(new env.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await flush();
  });
  assert.ok(!dialog(), "Escape reached the dialog's own listener and closed it");
  assert.equal(title(), "Connect an AI account", "and the guide stays where it was");
});

test("T3 not answering is said in plain words, with Try again and the restart command folded away", async () => {
  useApp.setState({ connection: "closed", offline: true });
  await open({}, []);
  assert.match(text(document.body), /Kinbot's engine isn't answering/);
  assert.ok(buttonNamed("Try again"));
  const details = document.querySelector<HTMLDetailsElement>(".kin-ob-details")!;
  assert.ok(details && !details.open, "the technical part is collapsed");
  assert.match(text(details), /t3 service restart/);
  assert.match(text(document.querySelector(".kin-ob-actions")), /Checking again in \d+ s/);
  assert.ok(primary().disabled);
  assert.equal(railItem("providers").getAttribute("data-status"), "locked");
  assert.match(text(railItem("providers")), /Needs Kinbot's engine/);
  assert.match(text(railItem("t3")), /Not answering/);
});

/** Every timer the code under test arms, and which of them it cleared. */
const watchTimers = () => {
  const armed: Array<{ handle: unknown; ms: number | undefined }> = [];
  const cleared = new Set<unknown>();
  const { setTimeout: set, clearTimeout: clear } = globals;
  globals.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) => {
    const handle = set(fn, ms, ...rest);
    armed.push({ handle, ms });
    return handle;
  }) as typeof setTimeout;
  globals.clearTimeout = ((handle: unknown) => (cleared.add(handle), clear(handle))) as typeof clearTimeout;
  return {
    armed,
    cleared,
    stop: () => Object.assign(globals, { setTimeout: set, clearTimeout: clear }),
  };
};

test("Try again's 1.2 s timer is cleared when the page goes away", async () => {
  useApp.setState({ connection: "closed", offline: true });
  await open({}, []);
  const timers = watchTimers();
  // "Try again" asks T3's sockets, which read `location`.
  Object.defineProperty(globals, "location", { configurable: true, value: env.window.location });
  try {
    await click(buttonNamed("Try again"));
    const mine = timers.armed.filter((timer) => timer.ms === 1_200);
    assert.equal(mine.length, 1, "Try again armed the timer");
    await env.unmount();
    assert.ok(timers.cleared.has(mine[0]!.handle), "and the page cleared it when it left");
  } finally {
    timers.stop();
    delete globals.location;
  }
});

test("a send that arrives after the crew's page is gone arms nothing", async () => {
  let send!: (event: { type: string }) => void;
  const Probe = () => {
    send = useCrew({ host: "idle", bots: [], bubble: { title: "Hi" } }).send;
    return null;
  };
  await env.mount(h(Probe));
  await env.unmount();
  const timers = watchTimers();
  try {
    send({ type: "click" });
    send({ type: "arrive" });
    assert.deepEqual(timers.armed, [], "no beat is left running for a page that isn't there");
  } finally {
    timers.stop();
  }
});

test("a T3 that answers is no step at all: the guide settles it and goes to the AI account", async () => {
  useApp.setState({ connection: "connecting", offline: false });
  await open({}, []);
  assert.match(text(document.body), /Connecting to Kinbot's engine|Let me find Kinbot's engine/);
  assert.ok(primary().disabled);
  await env.act(async () => (useApp.setState({ connection: "open" }), await flush()));
  await settle();
  assert.deepEqual(posted, [{ op: "complete", step: "t3" }]);
  assert.equal(title(), "Connect an AI account");
  assert.ok(!railItem("t3"));
});

test("a T3 that didn't answer and came back says so, and lets Continue through", async () => {
  useApp.setState({ connection: "closed", offline: true });
  await open({}, []);
  await env.act(async () => (useApp.setState({ connection: "open", offline: false }), await flush()));
  await settle();
  assert.deepEqual(posted, [], "the person saw it down: they press Continue themselves");
  assert.match(text(document.body), /Kinbot's engine is connected/);
  assert.ok(!primary().disabled);
  await click(primary());
  await settle();
  assert.equal(title(), "Connect an AI account");
});

test("Back goes to the step before on the path; a settled step can be reopened from the rail", async () => {
  await open({ at: "app", outcomes: { t3: "done", providers: "done", bot: "skipped" } }, [provider()]);
  await click(buttonNamed("Back"));
  await settle();
  assert.equal(title(), "Meet your first bot", "past the apps step, which isn't on this path");
  await click(railItem("providers").querySelector("button"));
  await settle();
  assert.equal(title(), "Connect an AI account");
  assert.ok(!buttonNamed("Back"), "the first step of the path has nothing before it");
});

test("Skip setup for now pauses the guide", async () => {
  await open({ at: "providers", outcomes: { t3: "done" } }, [provider()]);
  await click(buttonNamed("Skip setup for now"));
  await settle();
  assert.deepEqual(posted, [{ op: "pause" }]);
  assert.equal(stored().status, "paused");
});

const LONG = "Assistente da Maria Fernanda";
test("the stylesheet cuts the label and the tag with an ellipsis and keeps the footer on one row", () => {
  const css = readFileSync(new URL("../src/onboarding.css", import.meta.url), "utf8");
  const rule = (selector: string) =>
    css.match(new RegExp(`^${selector.replace(/[.[\]]/g, "\\$&")} \\{([^}]*)\\}`, "m"))?.[1] ?? "";
  for (const selector of [".kin-ob-label", ".kin-crew-tag"]) {
    assert.match(rule(selector), /text-overflow:\s*ellipsis/, selector);
    assert.match(rule(selector), /overflow:\s*hidden/, selector);
  }
  assert.match(rule(".kin-ob-label"), /white-space:\s*nowrap/);
  assert.doesNotMatch(rule(".kin-ob-footer"), /flex-wrap:\s*wrap/);
});

test("any step's primary label is the same: Create <name> on the first-bot step", async () => {
  await open({ at: "bot", outcomes: { t3: "done", providers: "done" } }, [provider()]);
  await typeInto(document.querySelector(".kin-ob-bot-form input"), LONG);
  assert.equal(primary().getAttribute("aria-label"), `Create ${LONG}`);
  assert.ok(primary().querySelector(".kin-ob-label"));
});

test("the earlier steps keep Back and Skip", async () => {
  await open({ at: "app", outcomes: { t3: "done", providers: "done", bot: "done" } }, [provider()]);
  assert.ok(buttonNamed("Back"));
  assert.ok(buttonNamed("Skip setup for now"));
  await env.unmount();
  phone = true;
  await open({ at: "providers", outcomes: { t3: "done" } }, [provider()]);
  assert.ok(buttonNamed("Skip"));
});

const line = (id: string) => text(document.querySelector(`[data-provider="${id}"] .truncate`));

test("the AI accounts step says what each provider that isn't connected uses, and keeps the rest of the row", async () => {
  const codex = provider({
    id: "codex",
    driver: "codex",
    name: "ChatGPT",
    signedIn: false,
    account: null,
    version: "0.9",
  });
  const gemini = provider({
    id: "antigravity",
    driver: "antigravity",
    name: "Gemini",
    installed: false,
    signedIn: false,
    account: null,
    version: null,
    canInstall: true,
  });
  const claudeOut = provider({ signedIn: false, account: null, version: null });
  await open({ at: "providers", outcomes: { t3: "done" } }, [provider(), codex, gemini]);
  assert.equal(line("claudeAgent"), "Version 1", "a connected row has no hint");
  assert.equal(line("codex"), "Uses Codex · ChatGPT Plus or Pro · Version 0.9");
  assert.equal(line("antigravity"), "Uses Antigravity · Not installed on this computer");
  await env.unmount();
  await open({ at: "providers", outcomes: { t3: "done" } }, [claudeOut]);
  assert.equal(line("claudeAgent"), "Claude Pro or Max");
});

// The T3 card is on the page only after Kinbot's engine didn't answer.
const backFromDown = async () => {
  useApp.setState({ connection: "closed", offline: true });
  await open({ at: "t3" }, [provider()]);
  await env.act(async () => (useApp.setState({ connection: "open", offline: false }), await flush()));
};

test("the T3 step says the version the gateway read, or nothing it doesn't know", async () => {
  await backFromDown();
  assert.match(text(document.querySelector('[data-t3="open"]')), /Kinbot talks to it on this computer\./);
  await env.unmount();
  useApp.setState({
    machines: [{ environmentId: "here", label: "Here", route: "local", t3Version: "0.0.27" }],
  });
  await backFromDown();
  assert.match(text(document.querySelector('[data-t3="open"]')), /Version 0\.0\.27 · running on this computer/);
  useApp.setState({ machines: null });
});

test("a step that arrives offline is dimmed out of reach, with the words from the board", async () => {
  Object.defineProperty(env.window.navigator, "onLine", { configurable: true, value: false });
  try {
    await open({ at: "providers", outcomes: { t3: "done" } }, [provider()]);
    env.window.dispatchEvent(new env.window.Event("offline"));
    await settle();
    assert.match(text(document.querySelector(".kin-ob-offline")), /You're offline/);
    assert.match(text(document.querySelector(".kin-ob-offline")), /keeps your progress/);
    assert.ok(document.querySelector(".kin-ob-col")!.hasAttribute("inert"));
  } finally {
    Object.defineProperty(env.window.navigator, "onLine", { configurable: true, value: true });
  }
});

// ---------- Home ----------

test("Home's card appears only while the guide is paused, counts what is left and resumes or dismisses it", async () => {
  server = { ...seedState("new", 1), outcomes: { t3: "done", providers: "done" }, at: "bot", status: "paused" };
  await env.act(async () => void (await loadOnboarding()));
  await env.mount(h(FinishSetup));
  const card = document.querySelector("[data-testid=finish-setup]")!;
  assert.ok(card);
  assert.match(text(card), /Finish setting up/);
  assert.match(text(card), /4 steps left/);
  await click(buttonNamed("Continue setup", card));
  await settle();
  assert.deepEqual(posted, [{ op: "resume" }]);
  assert.equal(stored().status, "active");
  assert.ok(
    !document.querySelector("[data-testid=finish-setup]"),
    "active again: the page takes over, the card is gone",
  );

  await env.act(async () => receiveOnboarding(applyOnboarding(stored(), { op: "pause" }, 9_000)));
  assert.ok(document.querySelector("[data-testid=finish-setup]"));
  await click(document.querySelector("[aria-label='Dismiss setup guide']"));
  await settle();
  assert.equal(stored().status, "done");
  assert.ok(!document.querySelector("[data-testid=finish-setup]"));
});

test("a finished guide shows no card", async () => {
  server = seedState("existing", 1);
  await env.act(async () => void (await loadOnboarding()));
  await env.mount(h(FinishSetup));
  assert.ok(!document.querySelector("[data-testid=finish-setup]"));
});

// ---------- Connect your apps (issue #82, part 2) ----------

const tool = (key: string, name: string, summary: string, extra: Record<string, unknown> = {}) => ({
  key,
  name,
  summary,
  transport: "stdio",
  variables: [],
  argSecrets: [],
  risks: [],
  fingerprint: `fp-${key}`,
  existing: null,
  ...extra,
});

const foundTools = () => [
  {
    id: "claude-code",
    label: "Claude Code",
    shown: "~/.claude.json",
    found: true,
    servers: [
      tool("claude-code||filesystem", "filesystem", "npx -y @modelcontextprotocol/server-filesystem ~/Docs"),
      tool("claude-code||brave-search", "brave-search", "npx y", {
        variables: [
          { name: "BRAVE_API_KEY", secret: true, value: null },
          { name: "NODE_OPTIONS", secret: false, value: "--require /tmp/x.js" },
        ],
        risks: ["NODE_OPTIONS changes how the program starts and can run code of its own."],
      }),
      tool("claude-code||context7", "context7", "https://x", { existing: "same" }),
    ],
  },
  {
    id: "codex",
    label: "Codex",
    shown: "~/.codex/config.toml",
    found: true,
    servers: [tool("codex|postgres", "postgres", "uvx p")],
  },
];

test("after the first bot comes an optional step that offers the tools the other apps hold, none ticked, each one showing what it runs", async () => {
  foundSources = foundTools();
  await open({ at: "connect", outcomes: { t3: "done", providers: "done", bot: "done" } }, [provider()]);
  assert.equal(title(), "Connect your apps");
  assert.match(text(document.querySelector(".kin-ob-eyebrow")), /OPTIONAL · STEP 4 OF 7/);
  assert.match(text(document.querySelector("[data-connect=found]")), /Found 3 tools in Claude Code and Codex/);
  const rows = [...document.querySelectorAll("[data-found-server]")];
  assert.deepEqual(
    rows.map((row) => row.getAttribute("data-found-server")),
    ["claude-code||filesystem", "claude-code||brave-search", "codex|postgres"],
    "what is already added is not offered",
  );
  assert.match(text(rows[1]), /brave-search\s*Claude Code · 1 key stays behind/);
  // Nothing is ticked: what runs on this computer is chosen after looking at it.
  const boxes = [...document.querySelectorAll<HTMLInputElement>("[data-found-server] input[type=checkbox]")];
  assert.equal(boxes.length, 3);
  assert.deepEqual(
    boxes.map((box) => box.checked),
    [false, false, false],
  );
  assert.equal(primary().getAttribute("aria-label"), "Continue", "nothing selected: the button doesn't import");
  assert.match(text(document.querySelector("[data-runs-line]")), /These run on your computer when a bot uses them\./);
  // Each one opens to show everything it runs: the whole command, every plain variable, the risky ones marked.
  const brave = rows[1]!;
  const details = brave.querySelector("details[data-what-it-runs]")!;
  assert.ok(details, "an expandable section with what it runs");
  assert.match(text(details.querySelector("[data-command]")), /npx y/);
  assert.match(text(details.querySelector("[data-variable=NODE_OPTIONS]")), /NODE_OPTIONS\s*--require \/tmp\/x\.js/);
  assert.equal(details.querySelector("[data-variable=NODE_OPTIONS]")!.getAttribute("data-risky"), "true");
  assert.match(text(details.querySelector("[data-variable=BRAVE_API_KEY]")), /•{8} \(a key, not shown\)/);
  assert.match(text(details.querySelector("[data-risk]")), /NODE_OPTIONS changes how the program starts/);
  assert.match(
    text(document.querySelector("[data-connect=executor]")),
    /Gmail, Calendar, Slack and more\s*Through Executor\. Takes a token you create once\./,
  );
  assert.ok(buttonNamed("Skip this step"));
});

test("Import and continue imports only what was ticked, with the fingerprint of what was shown, without copying any key, then moves on", async () => {
  foundSources = foundTools();
  await open({ at: "connect", outcomes: { t3: "done", providers: "done", bot: "done" } }, [provider()]);
  await click(document.querySelector("[aria-label='Import filesystem']"));
  assert.equal(primary().getAttribute("aria-label"), "Import 1 and continue");
  await click(document.querySelector("[aria-label='Import brave-search']"));
  assert.equal(primary().getAttribute("aria-label"), "Import 2 and continue", "the button says how many");
  await click(primary());
  await settle();
  assert.deepEqual(
    imports,
    [
      [
        { key: "claude-code||filesystem", fingerprint: "fp-claude-code||filesystem" },
        { key: "claude-code||brave-search", fingerprint: "fp-claude-code||brave-search" },
      ],
    ],
    "no key was asked to be copied, and postgres was never ticked",
  );
  assert.deepEqual(posted, [{ op: "complete", step: "connect" }]);
  assert.equal(title(), "Install the app");
  assert.match(text(railItem("connect")), /Tools added/);
});

test("Skip this step skips it and imports nothing, and a machine with nothing to import just says so", async () => {
  foundSources = foundTools();
  await open({ at: "connect", outcomes: { t3: "done", providers: "done", bot: "done" } }, [provider()]);
  await click(buttonNamed("Skip this step"));
  await settle();
  assert.deepEqual(posted, [{ op: "skip", step: "connect" }]);
  assert.deepEqual(imports, []);
  assert.equal(title(), "Install the app");
  assert.match(text(railItem("connect")), /Skipped · connect anytime/);
});

test("with nothing to import the step says so and Continue just moves on", async () => {
  await open({ at: "connect", outcomes: { t3: "done", providers: "done", bot: "done" } }, [provider()]);
  assert.match(text(document.querySelector("[data-connect=none]")), /Nothing to import yet/);
  assert.equal(primary().getAttribute("aria-label"), "Continue");
  await click(primary());
  await settle();
  assert.deepEqual(posted, [{ op: "skip", step: "connect" }]);
  assert.deepEqual(imports, []);
});

test("a search that failed says so and offers Try again; it is never 'Nothing to import yet'", async () => {
  sourcesStatus = 500;
  await open({ at: "connect", outcomes: { t3: "done", providers: "done", bot: "done" } }, [provider()]);
  const failed = document.querySelector("[data-connect=failed]")!;
  assert.ok(failed, "the failure has its own state");
  assert.match(text(failed), /The search for your other tools failed\./);
  assert.ok(!document.querySelector("[data-connect=none]"));
  assert.ok(!text(document.body).includes("Nothing to import yet"));
  assert.equal(primary().getAttribute("aria-label"), "Continue", "it is never in the way");
  sourcesStatus = 200;
  foundSources = foundTools();
  await click(buttonNamed("Try again"));
  await settle();
  assert.ok(document.querySelector("[data-connect=found]"), "the second try finds the tools");
});

test("on a phone the step says Import works on the computer where Kinbot runs, not that the search failed", async () => {
  sourcesStatus = 403;
  foundSources = foundTools();
  await open({ at: "connect", outcomes: { t3: "done", providers: "done", bot: "done" } }, [provider()]);
  assert.match(
    text(document.querySelector("[data-connect=unavailable]")),
    /Import works on the computer where Kinbot runs/,
  );
  assert.ok(!document.querySelector("[data-connect=failed]"), "not a failed search");
  assert.ok(!document.querySelector("[data-found-server]"));
  assert.equal(primary().getAttribute("aria-label"), "Continue");
});

test("a profile of its own says Import isn't available there, and offers nothing to tick", async () => {
  sourcesUnavailable = "This profile is separate from your other apps, so there is nothing to import here.";
  foundSources = foundTools();
  await open({ at: "connect", outcomes: { t3: "done", providers: "done", bot: "done" } }, [provider()]);
  assert.match(text(document.querySelector("[data-connect=unavailable]")), /separate from your other apps/);
  assert.ok(!document.querySelector("[data-found-server]"));
  assert.equal(primary().getAttribute("aria-label"), "Continue");
});

test("Set up opens Executor's token form in the step, with the Cloud button and the paste field", async () => {
  await open({ at: "connect", outcomes: { t3: "done", providers: "done", bot: "done" } }, [provider()]);
  await click(buttonNamed("Set up"));
  const form = document.querySelector("[data-connect=executor-form]")!;
  assert.match(text(form), /Connect Executor to use your apps/);
  assert.ok([...form.querySelectorAll("button")].some((el) => text(el).includes("Create a token")));
  assert.ok(form.querySelector("input[name=executor-token]"));
  await click(buttonNamed("Close"));
  assert.ok(!document.querySelector("[data-connect=executor-form]"));
});

test("the crew speaks to the step: it found tools, and it hops when they are added", async () => {
  foundSources = foundTools();
  await open({ at: "connect", outcomes: { t3: "done", providers: "done", bot: "done" } }, [provider()]);
  assert.match(text(document.querySelector(".kin-crew-bubble")), /Found your tools!\s*Want your bots to use them\?/);
});

// ---------- 35 · First run (issue #211) ----------

const chatgpt = () =>
  provider({ id: "codex", driver: "codex", name: "ChatGPT", signedIn: false, account: null, version: null });
const gemini = () =>
  provider({
    id: "antigravity",
    driver: "antigravity",
    name: "Gemini",
    installed: false,
    signedIn: false,
    account: null,
    version: null,
    canInstall: true,
  });

test("Claude and ChatGPT come first as cards; the other accounts wait behind Other accounts", async () => {
  await open({ at: "providers", outcomes: { t3: "done" } }, [gemini(), provider(), chatgpt()]);
  assert.deepEqual(
    [...document.querySelectorAll(".kin-ob-accounts [data-provider]")].map((el) => el.getAttribute("data-provider")),
    ["claudeAgent", "codex"],
  );
  const others = document.querySelector<HTMLDetailsElement>(".kin-ob-others")!;
  assert.equal(others.open, false, "closed while nothing in it is connected or busy");
  assert.ok(others.querySelector('[data-provider="antigravity"]'), "and everything else is in there");
  await click(others.querySelector("summary"));
  assert.equal(others.open, true);
  assert.deepEqual(posted, [], "looking moves nothing");
});

const readyBot = () =>
  useApp.setState({
    bots: {
      atlas: {
        slug: "atlas",
        name: "Atlas",
        label: "Personal assistant",
        shape: "squircle",
        color: "green",
        model: null,
        projectId: "p-atlas",
        mainThreadId: "t-atlas",
        primary: true,
      },
    },
  });

test("a gateway that can't save the T3 step asks once and stays on it, with Continue to press", async () => {
  failPosts = true;
  await open({}, []);
  await settle();
  await settle();
  assert.deepEqual(posted, [{ op: "complete", step: "t3" }], "once, not over and over");
  assert.equal(title(), "Connect to Kinbot's engine");
  assert.ok(!primary().disabled);
});

test("a first bot step that can't be saved doesn't skip past the step after it", async () => {
  await open({ at: "bot", outcomes: { t3: "done", providers: "done" } }, [provider()]);
  failPosts = true;
  await click(buttonNamed("Not now"));
  await settle();
  await settle();
  assert.deepEqual(posted, [{ op: "skip", step: "bot" }]);
  assert.equal(title(), "Meet your first bot");
});

test("the number of steps is settled before the first one is drawn, and a search that fails counts as nothing to bring", async () => {
  foundSources = foundTools();
  const real = globals.fetch;
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  globals.fetch = (async (url: string, init: RequestInit = {}) => {
    if (url === "/api/mcp/import/sources") await held;
    return real(url, init);
  }) as typeof fetch;
  await open({ at: "providers", outcomes: { t3: "done" } }, [provider()]);
  assert.equal(title(), "", "no step and no total while the search runs");
  assert.equal(document.querySelectorAll(".kin-ob-rail li").length, 0);
  await env.act(async () => (release(), await flush(), await flush()));
  await settle();
  assert.match(text(document.querySelector(".kin-ob-eyebrow")), /STEP 1 OF 6/);
  await env.unmount();
  sourcesStatus = 500;
  globals.fetch = real;
  await open({ at: "providers", outcomes: { t3: "done" } }, [provider()]);
  assert.match(text(document.querySelector(".kin-ob-eyebrow")), /STEP 1 OF 5/);
});

test("a search of the other apps that takes too long stops holding the guide, and its late answer changes nothing", async () => {
  foundSources = foundTools();
  const real = globals.fetch;
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  globals.fetch = (async (url: string, init: RequestInit = {}) => {
    if (url === "/api/mcp/import/sources") await held;
    return real(url, init);
  }) as typeof fetch;
  await open({ at: "providers", outcomes: { t3: "done" } }, [provider()]);
  await env.act(async () => void (await new Promise((resolve) => setTimeout(resolve, 1_700))));
  assert.match(text(document.querySelector(".kin-ob-eyebrow")), /STEP 1 OF 5/);
  await env.act(async () => (release(), await flush(), await flush()));
  await settle();
  assert.match(text(document.querySelector(".kin-ob-eyebrow")), /STEP 1 OF 5/);
});

const installing = (seconds: number) =>
  provider({
    installed: false,
    signedIn: false,
    account: null,
    canInstall: true,
    task: {
      kind: "install",
      via: "t3",
      phase: "running",
      step: "downloading",
      progress: { downloadedBytes: 10, totalBytes: 100 },
      interaction: null,
      message: null,
      startedAt: new Date(Date.now() - seconds * 1_000).toISOString(),
      expiresAt: null,
    },
  });

const claudeCard = () => text(document.querySelector('.kin-ob-account[data-provider="claudeAgent"]'));

test("an install of Claude or ChatGPT that takes over 45 s says it is still working", async () => {
  await open({ at: "providers", outcomes: { t3: "done" } }, [installing(5)]);
  assert.doesNotMatch(claudeCard(), /[Ss]till/);
  await env.unmount();
  await open({ at: "providers", outcomes: { t3: "done" } }, [installing(60)]);
  assert.match(claudeCard(), /[Ss]till/);
});

test("a phone's first bot leaves the whole screen to the form: no crew, and Not now beside Create", async () => {
  phone = true;
  await open({ at: "bot", outcomes: { t3: "done", providers: "done" } }, [provider()]);
  assert.ok(!document.querySelector(".kin-crew"));
  assert.ok(document.querySelector(".kin-ob-bot"));
  assert.ok(buttonNamed("Not now", document.querySelector(".kin-ob-footer")!));
});

// ---------- Take it on your phone (issue #288) ----------

const atPhone = { at: "notify", outcomes: { t3: "done", providers: "done", bot: "done", app: "done" } } as const;
const phoneRow = (id: string) => document.querySelector<HTMLElement>(`.kin-ob-phone-rows li[data-row="${id}"]`)!;

test("on a computer the phone step shows the code of the way in, and rows that tick as the phone does its part", async () => {
  await open(atPhone, [provider()]);
  assert.equal(title(), "Take your crew in your pocket");
  assert.ok(document.querySelector(".kin-ob-qr[role=img]"), "the code of the address that is on");
  assert.match(text(document.querySelector(".kin-ob-qr-host")), /kinbot\.tail\.ts\.net/);
  assert.equal(phoneRow("scan").dataset.state, "current");
  assert.match(text(phoneRow("scan")), /Waiting for your phone/);
  assert.match(text(document.querySelector(".kin-ob-away")), /On · kinbot\.tail\.ts\.net/);
  assert.equal(primary().getAttribute("aria-label"), "Do it later");
  phoneStatus = { seen: true, installed: true, phones: 1, test: null };
  await env.act(async () => void (await new Promise((done) => setTimeout(done, 2_100)), await flush()));
  await settle();
  assert.equal(phoneRow("scan").dataset.state, "done");
  assert.equal(phoneRow("install").dataset.state, "done");
  assert.deepEqual(
    posted.filter((entry: any) => entry.phoneTest),
    [{ phoneTest: { again: false } }],
    "a phone that can get one is sent the test once, by itself",
  );
  assert.match(text(phoneRow("test")), /On its way/);
  phoneStatus = { ...phoneStatus, test: { sentAt: Date.now(), arrivedAt: Date.now() } };
  await env.act(async () => void (await new Promise((done) => setTimeout(done, 2_100)), await flush()));
  await settle();
  assert.equal(phoneRow("test").dataset.state, "done");
  assert.equal(primary().getAttribute("aria-label"), "Continue");
  await click(primary());
  await settle();
  assert.deepEqual(posted.at(-1), { op: "complete", step: "notify" });
});

test("a test that didn't arrive in 30 s says so, with Send again", async () => {
  phoneStatus = { seen: true, installed: true, phones: 1, test: null };
  await open(atPhone, [provider()]);
  phoneStatus = { ...phoneStatus, test: { sentAt: Date.now() - 31_000, arrivedAt: null } };
  await env.act(async () => void (await new Promise((done) => setTimeout(done, 2_100)), await flush()));
  await settle();
  assert.equal(phoneRow("test").dataset.state, "failed");
  assert.match(text(document.querySelector(".kin-ob-late")), /The notification didn't arrive/);
  await click(buttonNamed("Send again"));
  await settle();
  assert.deepEqual(posted.at(-1), { phoneTest: { again: true } });
});

test("with no way in, the code waits for Use away from home, and the switch turns Tailscale on", async () => {
  access = { ...access, tailscale: { installed: true, enabled: false, url: null } };
  const calls: string[] = [];
  const before = globals.fetch;
  globals.fetch = (async (url: string, init: RequestInit = {}) => {
    if (url === "/api/access/tailscale") {
      calls.push(String(init.body));
      access = {
        ...access,
        tailscale: { installed: true, enabled: true, url: "https://kinbot.tail.ts.net", serving: true },
      };
      return { ok: true, status: 200, json: async () => access };
    }
    return before(url, init);
  }) as typeof fetch;
  await open(atPhone, [provider()]);
  assert.ok(document.querySelector(".kin-ob-qr[data-empty]"));
  assert.match(text(document.querySelector(".kin-ob-qr")), /The code shows up once your phone has a way in/);
  await click(document.querySelector(".kin-ob-away [role=switch]"));
  await settle();
  assert.deepEqual(calls, ['{"on":true}']);
  assert.ok(document.querySelector(".kin-ob-qr[role=img]"), "the code is there once the way in is");
});

test("Do it later skips the step, and the rail says Home has it", async () => {
  await open(atPhone, [provider()]);
  await click(primary());
  await settle();
  assert.deepEqual(posted.at(-1), { op: "skip", step: "notify" });
  assert.match(text(railItem("notify")), /Skipped · do it from Home/);
});

test("on the phone itself the step is add to home screen, allow notifications, get the test", async () => {
  coarse = true;
  phone = true;
  await open({ at: "notify", outcomes: { t3: "done", providers: "done", bot: "done" } }, [provider()]);
  assert.equal(title(), "You're already on your phone");
  assert.ok(!document.querySelector(".kin-ob-qr"), "no code to scan on the phone");
  assert.equal(phoneRow("install").dataset.state, "current");
  await click(buttonNamed("I added it"));
  assert.equal(phoneRow("install").dataset.state, "done");
  // This browser has no notifications at all (an iPhone's Safari tab): the step says where they are.
  assert.match(text(document.querySelector(".kf-note")), /This browser doesn't show notifications/);
  assert.ok(buttonNamed("Do it later"));
  // The phone that came in through the way in can't turn it off from here.
  assert.ok(document.querySelector<HTMLButtonElement>(".kin-ob-away [role=switch]")?.disabled);
});

test("on a phone, leaving the first bot passes over Install the app: the phone step installs it", async () => {
  coarse = true;
  phone = true;
  await open({ at: "connect", outcomes: { t3: "done", providers: "done", bot: "done" } }, [provider()]);
  await click(buttonNamed("Skip this step"));
  await settle();
  assert.equal(stored().at, "notify");
  assert.equal(stored().outcomes.app, undefined, "nothing is said about the computer's app");
});

// ---------- What have you been putting off? (issue #287) ----------

const atLast = {
  at: "ready",
  botSlug: "atlas",
  outcomes: { t3: "done", providers: "done", bot: "done", app: "skipped", notify: "skipped" },
} as const;

test("the last step asks what you've been putting off; an idea fills the answer in, and nothing is sent until Start", async () => {
  readyBot();
  await open(atLast, [provider()]);
  assert.equal(title(), "What have you been putting off?");
  assert.match(text(document.querySelector(".kin-ob-lede")), /Tell Atlas\. It starts there, today\./);
  const start = document.querySelector<HTMLButtonElement>(".kin-ob-later-go")!;
  assert.equal(start.getAttribute("aria-label"), "Start with Atlas");
  assert.ok(start.disabled, "nothing to start with yet");
  assert.deepEqual(
    [...document.querySelectorAll("[data-idea]")].map((chip) => chip.getAttribute("data-idea")),
    ["bills", "dentist", "bank", "trip"],
  );
  await click(document.querySelector("[data-idea=dentist]"));
  assert.equal(
    document.querySelector<HTMLTextAreaElement>(".kin-ob-later-box")!.value,
    "Book a dentist appointment for next week",
  );
  assert.equal(document.querySelector("[data-idea=dentist]")!.getAttribute("aria-pressed"), "true");
  assert.ok(!start.disabled);
  assert.deepEqual(posted, [], "opening and picking send nothing");
  assert.ok(buttonNamed("Back"), "the step before is one press away");
});

test("Skip on the last step ends the guide and goes to Home", async () => {
  readyBot();
  await open(atLast, [provider()]);
  await click(primary());
  await settle();
  assert.deepEqual(posted, [{ op: "finish" }]);
  assert.equal(stored().status, "done");
  assert.equal(useApp.getState().page, "home");
});

test("with no bot to tell, the last step only goes to Home", async () => {
  await open({ ...atLast, botSlug: undefined }, [provider()]);
  assert.ok(!document.querySelector(".kin-ob-later"));
  assert.equal(primary().getAttribute("aria-label"), "Go to Home");
});

test("a long bot name keeps Start on one line: the whole name in its aria-label", async () => {
  const name = "Assistente da Maria Fernanda";
  useApp.setState({
    bots: { maria: { slug: "maria", name, shape: "squircle", color: "green", model: null, projectId: "p" } },
  });
  await open({ ...atLast, botSlug: "maria" }, [provider()]);
  assert.equal(document.querySelector(".kin-ob-later-go")!.getAttribute("aria-label"), `Start with ${name}`);
  assert.ok(document.querySelector(".kin-ob-later-go .truncate"));
});

// ---------- Home's reminder (issue #288) ----------

const fallback = () => h("p", { "data-testid": "fallback" }, "bell");

test("whoever skipped the phone step sees the reminder on Home until a phone can get notifications", async () => {
  env.window.localStorage.removeItem("kinbot.phone.nudge");
  server = { ...seedState("new", 1), status: "done", outcomes: { notify: "skipped" } };
  await env.act(async () => void (await loadOnboarding()));
  await env.mount(h(PhoneNudge, { fallback: h(fallback) }));
  await settle();
  const card = document.querySelector("[data-testid=phone-nudge]")!;
  assert.match(text(card), /Take your crew on your phone/);
  assert.ok(buttonNamed("Show the code", card));
  await click(card.querySelector("[aria-label=Dismiss]"));
  assert.ok(!document.querySelector("[data-testid=phone-nudge]"));
  assert.ok(document.querySelector("[data-testid=fallback]"), "the notifications card keeps its place");
  assert.equal(env.window.localStorage.getItem("kinbot.phone.nudge"), "dismissed");
  env.window.localStorage.removeItem("kinbot.phone.nudge");
});

test("a phone that can get notifications, or a guide that didn't skip the step, leaves Home's card as it was", async () => {
  env.window.localStorage.removeItem("kinbot.phone.nudge");
  phoneStatus = { seen: true, installed: true, phones: 1, test: null };
  server = { ...seedState("new", 1), status: "done", outcomes: { notify: "skipped" } };
  await env.act(async () => void (await loadOnboarding()));
  await env.mount(h(PhoneNudge, { fallback: h(fallback) }));
  await settle();
  assert.ok(!document.querySelector("[data-testid=phone-nudge]"));
  assert.ok(document.querySelector("[data-testid=fallback]"));
  await env.unmount();
  server = { ...seedState("new", 1), status: "done", outcomes: { notify: "done" } };
  phoneStatus = { seen: false, installed: false, phones: 0, test: null };
  await env.act(async () => void (await loadOnboarding()));
  await env.mount(h(PhoneNudge, { fallback: h(fallback) }));
  await settle();
  assert.ok(!document.querySelector("[data-testid=phone-nudge]"));
});
