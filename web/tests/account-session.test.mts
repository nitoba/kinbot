// A session that ends under the open app (issue #240): the page notices (a 401 that says `signed-out`, a stream that closes, the
// window coming back), puts the sign-in over the app, keeps what was being written, and picks the app's streams up again when
// the password is given. And what the service worker keeps about a person leaves with them. Never `assert.equal` on a DOM node.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("account-session", (path) =>
  [
    `export { SessionEnded } from ${path("components/kinbot/account/SessionEnded.tsx")};`,
    `export { watchSession, checkSession, resetSessionWatchForTest } from ${path("lib/kinbot/account/sessionWatch.ts")};`,
    `export { useAccount, resetAccountForTest } from ${path("lib/kinbot/account/accountStore.ts")};`,
    `export { forgetWorkerCaches } from ${path("lib/kinbot/account/workerCaches.ts")};`,
    `export { useApp } from ${path("store.ts")};`,
    `export { setLocale } from ${path("lib/i18n.ts")};`,
  ].join("\n"),
);
const { h, mount, unmount, click, typeInto, buttonNamed, act, flush } = env;
const m = env.mod as any;
Object.defineProperty(globalThis, "location", { configurable: true, value: env.window.location });
after(() => env.close());

type Call = { method: string; url: string; body?: any };
let calls: Call[];
let routes: Record<string, (call: Call) => Response | Promise<Response>>;
let stop: () => void;
const json = (status: number, body: unknown) => Response.json(body, { status });
const q = (selector: string) => document.querySelector<HTMLElement>(selector);
const text = () => document.body.textContent ?? "";
const ready = (over: Record<string, unknown> = {}) => ({
  status: "ready",
  signedIn: false,
  needs: "password",
  known: { name: "Nitoba", color: "green" },
  person: null,
  canCreate: false,
  appPassword: false,
  insecure: false,
  retryAfterMs: 0,
  ...over,
});
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeEach(async () => {
  await unmount();
  m.setLocale("en");
  m.resetAccountForTest();
  m.resetSessionWatchForTest();
  m.useApp.setState({ auth: "ready", connection: "open" });
  calls = [];
  routes = { "GET /api/bots": () => json(200, []), "GET /api/bot-identities": () => json(200, []) };
  const fake = (async (url: string, init: RequestInit = {}) => {
    const call: Call = {
      method: init.method ?? "GET",
      url,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    const route = routes[`${call.method} ${url}`];
    if (!route) throw new TypeError(`Failed to fetch ${call.method} ${url}`);
    return route(call);
  }) as typeof fetch;
  globalThis.fetch = fake;
  env.window.fetch = fake as never;
  stop = m.watchSession();
});
afterEach(() => {
  stop();
  const root = document.getElementById("root");
  root?.removeAttribute("inert");
});

test("a 401 that says signed-out, from any route of the app, puts the sign-in over it", async () => {
  routes["GET /api/chats"] = () => json(401, { error: "Sign in first.", code: "signed-out" });
  routes["GET /api/account"] = () => json(200, ready());
  await env.window.fetch("/api/chats");
  await act(async () => {
    await wait(20);
    await flush();
  });
  assert.equal(m.useAccount.getState().ended, true);
  assert.ok(
    calls.some((call) => call.url === "/api/account"),
    "it asked the gateway before believing it",
  );
});

test("a wrong password at the account's own routes is not the session ending", async () => {
  routes["POST /api/account/sign-in"] = () => json(401, { error: "x", code: "wrong" });
  await env.window.fetch("/api/account/sign-in", { method: "POST", body: "{}" });
  await wait(20);
  assert.equal(m.useAccount.getState().ended, false);
  assert.equal(calls.filter((call) => call.url === "/api/account").length, 0);
});

test("a 401 of the old password page, or one before the app runs, is not this either", async () => {
  routes["GET /api/chats"] = () => json(401, { error: "login required" });
  await env.window.fetch("/api/chats");
  await wait(20);
  assert.equal(m.useAccount.getState().ended, false);
  m.useApp.setState({ auth: "password" });
  routes["GET /api/other"] = () => json(401, { error: "x", code: "signed-out" });
  await env.window.fetch("/api/other");
  await wait(20);
  assert.equal(m.useAccount.getState().ended, false);
});

test("the streams closing is a reason to ask, and no answer is no reason to leave", async () => {
  routes["GET /api/account"] = () => json(200, ready());
  await act(async () => {
    m.useApp.setState({ connection: "closed" });
    await wait(20);
  });
  assert.equal(m.useAccount.getState().ended, true);
  m.useAccount.setState({ ended: false });
  m.resetSessionWatchForTest();
  routes["GET /api/account"] = () => {
    throw new TypeError("Failed to fetch");
  };
  await m.checkSession(true);
  assert.equal(m.useAccount.getState().ended, false, "no connection is not a signed-out session");
});

test("an account that is signed in still is", async () => {
  routes["GET /api/account"] = () => json(200, ready({ signedIn: true, needs: null }));
  await m.checkSession(true);
  assert.equal(m.useAccount.getState().ended, false);
});

const overlay = async (state = ready()) => {
  routes["GET /api/account"] = () => json(200, state);
  m.useAccount.setState({ ended: false, state: state as never });
  await mount(h("div", null, h("textarea", { "aria-label": "draft" }), h(m.SessionEnded)));
  // the app lives in #root, and the sign-in comes over it when the session ends
  document.querySelector("main")!.id = "root";
  await act(async () => {
    m.useAccount.setState({ ended: true });
    await flush();
  });
};

test("the app stays under the sign-in with what was being written, and asks only for the password", async () => {
  await overlay();
  const draft = q("textarea") as HTMLTextAreaElement;
  await typeInto(draft, "a message nobody sent yet");
  assert.ok(q('[role="alertdialog"]'));
  assert.match(text(), /Sign in again/);
  assert.match(text(), /What you were writing is kept\./);
  assert.equal(q("#acc-ended-password")?.getAttribute("autocomplete"), "current-password");
  assert.ok(!q("#acc-ended-email"), "this device is known: no e-mail");
  assert.equal(q("#root")?.hasAttribute("inert"), true, "the app can't be reached while it is up");
  assert.equal((q("textarea") as HTMLTextAreaElement).value, "a message nobody sent yet");
});

test("the password brings the app back as it was, and the streams are taken up again", async () => {
  routes["POST /api/account/sign-in"] = () => json(200, { signedIn: true, needs: null });
  await overlay();
  await typeInto(q("textarea"), "still here");
  await typeInto(q("#acc-ended-password"), "cafe com 2 paes");
  await click(buttonNamed("Continue"));
  assert.deepEqual(calls.find((call) => call.url === "/api/account/sign-in")?.body, {
    password: "cafe com 2 paes",
    remember: true,
  });
  await act(async () => {
    await wait(20);
    await flush();
  });
  assert.equal(m.useAccount.getState().ended, false);
  assert.ok(!q('[role="alertdialog"]'));
  assert.equal(q("#root")?.hasAttribute("inert"), false);
  assert.equal((q("textarea") as HTMLTextAreaElement).value, "still here");
  assert.ok(
    calls.some((call) => call.url === "/api/bots"),
    "the app read what changed",
  );
});

test("two steps ask for the code in the same card", async () => {
  routes["POST /api/account/sign-in"] = () => json(200, { signedIn: false, needs: "code" });
  routes["POST /api/account/code"] = () => json(200, { signedIn: true });
  await overlay();
  await typeInto(q("#acc-ended-password"), "cafe com 2 paes");
  await click(buttonNamed("Continue"));
  assert.match(text(), /One more step/);
  await typeInto(q(".acc-code input"), "418207");
  assert.deepEqual(calls.find((call) => call.url === "/api/account/code")?.body, { code: "418207" });
  await act(async () => {
    await wait(20);
  });
  assert.equal(m.useAccount.getState().ended, false);
});

test("a wrong password stays on the card and says so", async () => {
  routes["POST /api/account/sign-in"] = () => json(401, { error: "x", code: "wrong" });
  await overlay();
  await typeInto(q("#acc-ended-password"), "errada errada");
  await click(buttonNamed("Continue"));
  assert.match(q("[role=alert]")?.textContent ?? "", /don't match/);
  assert.equal(m.useAccount.getState().ended, true);
  assert.equal((q("#acc-ended-password") as HTMLInputElement).value, "errada errada");
});

test("a device the gateway doesn't know also gives its e-mail, and Sign out is there for whoever didn't mean to stay", async () => {
  await overlay(ready({ needs: "sign-in", known: null }));
  assert.ok(q("#acc-ended-email"));
  assert.ok(buttonNamed("Sign out"));
});

test("the overlay speaks Portuguese", async () => {
  m.setLocale("pt-BR");
  await overlay();
  assert.match(text(), /Entre de novo/);
  assert.match(text(), /O que você estava escrevendo está guardado\./);
  assert.ok(buttonNamed("Sair"));
  assert.ok(buttonNamed("Continuar"));
});

test("signing out forgets only what is about a person in the service worker's caches", async () => {
  const kept = new Set(["bot-shell-abc", "bot-shell-state-x", "bot-icons-scope", "bot-share-target", "other"]);
  await m.forgetWorkerCaches({
    keys: async () => [...kept],
    delete: async (key: string) => kept.delete(key),
  });
  assert.deepEqual([...kept].toSorted(), ["bot-shell-abc", "bot-shell-state-x", "other"]);
  await m.forgetWorkerCaches({
    keys: async () => {
      throw new Error("no cache storage here");
    },
    delete: async () => false,
  });
});
