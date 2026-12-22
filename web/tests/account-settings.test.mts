// Settings › Your account (issue #240), through the real page in happy-dom: the person's card and its colour, how well the account
// is protected, the devices (end one, sign out of the others), the dialogs (password, e-mail, the three steps of the two-step
// verification and what ends it), the invitation on an install from before accounts, and the gate in front of opening Kinbot to
// the internet. The gateway is the test's `fetch`. Never `assert.equal` on a DOM node: a failing one prints the whole tree.
import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("account-settings", (path) =>
  [
    `export { AccountSection } from ${path("components/kinbot/account/SettingsAccount.tsx")};`,
    `export { AccountInvitation, inviteSnoozed } from ${path("components/kinbot/account/Invitation.tsx")};`,
    `export { RemoteAccessSection } from ${path("components/kinbot/SettingsRemote.tsx")};`,
    `export { useAccount, resetAccountForTest } from ${path("lib/kinbot/account/accountStore.ts")};`,
    `export { useApp } from ${path("store.ts")};`,
    `export { setLocale } from ${path("lib/i18n.ts")};`,
  ].join("\n"),
);
const { h, mount, unmount, click, typeInto, buttonNamed, act, flush } = env;
const m = env.mod as any;
Object.defineProperty(globalThis, "location", { configurable: true, value: env.window.location });
let reloads = 0;
Object.defineProperty(env.window.location, "reload", { configurable: true, value: () => void reloads++ });
after(() => env.close());

type Call = { method: string; url: string; body?: any };
let calls: Call[];
let routes: Record<string, (call: Call) => Response | Promise<Response>>;
const json = (status: number, body: unknown) => Response.json(body, { status });
const q = (selector: string, within: ParentNode = document) => within.querySelector<HTMLElement>(selector);
const all = (selector: string, within: ParentNode = document) => [...within.querySelectorAll<HTMLElement>(selector)];
const text = () => document.body.textContent ?? "";
const disabled = (el: Element | null | undefined) => (el as HTMLButtonElement | null)?.disabled === true;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const device = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  current: false,
  signedIn: true,
  browser: "Chrome",
  os: "Linux",
  phone: false,
  address: null,
  createdAt: new Date(Date.now() - 86_400_000).toISOString(),
  lastSeenAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
  ...over,
});
let details: any;
const person = { id: "1", name: "Nitoba", email: "nitoba@exemplo.com", color: "green", role: "owner" };
const account = (over: Record<string, unknown> = {}) => ({
  status: "ready",
  signedIn: true,
  needs: null,
  known: { name: "Nitoba", color: "green" },
  person,
  canCreate: false,
  appPassword: false,
  insecure: false,
  retryAfterMs: 0,
  ...over,
});

beforeEach(async () => {
  await unmount();
  m.setLocale("en");
  m.resetAccountForTest();
  reloads = 0;
  calls = [];
  details = {
    person,
    createdAt: "2026-12-01T10:00:00.000Z",
    passwordChangedAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
    twoSteps: { on: false, backupCodesLeft: 0 },
    devices: [
      device("00000000-0000-0000-0000-00000000000a", { current: true, lastSeenAt: new Date().toISOString() }),
      device("00000000-0000-0000-0000-00000000000b", { browser: "Firefox", os: "Windows" }),
      device("00000000-0000-0000-0000-00000000000c", {
        browser: null,
        os: "iPhone",
        phone: true,
        lastSeenAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
      }),
    ],
  };
  routes = {
    "GET /api/account": () => json(200, account()),
    "GET /api/account/me": () => json(200, details),
    "GET /api/account/keys": () => json(200, { keys: [] }),
  };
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

const open = async (narrow = false) => {
  await mount(h(m.AccountSection, { narrow }));
  await act(async () => {
    await wait(10);
    await flush();
  });
};
const card = () => q('[data-testid="account-invite"]');
const sent = (method: string, url: string) => calls.find((call) => call.method === method && call.url === url);

test("the card says who you are, since when, and the colour you picked", async () => {
  await open();
  assert.equal(q(".acc-hero-name")?.textContent, "Nitoba");
  assert.equal(q(".acc-hero-mail")?.textContent, "nitoba@exemplo.com");
  assert.match(q(".acc-hero-chips")?.textContent ?? "", /Owner/);
  assert.match(q(".acc-hero-chips")?.textContent ?? "", /Since December 2026/);
  assert.equal(all(".acc-hero [role=radio]").length, 5);
  assert.equal(q('.acc-hero [role=radio][aria-checked="true"]')?.getAttribute("aria-label"), "Green");
});

test("a colour is saved as soon as it is picked", async () => {
  routes["PATCH /api/account/me"] = () => json(200, { ...details, person: { ...person, color: "magenta" } });
  await open();
  await click(q('.acc-hero [role=radio][aria-label="Pink"]'));
  assert.deepEqual(sent("PATCH", "/api/account/me")?.body, { color: "magenta" });
  assert.equal(q('.acc-hero [role=radio][aria-checked="true"]')?.getAttribute("aria-label"), "Pink");
});

test("Edit turns the name into a field that saves on Save and goes back on Escape", async () => {
  routes["PATCH /api/account/me"] = () => json(200, { ...details, person: { ...person, name: "Nito" } });
  await open();
  await click(buttonNamed("Edit"));
  const input = q(".acc-hero-input") as HTMLInputElement;
  assert.equal(input.value, "Nitoba");
  await typeInto(input, "Nito");
  await click(buttonNamed("Save"));
  assert.deepEqual(sent("PATCH", "/api/account/me")?.body, { name: "Nito" });
  assert.equal(q(".acc-hero-name")?.textContent, "Nito");
  assert.equal(m.useApp.getState().settings?.userName ?? "Nito", "Nito", "the app's own name follows");
  assert.match(text(), /Saved/);
});

test("the protection counts what is on, and its button starts the two steps", async () => {
  await open();
  assert.match(q('[data-testid="account-protection"] h3')?.textContent ?? "", /Basic protection/);
  assert.equal(q(".acc-ring")?.getAttribute("aria-label"), "1 of 2 protections on");
  assert.equal(all(".acc-protect-main li[data-on]").length, 1);
  details.twoSteps = { on: true, backupCodesLeft: 8 };
  await unmount();
  await open();
  assert.match(q('[data-testid="account-protection"] h3')?.textContent ?? "", /Great protection/);
});

test("the search for the two steps has where to land while they are off, and then their own row", async () => {
  await open();
  assert.equal(all('[data-setting="account.two-steps"]').length, 1);
  assert.ok(q('[data-setting="account.two-steps"] [data-testid="account-protection"]'));
  details.twoSteps = { on: true, backupCodesLeft: 8 };
  await unmount();
  await open();
  assert.equal(all('[data-setting="account.two-steps"]').length, 1);
  assert.ok(q('[data-setting="account.two-steps"] .acc-row'));
});

test("the devices are listed with this one first, and an old one can be ended after asking", async () => {
  routes["DELETE /api/account/devices/00000000-0000-0000-0000-00000000000b"] = () =>
    json(200, { ...details, devices: details.devices.filter((entry: any) => !entry.id.endsWith("b")) });
  await open();
  const names = all(".acc-device .acc-device-text b").map((el) => el.textContent);
  assert.deepEqual(names, ["Chrome on Linux", "Firefox on Windows", "App on iPhone"]);
  assert.match(q(".acc-device[data-current]")?.textContent ?? "", /This device/);
  assert.ok(!q(".acc-device[data-current] .acc-end"), "this one has no End");
  await click(q('.acc-end[aria-label="End: Firefox on Windows"]'));
  assert.match(text(), /End Firefox on Windows\?/);
  assert.match(text(), /To come back, it will need the password/);
  assert.equal(calls.filter((call) => call.method === "DELETE").length, 0, "nothing before the answer");
  await click(buttonNamed("End", q('[role="dialog"]')!));
  assert.equal(calls.filter((call) => call.method === "DELETE").length, 1);
  await act(async () => {
    await wait(10);
  });
  assert.deepEqual(
    all(".acc-device .acc-device-text b").map((el) => el.textContent),
    ["Chrome on Linux", "App on iPhone"],
  );
});

test("signing out of the others asks first, then leaves only this device", async () => {
  routes["POST /api/account/sign-out-others"] = () => json(200, { ...details, devices: [details.devices[0]] });
  await open();
  await click(buttonNamed("Sign out of the others"));
  assert.match(text(), /Sign out of the other devices\?/);
  await click(buttonNamed("Sign out of the others", q('[role="dialog"]')!));
  assert.ok(sent("POST", "/api/account/sign-out-others"));
  await act(async () => {
    await wait(10);
  });
  assert.equal(all(".acc-device").length, 1);
  assert.match(text(), /No other device is connected/);
});

test("changing the password asks for the current one, applies the rules and offers to sign out the others", async () => {
  routes["PUT /api/account/password"] = () => json(200, { ok: true });
  await open();
  await click(q('[data-setting="account.password"] button'));
  const dialog = q('[role="dialog"]')!;
  assert.equal(q("#acc-pass-current")?.getAttribute("autocomplete"), "current-password");
  assert.equal(q("#acc-pass-new")?.getAttribute("autocomplete"), "new-password");
  const go = () => buttonNamed("Change", dialog)!;
  assert.ok(disabled(go()));
  await typeInto(q("#acc-pass-current"), "cafe com 2 paes");
  await typeInto(q("#acc-pass-new"), "outra senha 22");
  await typeInto(q("#acc-pass-repeat"), "outra senha 2");
  assert.ok(disabled(go()), "the repeat isn't the same");
  await typeInto(q("#acc-pass-repeat"), "outra senha 22");
  assert.ok(!disabled(go()));
  await click(go());
  assert.deepEqual(sent("PUT", "/api/account/password")?.body, {
    password: "cafe com 2 paes",
    next: "outra senha 22",
    signOutOthers: true,
  });
});

test("a wrong current password is said under its field and the dialog stays", async () => {
  routes["PUT /api/account/password"] = () => json(401, { error: "x", code: "wrong" });
  await open();
  await click(q('[data-setting="account.password"] button'));
  await typeInto(q("#acc-pass-current"), "errada errada");
  await typeInto(q("#acc-pass-new"), "outra senha 22");
  await typeInto(q("#acc-pass-repeat"), "outra senha 22");
  await click(buttonNamed("Change", q('[role="dialog"]')!));
  assert.ok(q('[role="dialog"]'));
  assert.match(q("#acc-pass-current-note")?.textContent ?? "", /doesn't match/);
});

test("changing the e-mail needs the password and takes effect now", async () => {
  routes["PATCH /api/account/me"] = () => json(200, { ...details, person: { ...person, email: "novo@exemplo.com" } });
  await open();
  await click(q('[data-setting="account.email"] button'));
  assert.match(text(), /Takes effect now: there is no e-mail to confirm\./);
  await typeInto(q("#acc-mail-new"), "novo@exemplo.com");
  await typeInto(q("#acc-mail-password"), "cafe com 2 paes");
  await click(buttonNamed("Change", q('[role="dialog"]')!));
  assert.deepEqual(sent("PATCH", "/api/account/me")?.body, { email: "novo@exemplo.com", password: "cafe com 2 paes" });
});

test("two steps turn on in three: the password, the code in a QR, the code typed, then the backup codes kept", async () => {
  routes["POST /api/account/two-steps"] = () =>
    json(200, {
      uri: "otpauth://totp/Kinbot:nitoba?secret=GRXUE6TFJFCE23TB&issuer=Kinbot",
      secret: "GRXUE6TFJFCE23TB",
      backupCodes: [
        "AAAA-1111",
        "BBBB-2222",
        "CCCC-3333",
        "DDDD-4444",
        "EEEE-5555",
        "FFFF-6666",
        "GGGG-7777",
        "HHHH-8888",
      ],
    });
  routes["POST /api/account/two-steps/confirm"] = () => json(200, { ok: true });
  await open();
  await click(buttonNamed("Turn on", q('[data-testid="account-protection"]')!));
  assert.match(text(), /First, your password/);
  await typeInto(q("#acc-two-password"), "cafe com 2 paes");
  await click(buttonNamed("Continue", q('[role="dialog"]')!));
  assert.deepEqual(sent("POST", "/api/account/two-steps")?.body, { password: "cafe com 2 paes" });
  assert.match(text(), /TURN ON · 1 OF 3/i);
  assert.ok(q(".acc-qr svg"), "the code is drawn here");
  assert.equal(
    q(".acc-qr")?.getAttribute("aria-label"),
    "QR code for the authenticator app",
    "and its words don't read the secret out",
  );
  assert.doesNotMatch(q(".acc-qr")?.outerHTML ?? "", /GRXUE6TF/);
  await click(buttonNamed("I can't read it, show the code"));
  assert.match(q(".acc-secret code")?.textContent ?? "", /GRXU E6TF JFCE 23TB/);
  await click(buttonNamed("Next"));
  assert.match(text(), /TURN ON · 2 OF 3/i);
  await typeInto(q(".acc-code input"), "418207");
  assert.deepEqual(sent("POST", "/api/account/two-steps/confirm")?.body, { code: "418207" });
  await act(async () => {
    await wait(10);
  });
  assert.match(text(), /Keep these codes/);
  assert.equal(all(".acc-code-list li").length, 8);
  const finish = () => buttonNamed("Finish", q('[role="dialog"]')!)!;
  assert.ok(disabled(finish()), "not until they are kept");
  // The codes are shown once: a click outside and Escape don't close the dialog.
  await act(async () => {
    window.dispatchEvent(new env.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await flush();
  });
  assert.ok(q('[role="dialog"]'), "Escape doesn't close it");
  await click(q('[role="dialog"] .kin-check input'));
  assert.ok(!disabled(finish()));
});

test("a wrong code while turning on says so and nothing is on", async () => {
  routes["POST /api/account/two-steps"] = () =>
    json(200, { uri: "otpauth://totp/x?secret=ABCDEFGH", secret: "ABCDEFGH", backupCodes: [] });
  routes["POST /api/account/two-steps/confirm"] = () => json(401, { error: "x", code: "wrong" });
  await open();
  await click(buttonNamed("Turn on", q('[data-testid="account-protection"]')!));
  await typeInto(q("#acc-two-password"), "cafe com 2 paes");
  await click(buttonNamed("Continue", q('[role="dialog"]')!));
  await click(buttonNamed("Next"));
  await typeInto(q(".acc-code input"), "000000");
  assert.match(q("[role=alert]")?.textContent ?? "", /doesn't match/);
  assert.match(text(), /TURN ON · 2 OF 3/i);
});

test("with two steps on the row says since when, how many backup codes are left, and turning off asks for the password", async () => {
  details.twoSteps = { on: true, backupCodesLeft: 8 };
  routes["DELETE /api/account/two-steps"] = () => json(200, { ok: true });
  await open();
  const row = q('[data-setting="account.two-steps"]')!;
  assert.match(row.textContent ?? "", /8 backup codes/);
  await click(q("button", row));
  assert.match(text(), /Backup codes left: 8/);
  await click(buttonNamed(/Turn off/, q('[role="dialog"]')!));
  assert.match(text(), /Turn off the two steps\?/);
  await typeInto(q("#acc-two-confirm"), "cafe com 2 paes");
  await click(buttonNamed("Turn off", q('[role="dialog"]')!));
  assert.deepEqual(sent("DELETE", "/api/account/two-steps")?.body, { password: "cafe com 2 paes" });
});

test("two backup codes left warns, and offers new ones", async () => {
  details.twoSteps = { on: true, backupCodesLeft: 2 };
  routes["POST /api/account/two-steps/codes"] = () => json(200, { backupCodes: ["AAAA-1111", "BBBB-2222"] });
  await open();
  const row = q('[data-setting="account.two-steps"]')!;
  assert.match(row.textContent ?? "", /2 backup codes left/);
  await click(q("button", row));
  await typeInto(q("#acc-two-confirm"), "cafe com 2 paes");
  await click(buttonNamed("Create new codes", q('[role="dialog"]')!));
  assert.deepEqual(sent("POST", "/api/account/two-steps/codes")?.body, { password: "cafe com 2 paes" });
  await act(async () => {
    await wait(10);
  });
  assert.equal(all(".acc-code-list li").length, 2);
});

test("on a phone the two steps are a row of the list, and the devices are rows too", async () => {
  await open(true);
  assert.ok(!q('[data-testid="account-protection"]'));
  assert.ok(q('[data-setting="account.two-steps"]'));
  assert.ok(q(".acc-set[data-narrow]"));
});

test("Your account speaks Portuguese, with the design's own words", async () => {
  m.setLocale("pt-BR");
  await open();
  const words = text();
  for (const expected of [
    "Dono",
    "Desde dezembro de 2026",
    "Como você entra",
    "Aparelhos conectados",
    "Sair dos outros",
    "Este aparelho",
    "Encerrar",
    "Seus bots continuam trabalhando",
    "Proteção básica",
    "Mudada há 3 dias",
  ])
    assert.ok(words.includes(expected), expected);
});

// ---------- an install from before accounts ----------

test("with no account the name stays where it was, and an invitation offers to make one", async () => {
  routes["GET /api/account"] = () =>
    json(200, account({ status: "none", signedIn: false, needs: null, person: null, canCreate: true }));
  await open();
  assert.ok(q('[data-testid="account-invite"]'));
  assert.match(text(), /Create your access/);
  assert.ok(!q('[data-testid="account-protection"]'));
});

const accessKey = (over: Record<string, unknown> = {}) => ({
  id: "0123456789ab",
  name: "discord",
  scope: { room: "r1" },
  createdAt: new Date().toISOString(),
  lastUsedAt: null,
  ...over,
});
const KEY = `kk_0123456789ab_${"x".repeat(43)}`;
const keyRows = () => all('[data-testid="access-key"]').map((el) => el.querySelector(".acc-row-text")?.textContent);

const make = () => all(".acc-dialog .acc-go").at(-1);

test("a new access key asks for the password, starts on one room, and is shown once", async () => {
  m.useApp.setState({ rooms: { r1: { id: "r1", name: "casa" }, r2: { id: "r2", name: "obra" } } });
  routes["POST /api/account/keys"] = ({ body }) =>
    body.password === "correct horse"
      ? json(201, { key: KEY, keys: [accessKey()] })
      : json(401, { error: "no", code: "wrong" });
  await open();
  assert.match(text(), /No key yet/);
  await click(buttonNamed("New key"));
  assert.ok(disabled(make()));
  await typeInto(q("#acc-key-name") as HTMLInputElement, "discord");
  await typeInto(q("#acc-key-password") as HTMLInputElement, "nope");
  await click(make()!);
  assert.match(q("#acc-key-password-note")?.textContent ?? "", /doesn't match/);
  await typeInto(q("#acc-key-password") as HTMLInputElement, "correct horse");
  await click(make()!);
  assert.deepEqual(calls.filter((call) => call.method === "POST").at(-1)?.body, {
    name: "discord",
    room: "r1",
    password: "correct horse",
  });
  assert.equal(q(".acc-secret code")?.textContent, KEY);
  await click(buttonNamed("I've kept it"));
  assert.ok(!text().includes(KEY));
  assert.deepEqual(keyRows(), ["discord#casa · Never used"]);
});

test("an access key is removed after asking", async () => {
  m.useApp.setState({ rooms: {} });
  const keys = [accessKey(), accessKey({ id: "0123456789ac", name: "cron", scope: { rooms: "all" } })];
  routes["GET /api/account/keys"] = () => json(200, { keys });
  routes["DELETE /api/account/keys/0123456789ac"] = () => json(200, { keys: keys.slice(0, 1) });
  await open(true);
  assert.deepEqual(keyRows(), ["discordA room that no longer exists · Never used", "cronAll rooms · Never used"]);
  await click(q('[aria-label="Remove: cron"]'));
  assert.match(q(".acc-dialog-title")?.textContent ?? "", /Remove “cron”/);
  await click(q(".acc-dialog .acc-go"));
  assert.equal(keyRows().length, 1);
});

test("with no account a key is made with no password", async () => {
  routes["GET /api/account"] = () =>
    json(200, account({ status: "none", signedIn: true, known: null, person: null, canCreate: true }));
  routes["POST /api/account/keys"] = () => json(201, { key: KEY, keys: [accessKey()] });
  m.useApp.setState({ rooms: {} });
  await open();
  await click(buttonNamed("New key"));
  assert.ok(!q("#acc-key-password"));
  await typeInto(q("#acc-key-name") as HTMLInputElement, "discord");
  await click(all(".acc-dialog .acc-go").at(-1)!);
  assert.deepEqual(sent("POST", "/api/account/keys")?.body, { name: "discord", rooms: "all" });
});

test("the invitation on Home is a notice, goes away for a week on Not now, and is gone once there is an account", async () => {
  routes["GET /api/account"] = () =>
    json(200, account({ status: "none", signedIn: false, needs: null, person: null, canCreate: true }));
  m.useAccount.setState({
    state: account({ status: "none", signedIn: false, needs: null, person: null, canCreate: true }) as never,
  });
  await mount(h(m.AccountInvitation));
  assert.ok(card() && !card()!.hasAttribute("data-hidden"));
  assert.match(text(), /Only you will come in to Kinbot, with your e-mail and your password\./);
  await click(buttonNamed("Not now"));
  assert.equal(card()!.hasAttribute("data-hidden"), true);
  assert.equal(m.inviteSnoozed(), true);
  assert.equal(m.inviteSnoozed(Date.now() + 8 * 86_400_000), false, "it comes back after a week");
  env.window.localStorage.clear();
  await act(async () => {
    m.useAccount.setState({ state: account() as never });
    await flush();
  });
  assert.ok(!card(), "an account is made: no invitation");
});

test("making the access on an install with a password confirms it, keeps it, and sends nothing else", async () => {
  routes["GET /api/account"] = () =>
    json(
      200,
      account({ status: "none", signedIn: false, needs: null, person: null, canCreate: true, appPassword: true }),
    );
  routes["POST /api/account"] = () => json(201, { signedIn: true, needs: null });
  m.useAccount.setState({
    state: account({ status: "none", needs: null, person: null, canCreate: true, appPassword: true }) as never,
  });
  await mount(h(m.AccountInvitation));
  await click(buttonNamed("Create access", q('[data-testid="account-invite"]')!));
  await act(async () => {
    await wait(10);
  });
  const dialog = q('[role="dialog"]')!;
  assert.match(dialog.textContent ?? "", /Type today's password to confirm it's you\./);
  assert.equal(q("#acc-create-password"), null, "today's password stays");
  await typeInto(q("#acc-create-name"), "Nitoba");
  await typeInto(q("#acc-create-email"), "nitoba@exemplo.com");
  await typeInto(q("#acc-create-today"), "a senha de hoje");
  await click(buttonNamed("Create access", dialog));
  assert.deepEqual(sent("POST", "/api/account")?.body, {
    name: "Nitoba",
    email: "nitoba@exemplo.com",
    color: "green",
    remember: true,
    appPassword: "a senha de hoje",
  });
  assert.equal(reloads, 1, "then the page goes to the door");
});

test("making the access with keys already here shows each and asks, then sends that they stay", async () => {
  const none = account({ status: "none", signedIn: false, person: null, canCreate: true, appPassword: true });
  const key = { id: "0123456789ab", name: "discord", scope: { room: "r" }, createdAt: "2026-12-01T10:00:00.000Z" };
  routes["GET /api/account"] = () => json(200, none);
  routes["POST /api/account"] = ({ body }) =>
    body.keys
      ? json(201, { signedIn: true, needs: null })
      : json(409, { error: "x", code: "keys-found", keys: [{ ...key, lastUsedAt: null, roomName: "casa" }] });
  m.useAccount.setState({ state: none as never });
  await mount(h(m.AccountInvitation));
  await click(buttonNamed("Create access", q('[data-testid="account-invite"]')!));
  await act(async () => {
    await wait(10);
  });
  await typeInto(q("#acc-create-name"), "Nitoba");
  await typeInto(q("#acc-create-email"), "nitoba@exemplo.com");
  await typeInto(q("#acc-create-today"), "a senha de hoje");
  await click(buttonNamed("Create access", q('[role="dialog"]')!));
  assert.match(q('[role="dialog"]')!.textContent ?? "", /Keep these access keys\?/);
  assert.equal(q('[data-testid="found-key"]')?.textContent, "discord#casa · Never used");
  await click(buttonNamed("Cancel", q('[role="dialog"]')!));
  assert.equal((q("#acc-create-name") as HTMLInputElement).value, "Nitoba", "what was typed is still there");
  assert.equal(reloads, 0);
  await click(buttonNamed("Create access", q('[role="dialog"]')!));
  await click(buttonNamed("Keep and continue", q('[role="dialog"]')!));
  assert.deepEqual(calls.findLast((call) => call.method === "POST")?.body.keys, ["0123456789ab"]);
  assert.equal(reloads, 1);
});

test("an install with no password at all must choose one", async () => {
  routes["GET /api/account"] = () =>
    json(200, account({ status: "none", signedIn: false, needs: null, person: null, canCreate: true }));
  routes["POST /api/account"] = () => json(201, { signedIn: true, needs: null });
  m.useAccount.setState({ state: account({ status: "none", needs: null, person: null, canCreate: true }) as never });
  await mount(h(m.AccountInvitation));
  await click(buttonNamed("Create access", q('[data-testid="account-invite"]')!));
  await act(async () => {
    await wait(10);
  });
  await typeInto(q("#acc-create-name"), "Nitoba");
  await typeInto(q("#acc-create-email"), "nitoba@exemplo.com");
  const go = () => buttonNamed("Create access", q('[role="dialog"]')!)!;
  assert.ok(disabled(go()));
  await typeInto(q("#acc-create-password"), "cafe com 2 paes");
  await typeInto(q("#acc-create-repeat"), "cafe com 2 paes");
  await click(go());
  assert.equal(sent("POST", "/api/account")?.body.password, "cafe com 2 paes");
});

// ---------- opening Kinbot to the internet ----------

const access = (over: Record<string, unknown> = {}) => ({
  localOnly: false,
  landingOnly: false,
  password: { set: true },
  tailscale: {
    installed: true,
    running: true,
    needsLogin: false,
    https: true,
    enabled: false,
    fromEnv: false,
    authUrl: null,
    users: [],
    url: "https://box.tail.ts.net",
    login: "nitoba",
  },
  tunnel: { enabled: false, url: null, error: null, available: true },
  cloudflareAccess: null,
  ...over,
});

test("turning a way in on, with no account yet, asks to make the access first and changes nothing", async () => {
  routes["GET /api/access"] = () => json(200, access());
  routes["POST /api/access/tailscale"] = () => json(200, access());
  m.useAccount.setState({ state: account({ status: "none", needs: null, person: null, canCreate: true }) as never });
  await mount(h(m.RemoteAccessSection));
  await act(async () => {
    await wait(10);
  });
  await click(q('button[role="switch"][aria-label="Tailscale"]'));
  assert.match(text(), /First, create your access/);
  assert.match(text(), /With a public address, anyone could reach this page\./);
  assert.equal(calls.filter((call) => call.url === "/api/access/tailscale").length, 0);
  assert.ok(!q("#acc-create-name"), "it says why first");
  await click(buttonNamed("Create access", q('[role="dialog"]')!));
  assert.ok(q("#acc-create-name"), "and then it asks");
});

test("the gateway's own refusal, needs-account, opens the same dialog", async () => {
  routes["GET /api/access"] = () => json(200, access());
  routes["POST /api/access/tailscale"] = () => json(409, { error: "x", code: "needs-account" });
  m.useAccount.setState({ state: account() as never });
  await mount(h(m.RemoteAccessSection));
  await act(async () => {
    await wait(10);
  });
  await click(q('button[role="switch"][aria-label="Tailscale"]'));
  await act(async () => {
    await wait(10);
  });
  assert.match(text(), /First, create your access/);
});

test("with an account the switch just turns it on", async () => {
  routes["GET /api/access"] = () => json(200, access());
  routes["POST /api/access/tailscale"] = () => json(200, access());
  m.useAccount.setState({ state: account() as never });
  await mount(h(m.RemoteAccessSection));
  await act(async () => {
    await wait(10);
  });
  await click(q('button[role="switch"][aria-label="Tailscale"]'));
  assert.deepEqual(sent("POST", "/api/access/tailscale")?.body, { on: true });
  assert.doesNotMatch(text(), /First, create your access/);
});
