// The owner's account, the parts with no screen (issue #240): how a password is judged, when an e-mail is finished, how a wait,
// a time and a device are said, how many protections are on, and that every refusal the gateway can send has words in both
// languages. The one-use links: read from the address, taken out of it, held for this tab only.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { CATALOG } from "../../shared/i18n/catalog.mts";
import type { AccountDetails, AccountErrorCode } from "../../shared/account.mts";
import { setLocale } from "../src/lib/i18n.ts";
import {
  agoText,
  backupOf,
  connectedDevices,
  deviceName,
  digitsOf,
  emailCheck,
  errorText,
  helloText,
  nameOk,
  passwordOk,
  protectionOf,
  repeatWrong,
  rulesOf,
  strengthOf,
  waitText,
} from "../src/lib/kinbot/account/accountModel.ts";
import { AccountError } from "../src/lib/kinbot/account/accountApi.ts";
import { linkOfHash } from "../src/lib/kinbot/account/accountLink.ts";
import { isPersonalCache } from "../src/lib/kinbot/account/workerCaches.ts";
import { railOf, setupRail, progressOf, noLive } from "../src/lib/kinbot/onboardingModel.ts";
import { seedState } from "../../shared/onboarding.mts";

beforeEach(() => setLocale("en"));
afterEach(() => setLocale("en"));

test("a password is weak, short of a number, good or great, and the rules say which", () => {
  assert.equal(strengthOf(""), 0);
  assert.equal(strengthOf("short1"), 1);
  assert.equal(strengthOf("onlyletterslong"), 2);
  assert.equal(strengthOf("1234567890123"), 2);
  assert.equal(strengthOf("cafe com 2 paes"), 4);
  assert.equal(strengthOf("abcdefghi1"), 3);
  assert.deepEqual(rulesOf("abcdefghi1", ""), { length: true, mix: true, same: false });
  assert.deepEqual(rulesOf("abcdefghi1", "abcdefghi1"), { length: true, mix: true, same: true });
  assert.deepEqual(rulesOf("abc", "abc"), { length: false, mix: false, same: true });
  assert.ok(passwordOk("abcdefghi1"));
  assert.ok(!passwordOk("abcdefghij"));
  // A passphrase is strong by its length: it needs no number.
  assert.ok(passwordOk("correct horse battery staple"));
  assert.equal(strengthOf("correct horse battery"), 4);
  assert.equal(rulesOf("correct horse battery", "").mix, true);
  assert.ok(!passwordOk("correct horse staple".slice(0, 19)), "nineteen are not twenty");
  assert.ok(!passwordOk(`${"a1".repeat(70)}`), "longer than the gateway takes");
});

test("the repeat only complains when it stops being the start of the password", () => {
  assert.ok(!repeatWrong("secret-password", ""));
  assert.ok(!repeatWrong("secret-password", "secret"));
  assert.ok(repeatWrong("secret-password", "secrat"));
});

test("an e-mail is finished at the dot, and the gateway's own pattern has the last word", () => {
  assert.equal(emailCheck(""), "empty");
  assert.equal(emailCheck("nitoba"), "typing");
  assert.equal(emailCheck("nitoba@exemplo"), "incomplete");
  assert.equal(emailCheck("nitoba@exemplo."), "incomplete");
  assert.equal(emailCheck("nitoba@exemplo.com"), "ok");
  assert.equal(emailCheck(" nitoba@exemplo.com "), "ok");
  assert.equal(emailCheck("a..b@exemplo.com"), "incomplete");
  assert.ok(nameOk("Nitoba"));
  assert.ok(!nameOk("   "));
  assert.ok(!nameOk("x".repeat(61)));
});

test("a wait is counted as a clock, and a code is only its digits", () => {
  assert.equal(waitText(272_000), "4:32");
  assert.equal(waitText(59_100), "1:00");
  assert.equal(waitText(0), "0:00");
  assert.equal(digitsOf("418 207"), "418207");
  assert.equal(digitsOf("418-2079999"), "418207");
  assert.equal(backupOf("  7k2m-9q4x "), "7K2M-9Q4X");
});

test("the greeting follows the hour, in both languages", () => {
  assert.equal(helloText("Nitoba", 9), "Good morning, Nitoba");
  assert.equal(helloText("Nitoba", 15), "Good afternoon, Nitoba");
  assert.equal(helloText("Nitoba", 22), "Good evening, Nitoba");
  assert.equal(helloText("Nitoba", 3), "Good evening, Nitoba");
  setLocale("pt-BR");
  assert.equal(helloText("Nitoba", 9), "Bom dia, Nitoba");
  assert.equal(helloText("Nitoba", 22), "Boa noite, Nitoba");
});

test("a time ago is said in the page's words", () => {
  const now = Date.parse("2026-12-10T12:00:00Z");
  const ago = (ms: number) => agoText(new Date(now - ms).toISOString(), now);
  assert.equal(ago(10_000), "just now");
  assert.equal(ago(5 * 60_000), "5 minutes ago");
  assert.equal(ago(2 * 3_600_000), "2 hours ago");
  assert.equal(ago(6 * 86_400_000), "6 days ago");
  assert.equal(ago(95 * 86_400_000), "3 months ago");
  setLocale("pt-BR");
  assert.equal(ago(2 * 3_600_000), "há 2 horas");
  assert.equal(ago(10_000), "agora");
});

test("a device is called by its browser and system, or by what is known", () => {
  assert.equal(deviceName({ browser: "Chrome", os: "Linux", phone: false }), "Chrome on Linux");
  assert.equal(deviceName({ browser: null, os: "iPhone", phone: true }), "App on iPhone");
  assert.equal(deviceName({ browser: "Firefox", os: null, phone: false }), "Firefox");
  assert.equal(deviceName({ browser: null, os: null, phone: false }), "Unknown device");
  setLocale("pt-BR");
  assert.equal(deviceName({ browser: "Chrome", os: "Linux", phone: false }), "Chrome no Linux");
});

const device = (id: string, over: Partial<AccountDetails["devices"][number]> = {}) => ({
  id,
  current: false,
  signedIn: true,
  browser: "Chrome",
  os: "Linux",
  phone: false,
  address: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  lastSeenAt: "2026-12-10T10:00:00.000Z",
  ...over,
});
const details = (over: Partial<AccountDetails> = {}): AccountDetails => ({
  person: { id: "1", name: "Nitoba", email: "nitoba@exemplo.com", color: "green", role: "owner" },
  createdAt: "2026-12-01T00:00:00.000Z",
  passwordChangedAt: "2026-12-01T00:00:00.000Z",
  twoSteps: { on: false, backupCodesLeft: 0 },
  devices: [device("a", { current: true }), device("b")],
  ...over,
});

test("protection counts no forgotten device and the two steps, and is not good before the two steps are on", () => {
  const now = Date.parse("2026-12-10T12:00:00Z");
  const two = { twoSteps: { on: true, backupCodesLeft: 8 } };
  const devices = [device("a", { current: true }), device("b", { lastSeenAt: "2026-10-01T00:00:00.000Z" })];
  const seen = (over = {}) => {
    const { count, level } = protectionOf(details(over), now);
    return [count, level];
  };
  assert.deepEqual(seen(), [1, "basic"]);
  assert.deepEqual(seen({ devices }), [0, "weak"]);
  assert.deepEqual(seen({ devices, ...two }), [1, "good"]);
  assert.deepEqual(seen(two), [2, "great"]);
  assert.deepEqual(
    seen({ passwordChangedAt: "2020-01-01T00:00:00.000Z" }),
    [1, "basic"],
    "a password's age says nothing",
  );
  // A device that already ended is not forgotten, it is gone.
  const ended = details({
    devices: [device("a", { current: true }), device("b", { signedIn: false, lastSeenAt: "2026-01-01T00:00:00.000Z" })],
  });
  assert.equal(protectionOf(ended, now).devices, true);
});

test("connected devices leave out the ones signed out, this one first", () => {
  const list = connectedDevices(
    details({
      devices: [
        device("old", { lastSeenAt: "2026-12-01T00:00:00.000Z" }),
        device("gone", { signedIn: false }),
        device("me", { current: true, lastSeenAt: "2026-12-09T00:00:00.000Z" }),
        device("new"),
      ],
    }),
  );
  assert.deepEqual(
    list.map((entry) => entry.id),
    ["me", "new", "old"],
  );
});

const CODES: AccountErrorCode[] = [
  "wrong",
  "wait",
  "bad-link",
  "exists",
  "not-set-up",
  "no-account",
  "signed-out",
  "code-expired",
  "name",
  "email",
  "password",
  "color",
  "two-steps-on",
  "two-steps-off",
  "account-unreadable",
  "needs-account",
];

test("every refusal code has words, in English and in Portuguese, and none says which of e-mail or password was wrong", () => {
  for (const locale of ["en", "pt-BR"] as const) {
    setLocale(locale);
    const seen = new Set<string>();
    for (const code of CODES) {
      const text = errorText(new AccountError(code, 400, 272_000));
      assert.ok(text.length > 3, `${code} says something in ${locale}`);
      assert.ok(!text.includes("{"), `${code} has no hole left in ${locale}`);
      assert.notEqual(
        text,
        errorText(new AccountError("unknown", 500)),
        `${code} is not the plain "something went wrong"`,
      );
      seen.add(text);
    }
    assert.equal(seen.size, CODES.length, `every code has its own words in ${locale}`);
    assert.ok(errorText(new AccountError("network", 0)).length > 3);
    assert.ok(errorText(new Error("anything")).length > 3);
  }
  setLocale("en");
  assert.match(errorText(new AccountError("wait", 429, 272_000)), /4:32/);
  assert.doesNotMatch(errorText(new AccountError("wrong", 401)), /e-?mail|password/i);
  setLocale("pt-BR");
  assert.doesNotMatch(errorText(new AccountError("wrong", 401)), /e-?mail|senha/i);
});

const holes = (text: string) =>
  [...new Set([...text.matchAll(/\{(\w+)[,}]/g)].map((match) => match[1]))].toSorted().join(",");

test("the catalog has the words of the account in both languages, with the same holes", () => {
  const keys = Object.keys(CATALOG.en).filter((key) => key.startsWith("account."));
  assert.ok(keys.length > 150);
  for (const key of keys) {
    assert.ok((CATALOG["pt-BR"] as Record<string, string>)[key], `${key} in Portuguese`);
    assert.equal(
      holes((CATALOG["pt-BR"] as Record<string, string>)[key]!),
      holes((CATALOG.en as Record<string, string>)[key]!),
      key,
    );
  }
});

test("a one-use link is a hash of the two kinds and a token, and nothing else is one", () => {
  assert.deepEqual(linkOfHash("#setup=CIkwb5werN8I4O5at1l_i6WwrC3uz5G_fCrADk5v2GE"), {
    kind: "setup",
    token: "CIkwb5werN8I4O5at1l_i6WwrC3uz5G_fCrADk5v2GE",
  });
  assert.equal(linkOfHash("#password=abcdefghijklmnop")?.kind, "password");
  assert.equal(linkOfHash("#setup=short"), null);
  assert.equal(linkOfHash("#window=alpha"), null);
  assert.equal(linkOfHash("#setup=abcdefghijklmnop&x=1"), null);
  assert.equal(linkOfHash(""), null);
});

test("the service worker's caches about a person are the pictures and the share, never the shell", () => {
  assert.ok(isPersonalCache("bot-icons-scope1"));
  assert.ok(isPersonalCache("bot-share-target"));
  assert.ok(isPersonalCache("bot-page-key"));
  assert.ok(!isPersonalCache("bot-shell-abc123"));
  assert.ok(!isPersonalCache("bot-shell-state-scope1"));
});

test("with an account the rail starts with its step done, and the numbers go on from there", () => {
  const state = seedState("new", 0);
  const without = railOf(state, noLive);
  const withAccount = railOf(state, { ...noLive, account: true });
  assert.equal(withAccount.length, without.length + 1);
  assert.equal(withAccount[0]!.id, "account");
  assert.equal(withAccount[0]!.status, "done");
  assert.deepEqual(
    withAccount.map((item) => item.number),
    withAccount.map((_, index) => index + 1),
  );
  assert.equal(progressOf(state, { ...noLive, account: true }).total, progressOf(state, noLive).total + 1);
});

test("before there is an account the rail is the six steps of the design, the first one current", () => {
  const rail = setupRail();
  assert.equal(rail.length, 6);
  assert.equal(rail[0]!.id, "account");
  assert.equal(rail[0]!.status, "current");
  assert.deepEqual(
    rail.map((item) => item.id),
    ["account", "providers", "bot", "app", "notify", "ready"],
  );
  assert.ok(rail.slice(1).every((item) => item.status === "next"));
});
