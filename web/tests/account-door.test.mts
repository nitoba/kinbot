// The door of the app (issue #240), through the real screens in happy-dom: "Create your access" as the guide's first step, the
// sign-in (a known device, a new one, the wait after too many tries, no connection, the two steps), a new password from the
// command's link, and the gate that decides which of them a person meets. The gateway is the test's `fetch`. Reduced motion is
// on, so nothing waits for a clock. Never `assert.equal` on a DOM node: a failing one prints the whole tree.
import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("account-door", (path) =>
  [
    `export { SetupStep } from ${path("components/kinbot/account/SetupStep.tsx")};`,
    `export { SignInScreen } from ${path("components/kinbot/account/SignIn.tsx")};`,
    `export { NewPassword, MissingLink, UsedLink, UnreadableAccount } from ${path("components/kinbot/account/DoorScreens.tsx")};`,
    `export { AccountGate } from ${path("components/kinbot/account/AccountGate.tsx")};`,
    `export { useAccount, resetAccountForTest } from ${path("lib/kinbot/account/accountStore.ts")};`,
    `export { useLink, dropLink, captureLink } from ${path("lib/kinbot/account/accountLink.ts")};`,
    `export { setLocale } from ${path("lib/i18n.ts")};`,
  ].join("\n"),
);
const { h, mount, unmount, click, typeInto, buttonNamed, act, flush } = env;
const m = env.mod as any;
Object.defineProperty(globalThis, "location", { configurable: true, value: env.window.location });
Object.defineProperty(globalThis, "history", { configurable: true, value: env.window.history });
Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: env.window.sessionStorage });
env.window.matchMedia = ((query: string) => ({
  matches: query.includes("prefers-reduced-motion"),
  media: query,
  addEventListener() {},
  removeEventListener() {},
})) as never;
after(() => env.close());

type Call = { method: string; url: string; body?: any };
let calls: Call[];
let routes: Record<string, (call: Call) => Response | Promise<Response>>;
const json = (status: number, body: unknown) => Response.json(body, { status });
const state = (over: Record<string, unknown> = {}) => ({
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
const q = (selector: string, within: ParentNode = document) => within.querySelector<HTMLElement>(selector);
const sent = (method: string, url: string) => calls.find((call) => call.method === method && call.url === url);
const text = () => document.body.textContent ?? "";
const disabled = (el: Element | null | undefined) => (el as HTMLButtonElement | null)?.disabled === true;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const submitButton = () => q("form button[type=submit], .acc-card button[type=submit], .acc-go");

beforeEach(async () => {
  await unmount();
  m.setLocale("en");
  m.resetAccountForTest();
  m.dropLink();
  calls = [];
  routes = {};
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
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
});

const fill = async (id: string, value: string) => typeInto(q(`#${id}`), value);

// ---------- create your access ----------

const goodForm = async () => {
  await fill("acc-name", "Nitoba");
  await fill("acc-email", "nitoba@exemplo.com");
  await fill("acc-new-password", "cafe com 2 paes");
  await fill("acc-repeat-password", "cafe com 2 paes");
};

test("the first step is one of six, and its button wakes only when every field is right", async () => {
  await mount(h(m.SetupStep, { token: "x".repeat(24), onBadLink() {}, onDone() {} }));
  assert.match(text(), /STEP 1 OF 6/);
  assert.ok(q('[data-step="account"][aria-current="step"]'), "the rail marks it as the one in view");
  assert.ok(disabled(buttonNamed("Create my access")!));
  await fill("acc-name", "Nitoba");
  await fill("acc-email", "nitoba@exemplo");
  assert.ok(disabled(buttonNamed("Create my access")!));
  await fill("acc-email", "nitoba@exemplo.com");
  await fill("acc-new-password", "short");
  assert.ok(disabled(buttonNamed("Create my access")!));
  assert.match(text(), /Weak/);
  await fill("acc-new-password", "cafe com 2 paes");
  assert.match(text(), /Great password/);
  assert.ok(disabled(buttonNamed("Create my access")!), "the repeat is still missing");
  await fill("acc-repeat-password", "cafe com 2 paes");
  assert.ok(!disabled(buttonNamed("Create my access")!));
});

test("a language picked in the middle keeps what was typed, but never a password", async () => {
  const step = () => h(m.SetupStep, { token: "x".repeat(24), onBadLink() {}, onDone() {} });
  await mount(step());
  await goodForm();
  await unmount();
  m.setLocale("pt-BR");
  await mount(step());
  assert.equal((q("#acc-name") as HTMLInputElement).value, "Nitoba");
  assert.equal((q("#acc-email") as HTMLInputElement).value, "nitoba@exemplo.com");
  assert.equal((q("#acc-new-password") as HTMLInputElement).value, "");
  assert.match(text(), /letra e número, ou 20 letras/);
});

test("the setup link is not kept once it made the access", async () => {
  env.window.sessionStorage.setItem("kinbot.account.link", JSON.stringify({ kind: "setup", token: "tok".repeat(10) }));
  routes["POST /api/account"] = () => json(201, { signedIn: true, needs: null });
  await mount(h(m.SetupStep, { token: "tok".repeat(10), onBadLink() {}, onDone() {} }));
  await goodForm();
  await click(buttonNamed("Create my access"));
  assert.equal(env.window.sessionStorage.getItem("kinbot.account.link"), null);
});

test("the repeat says it is not the same only once it stops being the start of the password", async () => {
  await mount(h(m.SetupStep, { token: "x".repeat(24), onBadLink() {}, onDone() {} }));
  await fill("acc-new-password", "cafe com 2 paes");
  await fill("acc-repeat-password", "cafe");
  assert.ok(!q("#acc-repeat-password-note")?.textContent, "still on its way");
  await fill("acc-repeat-password", "cafx");
  assert.equal(q("#acc-repeat-password-note")?.textContent, "Not the same yet");
  assert.equal(q("#acc-repeat-password")?.getAttribute("aria-describedby"), "acc-repeat-password-note");
});

test("the e-mail's error waits until the person leaves the field", async () => {
  await mount(h(m.SetupStep, { token: "x".repeat(24), onBadLink() {}, onDone() {} }));
  await fill("acc-email", "nitoba@exemplo");
  assert.ok(!q("#acc-email-note")?.textContent);
  await act(async () => {
    q("#acc-email")!.dispatchEvent(new env.window.FocusEvent("focusout", { bubbles: true }));
    q("#acc-email")!.dispatchEvent(new env.window.Event("blur"));
    await flush();
  });
  // React hears blur through focusout; the note shows what is missing in plain words.
  await act(async () => {
    (q("#acc-email") as HTMLInputElement).focus();
    (q("#acc-email") as HTMLInputElement).blur();
    await flush();
  });
  assert.equal(q("#acc-email-note")?.textContent, "The end is missing, like .com");
});

test("the password manager's hints are in place on the four fields", async () => {
  await mount(h(m.SetupStep, { token: "x".repeat(24), onBadLink() {}, onDone() {} }));
  assert.equal(q("#acc-name")?.getAttribute("autocomplete"), "name");
  assert.equal(q("#acc-email")?.getAttribute("autocomplete"), "username");
  assert.equal(q("#acc-new-password")?.getAttribute("autocomplete"), "new-password");
  assert.equal(q("#acc-repeat-password")?.getAttribute("autocomplete"), "new-password");
  assert.equal(q("#acc-new-password")?.getAttribute("type"), "password");
  await click(q("#acc-new-password")!.closest(".acc-in")!.querySelector(".acc-eye"));
  assert.equal(q("#acc-new-password")?.getAttribute("type"), "text", "the eye shows it");
  assert.equal(
    q("#acc-new-password")?.closest(".acc-in")?.querySelector(".acc-eye")?.getAttribute("aria-pressed"),
    "true",
  );
});

test("creating the access sends the link's token, the badge's colour and what was typed, then goes on", async () => {
  let done = 0;
  routes["POST /api/account"] = () => json(201, { signedIn: true, needs: null });
  await mount(h(m.SetupStep, { token: "tok".repeat(10), onBadLink() {}, onDone: () => done++ }));
  await goodForm();
  await click(q('[role=radio][aria-label="Violet"]'));
  assert.equal(q('[role=radio][aria-label="Violet"]')?.getAttribute("aria-checked"), "true");
  await click(buttonNamed("Create my access"));
  assert.deepEqual(calls.find((call) => call.url === "/api/account")?.body, {
    token: "tok".repeat(10),
    name: "Nitoba",
    email: "nitoba@exemplo.com",
    password: "cafe com 2 paes",
    color: "violet",
    remember: true,
  });
  assert.ok(buttonNamed("Done!"));
  assert.match(q(".acc-next")?.textContent ?? "", /Next: your AI account/);
  await wait(1100);
  assert.equal(done, 1, "the page goes on to the rest of the guide");
});

test("a link that no longer works sends the person to the page that says how to get another", async () => {
  let bad = 0;
  routes["POST /api/account"] = () => json(400, { error: "x", code: "bad-link" });
  await mount(h(m.SetupStep, { token: "tok".repeat(10), onBadLink: () => bad++, onDone() {} }));
  await goodForm();
  await click(buttonNamed("Create my access"));
  assert.equal(bad, 1);
});

test("no connection while creating keeps everything typed and offers to try again", async () => {
  await mount(h(m.SetupStep, { token: "tok".repeat(10), onBadLink() {}, onDone() {} }));
  await goodForm();
  await click(buttonNamed("Create my access"));
  assert.match(text(), /Couldn't reach Kinbot/);
  assert.equal((q("#acc-name") as HTMLInputElement).value, "Nitoba");
  assert.equal((q("#acc-new-password") as HTMLInputElement).value, "cafe com 2 paes");
  assert.ok(buttonNamed("Try again"));
  routes["POST /api/account"] = () => json(201, { signedIn: true, needs: null });
  await click(buttonNamed("Try again"));
  assert.ok(buttonNamed("Done!"));
});

test("the gateway's word on the e-mail goes under the e-mail", async () => {
  routes["POST /api/account"] = () => json(400, { error: "x", code: "email" });
  await mount(h(m.SetupStep, { token: "tok".repeat(10), onBadLink() {}, onDone() {} }));
  await goodForm();
  await click(buttonNamed("Create my access"));
  assert.equal(q("#acc-email-note")?.textContent, "Check the e-mail: something is off.");
  assert.equal(q("#acc-email")?.getAttribute("aria-invalid"), "true");
});

test("the first step speaks Portuguese with the glossary's words", async () => {
  m.setLocale("pt-BR");
  await mount(h(m.SetupStep, { token: "x".repeat(24), onBadLink() {}, onDone() {} }));
  assert.match(text(), /PASSO 1 DE 6/);
  assert.match(text(), /Crie o seu acesso/);
  assert.match(text(), /Criar seu acesso/);
  assert.match(text(), /Conectar uma conta de IA/);
  assert.ok(buttonNamed("Criar meu acesso"));
  assert.match(text(), /Não mandamos e-mail/);
});

// ---------- signing in ----------

const known = (over: Record<string, unknown> = {}) => state({ needs: "password", ...over });
const enter = async (props: Record<string, unknown>) => {
  const onIn = { count: 0 };
  await mount(h(m.SignInScreen, { onIn: () => onIn.count++, ...props }));
  return onIn;
};

test("a known device is greeted by name and asked only for the password", async () => {
  await enter({ state: known() });
  assert.match(text(), /(Good morning|Good afternoon|Good evening), Nitoba/);
  assert.match(text(), /Only your password is missing/);
  assert.ok(!q("#acc-email"), "no e-mail field");
  assert.equal(q("#acc-password")?.getAttribute("autocomplete"), "current-password");
  assert.ok(disabled(submitButton()), "nothing to send yet");
  await click(buttonNamed("Not you? Sign in as someone else"));
  assert.ok(q("#acc-email"), "a new person gives the e-mail too");
  assert.equal(q("#acc-email")?.getAttribute("autocomplete"), "username");
});

test("a device nobody knows asks for the e-mail and greets nobody", async () => {
  await enter({ state: state({ needs: "sign-in", known: null }) });
  assert.ok(q("#acc-email"));
  assert.doesNotMatch(text(), /Nitoba/);
  assert.ok(buttonNamed("Sign in"));
});

test("signing in sends the password and the choice to stay in, never the e-mail on a known device", async () => {
  routes["POST /api/account/sign-in"] = () => json(200, { signedIn: true, needs: null });
  const entered = await enter({ state: known() });
  await fill("acc-password", "cafe com 2 paes");
  await click(buttonNamed("Sign in"));
  assert.deepEqual(calls.find((call) => call.url === "/api/account/sign-in")?.body, {
    password: "cafe com 2 paes",
    remember: true,
  });
  assert.match(text(), /So good to see you|Good to see you|Nitoba/);
  await wait(500);
  assert.equal(entered.count, 1);
});

test("a wrong password never says which of the two was wrong, and what was typed stays", async () => {
  routes["POST /api/account/sign-in"] = () => json(401, { error: "x", code: "wrong" });
  await enter({ state: state({ needs: "sign-in", known: null }) });
  await fill("acc-email", "nitoba@exemplo.com");
  await fill("acc-password", "errada errada");
  await click(buttonNamed("Sign in"));
  assert.match(q("[role=alert]")?.textContent ?? "", /E-mail or password don't match\./);
  assert.equal((q("#acc-email") as HTMLInputElement).value, "nitoba@exemplo.com");
  assert.equal((q("#acc-password") as HTMLInputElement).value, "errada errada");
  assert.ok(q(".acc-card[data-shake]"), "the card shakes");
});

test("too many tries wait, with the clock on the card, and the button waits too", async () => {
  routes["POST /api/account/sign-in"] = () => json(429, { error: "x", code: "wait", retryAfterMs: 272_000 });
  await enter({ state: known() });
  await fill("acc-password", "cafe com 2 paes");
  await click(buttonNamed("Sign in"));
  assert.match(text(), /Too many tries\. Try again in 4:3\d\./);
  assert.ok(buttonNamed(/Wait 4:3\d/));
  assert.ok(disabled(buttonNamed(/Wait 4:3\d/)));
});

test("a wait the gateway already announced is on the card before anything is sent", async () => {
  await enter({ state: known({ retryAfterMs: 90_000 }) });
  assert.match(text(), /Try again in 1:\d\d\./);
  assert.ok(disabled(submitButton()));
});

test("no connection says so and is never taken for a wrong password", async () => {
  await enter({ state: known() });
  await fill("acc-password", "cafe com 2 paes");
  await click(buttonNamed("Sign in"));
  assert.match(text(), /I can't reach your Kinbot/);
  assert.doesNotMatch(text(), /don't match/);
  assert.equal((q("#acc-password") as HTMLInputElement).value, "cafe com 2 paes");
});

test("an address that isn't safe is said, and the button says what signing in there means", async () => {
  await enter({ state: known({ insecure: true }) });
  assert.match(text(), /This address isn't safe\. Others can see your password\./);
  assert.ok(buttonNamed("Sign in anyway"));
});

test("with two steps the code follows: six boxes that send themselves, and one the person can paste", async () => {
  routes["POST /api/account/sign-in"] = () => json(200, { signedIn: false, needs: "code" });
  routes["POST /api/account/code"] = () => json(200, { signedIn: true });
  const entered = await enter({ state: known() });
  await fill("acc-password", "cafe com 2 paes");
  await click(buttonNamed("Sign in"));
  assert.match(text(), /One more step/);
  const input = q(".acc-code input") as HTMLInputElement;
  assert.equal(input.getAttribute("autocomplete"), "one-time-code");
  assert.equal(input.getAttribute("inputmode"), "numeric");
  await click(q(".acc-check input"));
  await typeInto(input, "418");
  assert.equal(calls.filter((call) => call.url === "/api/account/code").length, 0, "not before the sixth");
  await typeInto(input, "418 207");
  assert.deepEqual(calls.find((call) => call.url === "/api/account/code")?.body, {
    code: "418207",
    backup: false,
    trust: true,
  });
  await wait(500);
  assert.equal(entered.count, 1);
});

test("a wrong code is said in its own words and the boxes empty for the next one", async () => {
  routes["POST /api/account/sign-in"] = () => json(200, { signedIn: false, needs: "code" });
  routes["POST /api/account/code"] = () => json(401, { error: "x", code: "wrong" });
  await enter({ state: known() });
  await fill("acc-password", "cafe com 2 paes");
  await click(buttonNamed("Sign in"));
  await typeInto(q(".acc-code input"), "123456");
  assert.match(q("[role=alert]")?.textContent ?? "", /That code doesn't match\. Wait for the next one\./);
  assert.equal(q(".acc-code")?.getAttribute("data-state"), "bad");
  await wait(40);
  assert.equal((q(".acc-code input") as HTMLInputElement).value, "", "emptied for the next one");
});

test("a backup code goes to the same route, marked as one, and the lost phone has its command", async () => {
  routes["POST /api/account/code"] = () => json(200, { signedIn: true });
  await enter({ state: known({ needs: "code" }) });
  await click(buttonNamed("Use a backup code"));
  assert.match(text(), /One of those you saved/);
  await fill("acc-backup", "7k2m-9q4x");
  await click(buttonNamed("Sign in"));
  assert.deepEqual(calls.find((call) => call.url === "/api/account/code")?.body, {
    code: "7K2M-9Q4X",
    backup: true,
    trust: false,
  });
  await click(buttonNamed("Lost the phone and the codes?"));
  assert.match(text(), /kinbot password --reset-2fa/);
});

test("a code that waited too long sends the person back to the password", async () => {
  routes["POST /api/account/code"] = () => json(401, { error: "x", code: "code-expired" });
  await enter({ state: known({ needs: "code" }) });
  await typeInto(q(".acc-code input"), "123456");
  assert.ok(q("#acc-password"), "the password again");
  assert.match(text(), /That took too long\. Start again\./);
});

test("on a phone the second step is a page of its own: the crew above, the boxes, Continue and the backup code below", async () => {
  const wide = env.window.matchMedia;
  env.window.matchMedia = ((query: string) => ({
    matches: query.includes("max-width: 760px") || query.includes("prefers-reduced-motion"),
    media: query,
    addEventListener() {},
    removeEventListener() {},
  })) as never;
  try {
    routes["POST /api/account/code"] = () => json(200, { signedIn: true });
    const entered = await enter({ state: known({ needs: "code" }) });
    assert.ok(q(".acc-flat"), "no card: a page");
    assert.ok(!q(".acc-card"));
    assert.equal(q(".acc-flat-title")?.textContent, "Type the code");
    assert.match(text(), /One more thing\./);
    assert.ok(disabled(buttonNamed("Continue")), "not before the sixth");
    await typeInto(q(".acc-code input"), "418207");
    assert.deepEqual(sent("POST", "/api/account/code")?.body, { code: "418207", backup: false, trust: false });
    assert.match(
      q(".acc-flat-title")?.textContent ?? "",
      /Nitoba/,
      "the page greets the person while it opens the app",
    );
    await wait(500);
    assert.equal(entered.count, 1);
    await unmount();
    await enter({ state: known({ needs: "code" }) });
    await click(buttonNamed("Use a backup code"));
    assert.equal(q(".acc-flat-title")?.textContent, "Use a backup code");
    await click(buttonNamed("Lost the phone and the codes?"));
    assert.match(text(), /kinbot password --reset-2fa/);
    assert.ok(!q(".acc-flat"), "the way out is in the card");
  } finally {
    env.window.matchMedia = wide;
  }
});

test("forgot my password shows the command and takes no e-mail anywhere", async () => {
  await enter({ state: known() });
  await click(buttonNamed("Forgot my password"));
  assert.match(text(), /kinbot password/);
  assert.match(text(), /There's no e-mail/);
  assert.equal(calls.length, 0, "nothing was asked of the gateway");
  await click(buttonNamed("Back"));
  assert.ok(q("#acc-password"));
});

test("the sign-in speaks Portuguese, with the design's own lines", async () => {
  m.setLocale("pt-BR");
  await enter({ state: known() });
  assert.match(text(), /(Bom dia|Boa tarde|Boa noite), Nitoba/);
  assert.match(text(), /Só falta a sua senha\./);
  assert.match(text(), /A turma está dormindo\./);
  assert.ok(buttonNamed("Não é você? Entrar como outra pessoa"));
  assert.ok(buttonNamed("Esqueci a senha"));
  assert.match(text(), /Continuar conectado neste aparelho/);
});

// ---------- a new password ----------

test("a new password is saved from the link, and this device signs in with it", async () => {
  let saved = 0;
  routes["POST /api/account/password/reset"] = () => json(200, { ok: true });
  routes["POST /api/account/sign-in"] = () => json(200, { signedIn: true, needs: null });
  await mount(
    h(m.NewPassword, {
      token: "t".repeat(24),
      onBadLink() {},
      onSaved: (entered: boolean) => (saved += entered ? 1 : 100),
    }),
  );
  assert.match(text(), /Choose a new password/);
  assert.ok(disabled(buttonNamed("Save and sign in")!));
  await fill("acc-reset-password", "outra senha 22");
  await fill("acc-reset-repeat", "outra senha 22");
  await click(buttonNamed("Save and sign in")!);
  assert.deepEqual(calls.find((call) => call.url.endsWith("/password/reset"))?.body, {
    token: "t".repeat(24),
    password: "outra senha 22",
  });
  assert.deepEqual(calls.find((call) => call.url === "/api/account/sign-in")?.body, {
    password: "outra senha 22",
    remember: true,
  });
  assert.equal(saved, 1);
});

test("a link that went stale while the page was open sends the person to the page that says so", async () => {
  let bad = 0;
  routes["POST /api/account/password/reset"] = () => json(400, { error: "x", code: "bad-link" });
  await mount(h(m.NewPassword, { token: "t".repeat(24), onBadLink: () => bad++, onSaved() {} }));
  await fill("acc-reset-password", "outra senha 22");
  await fill("acc-reset-repeat", "outra senha 22");
  await click(buttonNamed("Save and sign in"));
  assert.equal(bad, 1);
});

// ---------- the gate ----------

const gate = async (legacy = "the old password page") => mount(h(m.AccountGate, { legacy: h("p", null, legacy) }));
const link = (kind: string, token = "abcdefghijklmnopqrstuvwx") => {
  env.window.history.replaceState(null, "", `/#${kind}=${token}`);
};

test("an install nobody set up, opened with no link, says how to get one and nothing else", async () => {
  routes["GET /api/account"] = () => json(200, state({ status: "setup", needs: "setup", known: null }));
  await gate();
  assert.match(text(), /This Kinbot isn't set up yet/);
  assert.match(text(), /kinbot setup-link/);
  assert.ok(!q("input"), "no form to fill");
});

test("the setup link takes out of the address bar at once, and opens the first step when the gateway accepts it", async () => {
  routes["GET /api/account"] = () => json(200, state({ status: "setup", needs: "setup", known: null }));
  routes["POST /api/account/link"] = () => json(200, { valid: true });
  link("setup");
  m.captureLink();
  assert.equal(env.window.location.hash, "", "the token left the address bar");
  assert.equal(env.window.sessionStorage.getItem("kinbot.account.link") !== null, true, "held for this tab");
  await gate();
  await act(async () => {
    await flush();
    await flush();
  });
  assert.ok(q('[data-testid="account-setup"]'));
  assert.deepEqual(calls.find((call) => call.url === "/api/account/link")?.body, {
    kind: "setup",
    token: "abcdefghijklmnopqrstuvwx",
  });
});

test("a setup link the gateway refuses says it is no good and how to get another", async () => {
  routes["GET /api/account"] = () => json(200, state({ status: "setup", needs: "setup", known: null }));
  routes["POST /api/account/link"] = () => json(200, { valid: false });
  link("setup");
  m.captureLink();
  await gate();
  await act(async () => {
    await flush();
    await flush();
  });
  assert.match(text(), /This link doesn't work anymore/);
  assert.match(text(), /kinbot setup-link/);
  assert.ok(!q("input"));
});

test("a setup link opened after the account exists says it was used and offers to sign in", async () => {
  routes["GET /api/account"] = () => json(200, state());
  link("setup");
  m.captureLink();
  await gate();
  assert.match(text(), /This link was already used/);
  await click(buttonNamed("Sign in"));
  assert.ok(q("#acc-password"));
  assert.equal(m.useLink.getState().link, null, "forgotten once seen");
});

test("a password link opens the new password page", async () => {
  routes["GET /api/account"] = () => json(200, state());
  routes["POST /api/account/link"] = () => json(200, { valid: true });
  link("password");
  m.captureLink();
  await gate();
  await act(async () => {
    await flush();
    await flush();
  });
  assert.match(text(), /Choose a new password/);
  assert.equal(calls.find((call) => call.url === "/api/account/link")?.body.kind, "password");
});

test("an account asks for the sign-in, and an install from before accounts keeps the page it had", async () => {
  routes["GET /api/account"] = () => json(200, state());
  await gate();
  assert.ok(q("#acc-password"));
  await unmount();
  m.resetAccountForTest();
  routes["GET /api/account"] = () => json(200, state({ status: "none", needs: null, known: null }));
  await gate();
  assert.match(text(), /the old password page/);
});

test("a gateway that can't read its account says so, and is not taken for a wrong connection", async () => {
  routes["GET /api/account"] = () => json(503, { error: "x", code: "account-unreadable", status: "unreadable" });
  await gate();
  assert.match(text(), /can't read its account/i);
  assert.match(text(), /newer Kinbot|damaged/);
  assert.ok(!q("input"));
});

test("a gateway closed because its secrets file is gone says that, in both languages (#170)", async () => {
  routes["GET /api/account"] = () =>
    json(503, { error: "x", code: "account-unreadable", status: "unreadable", reason: "secrets" });
  await gate();
  await act(() => flush());
  assert.match(text(), /Kinbot is closed.*kinbot doctor/s);
  assert.doesNotMatch(text(), /can't read its account/);
  assert.ok(!q("input"));
  await unmount();
  m.setLocale("pt-BR");
  await gate();
  await act(() => flush());
  assert.match(text(), /O Kinbot está fechado/);
  await unmount();
  m.setLocale("en");
});

test("no answer at all is a connection problem and nothing about signing in", async () => {
  await gate();
  assert.match(text(), /No connection/);
  assert.doesNotMatch(text(), /Password|Sign in/);
});
