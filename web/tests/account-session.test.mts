// A session that ends under the open app (issue #240): the page notices (a 401 that says `signed-out`, a stream that closes, the
// window coming back), puts the sign-in over the app, keeps what was being written, and picks the app's streams up again when
// the password is given. And what the service worker keeps about a person leaves with them. Never `assert.equal` on a DOM node.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("account-session", (path) =>
  [
    `export { AccountOverApp } from ${path("components/kinbot/account/AccountOverApp.tsx")};`,
    `export { Modal } from ${path("components/ui.tsx")};`,
    `export { useLink, dropLink } from ${path("lib/kinbot/account/accountLink.ts")};`,
    `export { chooseDoorLanguage, takeDoorLanguage } from ${path("lib/kinbot/account/doorLanguage.ts")};`,
    `export { SessionEnded } from ${path("components/kinbot/account/SessionEnded.tsx")};`,
    `export { watchSession, checkSession, resetSessionWatchForTest } from ${path("lib/kinbot/account/sessionWatch.ts")};`,
    `export { useAccount, resetAccountForTest } from ${path("lib/kinbot/account/accountStore.ts")};`,
    `export { forgetWorkerCaches } from ${path("lib/kinbot/account/workerCaches.ts")};`,
    `export { useApp, forgetDeviceCopy } from ${path("store.ts")};`,
    `export { setLocale } from ${path("lib/i18n.ts")};`,
  ].join("\n"),
);
const { h, mount, unmount, click, typeInto, buttonNamed, act, flush } = env;
const m = env.mod as any;
Object.defineProperty(globalThis, "location", { configurable: true, value: env.window.location });
for (const key of ["MutationObserver", "sessionStorage", "history"] as const)
  Object.defineProperty(globalThis, key, { configurable: true, value: (env.window as any)[key] });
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
  m.dropLink();
  env.window.localStorage.clear();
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

const escape = () => new env.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });

test("nothing beside the sign-in can be reached: an open dialog neither, nor one that opens later", async () => {
  let closed = 0;
  const dialog = (label: string) => h(m.Modal, { label, onClose: () => closed++ }, h("input", { "aria-label": label }));
  routes["GET /api/account"] = () => json(200, ready());
  await mount(h("div", null, dialog("Change the password"), h(m.SessionEnded)));
  await act(async () => {
    m.useAccount.setState({ ended: true, state: ready() as never });
    await flush();
  });
  const behind = q('[aria-label="Change the password"]')!;
  assert.ok(behind.closest("[inert]"));
  assert.ok(!q('[role="alertdialog"]')!.closest("[inert]"));
  const later = document.createElement("div");
  document.body.append(later);
  await act(async () => void (await wait(5)));
  assert.ok(later.hasAttribute("inert"), "what opens under it is out of reach too");
  await act(async () => {
    q("#acc-ended-password")!.dispatchEvent(escape() as never);
    env.window.dispatchEvent(escape());
  });
  assert.equal(closed, 0, "Escape does not close the dialog behind");
  await act(async () => {
    m.useAccount.setState({ ended: false });
    await flush();
  });
  assert.ok(!behind.closest("[inert]"));
  assert.ok(!later.hasAttribute("inert"));
  await act(async () => void env.window.dispatchEvent(escape()));
  assert.equal(closed, 1);
  later.remove();
});

test("a device that asked not to stay signed in is not kept for ninety days by signing in again", async () => {
  env.window.localStorage.setItem("kinbot.account.remember", "0");
  routes["POST /api/account/sign-in"] = () => json(200, { signedIn: true, needs: null });
  await overlay();
  await typeInto(q("#acc-ended-password"), "cafe com 2 paes");
  await click(buttonNamed("Continue"));
  assert.equal(calls.find((call) => call.url === "/api/account/sign-in")?.body.remember, false);
});

test("signed back in from another tab, this one lets the app go on", async () => {
  await overlay();
  routes["GET /api/account"] = () => json(200, ready({ signedIn: true, needs: null }));
  await act(async () => {
    await m.checkSession(true);
    await wait(10);
  });
  assert.equal(m.useAccount.getState().ended, false);
  assert.ok(!q('[role="alertdialog"]'));
  assert.ok(calls.some((call) => call.url === "/api/bots"));
});

test("the code that didn't go through can be sent again, Back forgets it, and a backup code gets in", async () => {
  await overlay(ready({ needs: "code" }));
  routes["POST /api/account/code"] = () => {
    throw new TypeError("Failed to fetch");
  };
  await typeInto(q(".acc-code input"), "418207");
  const sends = () => calls.filter((call) => call.url === "/api/account/code").length;
  assert.equal(sends(), 1);
  await click(buttonNamed("Continue"));
  assert.equal(sends(), 2, "the six digits go again");
  await click(buttonNamed("Back"));
  assert.ok(q("#acc-ended-password"));
  routes["POST /api/account/sign-in"] = () => json(200, { signedIn: false, needs: "code" });
  await typeInto(q("#acc-ended-password"), "cafe com 2 paes");
  await click(buttonNamed("Continue"));
  assert.equal((q(".acc-code input") as HTMLInputElement).value, "");
  await click(buttonNamed("Use a backup code"));
  await click(buttonNamed("Lost the phone and the codes?"));
  assert.match(text(), /kinbot password --reset-2fa/);
  await click(buttonNamed("Back"));
  await typeInto(q("#acc-ended-password"), "cafe com 2 paes");
  await click(buttonNamed("Continue"));
  await click(buttonNamed("Use a backup code"));
  routes["POST /api/account/code"] = () => json(200, { signedIn: true });
  await typeInto(q("#acc-ended-backup"), "7k2m-94qx");
  await click(buttonNamed("Continue"));
  assert.deepEqual(calls.findLast((call) => call.url === "/api/account/code")?.body, {
    code: "7K2M-94QX",
    backup: true,
  });
  assert.equal(m.useAccount.getState().ended, false);
});

test("a password link opened over the running app asks for a new password, and can be put away", async () => {
  routes["POST /api/account/link"] = () => json(200, { valid: true });
  m.useLink.setState({ link: { kind: "password", token: "p".repeat(24) } });
  await mount(h("div", null, h("textarea"), h(m.AccountOverApp)));
  await act(async () => void (await wait(10)));
  assert.ok(q("#acc-reset-password"));
  assert.ok(q("textarea")!.closest("[inert]"));
  await click(buttonNamed("Cancel"));
  assert.ok(!q("#acc-reset-password"));
  assert.ok(!q("textarea")!.closest("[inert]"));
  // One that is no good says so, and the way on is back to the app.
  routes["POST /api/account/link"] = () => json(200, { valid: false });
  await act(async () => {
    m.useLink.setState({ link: { kind: "password", token: "q".repeat(24) } });
    await wait(10);
  });
  await click(buttonNamed("Back to Kinbot"));
  assert.equal(m.useLink.getState().link, null);
});

test("the new password signs this device in again, with the e-mail the app knew: the reset forgets the device", async () => {
  routes["POST /api/account/link"] = () => json(200, { valid: true });
  routes["POST /api/account/password/reset"] = () => json(200, { ok: true });
  routes["POST /api/account/sign-in"] = () => json(401, { error: "x", code: "wrong" });
  m.useAccount.setState({ state: ready({ signedIn: true, person: { email: "nitoba@exemplo.com" } }) as never });
  m.useLink.setState({ link: { kind: "password", token: "p".repeat(24) } });
  await mount(h("div", null, h(m.AccountOverApp)));
  await act(async () => void (await wait(10)));
  await typeInto(q("#acc-reset-password"), "correct horse battery staple");
  await typeInto(q("#acc-reset-repeat"), "correct horse battery staple");
  await click(buttonNamed("Save and sign in"));
  assert.deepEqual(calls.find((call) => call.url === "/api/account/sign-in")?.body, {
    password: "correct horse battery staple",
    remember: true,
    email: "nitoba@exemplo.com",
  });
});

test("forgetting this device takes the chats' last words with it", async () => {
  env.window.localStorage.setItem("bot.previews", '{"t":{"text":"a secret"}}');
  await m.forgetDeviceCopy();
  assert.equal(env.window.localStorage.getItem("bot.previews"), null);
});

test("the language chosen at the door is handed over once", () => {
  m.chooseDoorLanguage("pt-BR");
  assert.equal(m.takeDoorLanguage(), "pt-BR");
  assert.equal(m.takeDoorLanguage(), null);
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

test("signed back in over the app as someone else: nothing of who was here stays, and the page starts over as them", async () => {
  let reloads = 0;
  Object.defineProperty(env.window.location, "reload", { configurable: true, value: () => reloads++ });
  env.window.localStorage.setItem("bot.previews", '{"t":{"text":"the owner\'s secret"}}');
  env.window.localStorage.setItem("kinbot.room.draft.r-fin", "the owner's half-written message");
  // A browser the gateway doesn't know asks for an e-mail: someone else may sign in there.
  routes["POST /api/account/sign-in"] = () => json(200, { signedIn: true, needs: null });
  routes["GET /api/session"] = () =>
    json(200, {
      authenticated: true,
      passwordRequired: true,
      accessLogin: false,
      person: { id: "p-carla", name: "Carla", email: "carla@example.com", role: "person", memberships: [] },
    });
  await overlay(ready({ needs: "sign-in", known: null }));
  await typeInto(q("#acc-ended-email"), "carla@example.com");
  await typeInto(q("#acc-ended-password"), "carla has a password");
  await click(buttonNamed("Continue"));
  await act(async () => {
    await wait(30);
    await flush();
  });
  assert.equal(reloads, 1, "the app starts over as Carla");
  assert.equal(env.window.localStorage.getItem("bot.previews"), null);
  assert.equal(env.window.localStorage.getItem("kinbot.room.draft.r-fin"), null);
  assert.ok(!calls.some((call) => call.url === "/api/bots"), "the app was not picked up as it was");
});

test("signed back in as the same account: the app goes on, nothing forgotten", async () => {
  let reloads = 0;
  Object.defineProperty(env.window.location, "reload", { configurable: true, value: () => reloads++ });
  env.window.localStorage.setItem("kinbot.room.draft.r-fin", "kept");
  routes["POST /api/account/sign-in"] = () => json(200, { signedIn: true, needs: null });
  routes["GET /api/session"] = () => json(200, { authenticated: true, passwordRequired: true, accessLogin: false });
  await overlay();
  await typeInto(q("#acc-ended-password"), "cafe com 2 paes");
  await click(buttonNamed("Continue"));
  await act(async () => {
    await wait(30);
    await flush();
  });
  assert.equal(reloads, 0);
  assert.equal(m.useAccount.getState().ended, false);
  assert.equal(env.window.localStorage.getItem("kinbot.room.draft.r-fin"), "kept");
});

test("forgetting this device takes everything that was one person's, and leaves how the app looks", async () => {
  const local = env.window.localStorage;
  const tab = env.window.sessionStorage;
  for (const [key, value] of [
    ["kinbot.room.draft.p-bruno.r-fin", "a room draft"],
    ["kinbot.room.draft.r-ops", "an older room draft"],
    ["bot.draft.alpha", "a chat draft"],
    ['bot.draft.state.["alpha",null]', "{}"],
    ["bot.question.aside.alpha", "{}"],
    ["kinbot.welcomed", '["p-ana:org_a"]'],
    ["kinbot.rooms.seen", "{}"],
    ["kinbot.uiAnswers", "{}"],
    ["kinbot.share.queue.v1", "[]"],
    ["kinbot.share.recent", "[]"],
    ["bot.selected", "alpha"],
    ["kinbot.textSize", "large"],
    ["bot.corners", "round"],
  ])
    local.setItem(key!, value!);
  tab.setItem("kinbot.organization", "org_a");
  tab.setItem("bot.workMessage.t1", "{}");
  await m.forgetDeviceCopy();
  const left = Array.from({ length: local.length }, (_, index) => local.key(index)).toSorted();
  assert.deepEqual(left, ["bot.corners", "kinbot.textSize"]);
  assert.equal(tab.getItem("kinbot.organization"), null);
  assert.equal(tab.getItem("bot.workMessage.t1"), null);
});
