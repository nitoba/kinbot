// The owner's account (issue #240): the routes and the store, with a clock the test moves. The gateway around them is in
// account-gateway.test.mts.
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { getMigrations } from "better-auth/db/migration";
import { authOptions } from "./account-auth.mts";
import { createAccount } from "./account.mts";
import { ACCOUNT_DB, AccountsTooNew, DAY, describeAgent, openAccountStore } from "./account-store.mts";
import { ANA, browser, totp } from "./account-testkit.mts";
import { createAccountRoutes } from "./routes/account.mts";
import { testDir } from "./testdirs.mts";

const CHROME = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0 Safari/537.36";

async function setup(
  t: TestContext,
  { firstStart = true, required = true, appPassword = "", in: signedInBefore = true, isolated = false } = {},
) {
  const keysDir = testDir("account-");
  const at = { offset: 0 };
  const now = () => Date.now() + at.offset;
  const ended: string[] = [];
  const names: string[] = [];
  let created = 0;
  const account = createAccount({
    keysDir,
    firstStart,
    required,
    now,
    onEnded: (list) => ended.push(...list.map((each) => each.pushEndpoint ?? "")),
  });
  const routes = createAccountRoutes({
    account,
    now,
    signedInBefore: async () => signedInBefore,
    appPasswordSet: async () => appPassword !== "",
    appPasswordMatches: async (given) => given === appPassword,
    onCreated: async () => void created++,
    onName: (name) => names.push(name),
    isolated: () => isolated,
    requireJson: (req) => {
      if (!req.headers["content-type"]?.startsWith("application/json"))
        throw Object.assign(new Error("json"), { status: 415 });
    },
    readBody: async (req) => {
      let text = "";
      for await (const chunk of req) text += chunk;
      return text ? JSON.parse(text) : {};
    },
    isHttps: (req) => req.headers["x-forwarded-proto"] === "https",
    send: (res, status, body, headers = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    },
  });
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, "http://x");
    if (url.pathname === "/stream") {
      account.hold(req, res);
      res.writeHead(200, { "content-type": "text/event-stream" });
      return void res.write("hello\n\n");
    }
    routes.handle(req, res, url).then(
      (done) => done || res.writeHead(404).end(),
      (error) => res.writeHead(error.status ?? 500).end(String(error.stack)),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    account.stop();
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const visit = (headers: Record<string, string> = {}) => browser(base, { "user-agent": CHROME, ...headers });
  return {
    account,
    keysDir,
    base,
    ended,
    names,
    visit,
    made: () => created,
    later: (ms: number) => (at.offset += ms),
    /** An account, and the browser that made it. */
    async owner({ remember = true } = {}) {
      const page = visit();
      const token = account.store.mintLink("setup");
      const made = await page.post("/api/account", { ...ANA, token, remember });
      assert.equal(made.status, 201, JSON.stringify(made.body));
      return page;
    },
    /** Two steps on, as the settings page turns them on. */
    async twoSteps(page: ReturnType<typeof browser>) {
      const begun = await page.post("/api/account/two-steps", { password: ANA.password });
      assert.equal(begun.status, 200, JSON.stringify(begun.body));
      const done = await page.post("/api/account/two-steps/confirm", { code: totp(begun.body.secret) });
      assert.equal(done.status, 200, JSON.stringify(done.body));
      return begun.body as { uri: string; secret: string; backupCodes: string[] };
    },
  };
}

/** The `Set-Cookie` of one of the account's cookies. */
const line = (answer: { set: string[] }, name: string) => answer.set.find((each) => each.includes(`.${name}=`))!;

// ---------- the store ----------

test("the store has the tables better-auth wants: nothing to add", async () => {
  const keysDir = testDir("account-schema-");
  const store = openAccountStore(keysDir);
  const { toBeCreated, toBeAdded } = await getMigrations(authOptions(store.db, "x".repeat(64), "kinbot"));
  assert.deepEqual([toBeCreated, toBeAdded], [[], []]);
  store.close();
});

test(
  "the file and SQLite's own beside it are closed to other users, and a link in its place is refused",
  {
    skip: process.platform === "win32",
  },
  () => {
    const keysDir = testDir("account-mode-");
    const store = openAccountStore(keysDir);
    store.setMeta("a", "b");
    for (const name of [ACCOUNT_DB, `${ACCOUNT_DB}-wal`, `${ACCOUNT_DB}-shm`])
      assert.equal(statSync(path.join(keysDir, name)).mode & 0o777, 0o600, name);
    store.close();
    const linked = testDir("account-link-");
    symlinkSync(path.join(keysDir, ACCOUNT_DB), path.join(linked, ACCOUNT_DB));
    assert.throws(() => openAccountStore(linked), /not a regular file/);
  },
);

test("a file a newer version made, or one that isn't a database, is refused, and left as it is", () => {
  const keysDir = testDir("account-new-");
  openAccountStore(keysDir).close();
  const db = new DatabaseSync(path.join(keysDir, ACCOUNT_DB));
  db.exec("PRAGMA user_version = 99");
  db.close();
  assert.throws(() => openAccountStore(keysDir), AccountsTooNew);
  const broken = testDir("account-broken-");
  const file = path.join(broken, ACCOUNT_DB);
  const text = "not a database, and long enough for SQLite to look at it ".repeat(20);
  writeFileSync(file, text);
  assert.throws(() => openAccountStore(broken));
  assert.equal(readFileSync(file, "utf8"), text);
});

test("a write checks the keys' folder first", () => {
  let checks = 0;
  const store = openAccountStore(testDir("account-check-"), { beforeWrite: () => void checks++ });
  const before = checks;
  store.setMeta("a", "b");
  store.mintLink("setup");
  assert.equal(checks, before + 2);
  store.close();
});

test("a device's browser and system, from what browsers say of themselves", () => {
  assert.deepEqual(describeAgent(CHROME), { browser: "Chrome", os: "Linux", phone: false });
  assert.deepEqual(
    describeAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 20_0 like Mac OS X) Version/20.0 Mobile/15E148 Safari/604.1"),
    { browser: "Safari", os: "iPhone", phone: true },
  );
  assert.deepEqual(describeAgent(null), { browser: null, os: null, phone: false });
});

// ---------- the first access ----------

test("a new install lets nobody in without its link, and says only that", async (t) => {
  const kit = await setup(t);
  const page = kit.visit();
  assert.deepEqual((await page.get("/api/account")).body, {
    status: "setup",
    signedIn: false,
    needs: "setup",
    known: null,
    person: null,
    canCreate: false,
    appPassword: false,
    insecure: false,
    retryAfterMs: 0,
  });
  assert.equal((await page.post("/api/account", ANA)).body.code, "not-set-up");
  assert.equal((await page.post("/api/account", { ...ANA, token: "guess" })).body.code, "bad-link");
  assert.equal((await page.post("/api/account/sign-in", ANA)).body.code, "not-set-up");
  assert.equal(kit.account.store.owner(), null);
});

test("an install stays not set up across restarts, until it has an account", () => {
  const keysDir = testDir("account-restart-");
  const open = (firstStart: boolean, required = true) => {
    const account = createAccount({ keysDir, firstStart, required });
    const status = account.status();
    account.stop();
    return status;
  };
  assert.equal(open(true), "setup");
  assert.equal(open(false), "setup");
  assert.equal(open(false, false), "none", "BOT_PASSWORD or KINBOT_ACCOUNT_SETUP=off");
  assert.equal(open(false), "setup", "and only while it is set");
});

test("the link makes the owner, once, and signs that browser in", async (t) => {
  const kit = await setup(t);
  const token = kit.account.store.mintLink("setup");
  const page = kit.visit();
  assert.deepEqual((await page.post("/api/account/link", { kind: "setup", token })).body, { valid: true });
  const made = await page.post("/api/account", { ...ANA, email: " Ana@Example.COM ", token });
  assert.equal(made.status, 201);
  assert.deepEqual([kit.made(), kit.names], [1, ["Ana"]]);
  const state = (await page.get("/api/account")).body;
  assert.equal(state.status, "ready");
  assert.equal(state.signedIn, true);
  assert.equal(state.person.email, "ana@example.com");
  assert.equal(state.person.role, "owner");
  assert.deepEqual((await page.post("/api/account/link", { kind: "setup", token })).body, { valid: false });
  assert.equal((await kit.visit().post("/api/account", { ...ANA, token })).body.code, "exists");
});

test("a link that expired, or that another replaced, opens nothing; its token is never on disk", async (t) => {
  const kit = await setup(t);
  const first = kit.account.store.mintLink("setup");
  assert.equal(Buffer.from(first, "base64url").length, 32);
  const second = kit.account.store.mintLink("setup");
  assert.equal((await kit.visit().post("/api/account", { ...ANA, token: first })).body.code, "bad-link");
  kit.later(DAY + 1000);
  assert.equal((await kit.visit().post("/api/account", { ...ANA, token: second })).body.code, "bad-link");
  for (const name of [ACCOUNT_DB, `${ACCOUNT_DB}-wal`]) {
    const text = readFileSync(path.join(kit.keysDir, name), "latin1");
    assert.ok(!text.includes(first) && !text.includes(second), name);
  }
  assert.equal(kit.account.store.owner(), null);
});

test("two people with the same link at the same moment: one owner", async (t) => {
  const kit = await setup(t);
  const token = kit.account.store.mintLink("setup");
  const answers = await Promise.all(
    Array.from({ length: 6 }, (_, i) =>
      kit.visit().post("/api/account", { ...ANA, name: `P${i}`, email: `p${i}@example.com`, token }),
    ),
  );
  assert.deepEqual(answers.map((each) => each.status).toSorted(), [201, 409, 409, 409, 409, 409]);
  assert.equal(kit.made(), 1);
});

test("a wrong field says which, and the link is still good", async (t) => {
  const kit = await setup(t);
  const token = kit.account.store.mintLink("setup");
  const page = kit.visit();
  for (const [field, value] of [
    ["name", "   "],
    ["name", "x".repeat(61)],
    ["name", "‮\u0000"],
    ["email", "ana"],
    ["email", "ana@example"],
    ["email", "á@example.com"],
    ["password", "short"],
    ["password", "x".repeat(129)],
    ["color", "javascript:1"],
  ])
    assert.equal((await page.post("/api/account", { ...ANA, token, [field]: value })).body.code, field, `${field}`);
  assert.equal((await page.post("/api/account", { ...ANA, token })).status, 201);
});

test("an install from before accounts: whoever is in makes it, confirming today's password, which can become theirs", async (t) => {
  const kit = await setup(t, { firstStart: false, appPassword: "the old password" });
  const page = kit.visit();
  const state = (await page.get("/api/account")).body;
  assert.deepEqual([state.status, state.needs, state.canCreate, state.appPassword], ["none", null, true, true]);
  const { password: _, ...fields } = ANA;
  assert.equal((await page.post("/api/account", { ...fields, password: "another one" })).body.code, "wrong");
  assert.equal((await page.post("/api/account", { ...fields, appPassword: "nope" })).status, 401);
  assert.equal((await page.post("/api/account", { ...fields, appPassword: "the old password" })).status, 201);
  const other = kit.visit();
  assert.equal(
    (await other.post("/api/account/sign-in", { email: ANA.email, password: "the old password" })).status,
    200,
  );
});

test("an install from before accounts: someone who isn't in can't make it, and one with no password just can", async (t) => {
  const shut = await setup(t, { firstStart: false, in: false, appPassword: "x" });
  assert.equal((await shut.visit().get("/api/account")).body.canCreate, false);
  assert.equal((await shut.visit().post("/api/account", { ...ANA, appPassword: "x" })).body.code, "signed-out");
  const open = await setup(t, { firstStart: false });
  assert.equal((await open.visit().post("/api/account", ANA)).status, 201);
});

// ---------- signing in ----------

test("a new device says e-mail and password; a known one, only the password", async (t) => {
  const kit = await setup(t);
  await kit.owner();
  const page = kit.visit();
  assert.equal((await page.get("/api/account")).body.needs, "sign-in");
  assert.equal((await page.get("/api/account")).body.known, null);
  assert.equal((await page.post("/api/account/sign-in", { password: ANA.password })).status, 401, "unknown device");
  const entered = await page.post("/api/account/sign-in", { email: "ANA@example.com", password: ANA.password });
  assert.deepEqual([entered.status, entered.body], [200, { signedIn: true, needs: null }]);
  await page.post("/api/account/sign-out");
  const state = (await page.get("/api/account")).body;
  assert.deepEqual([state.needs, state.known], ["password", { name: "Ana", color: "teal" }]);
  assert.ok(!JSON.stringify(state).includes(ANA.email), "never the e-mail before signing in");
  assert.equal((await page.post("/api/account/sign-in", { password: ANA.password })).status, 200);
  assert.equal(kit.account.store.devices().length, 2, "the same device, not a new one");
});

test("a wrong e-mail and a wrong password get the same answer, in the same time", async (t) => {
  const kit = await setup(t);
  await kit.owner();
  const ask = async (body: object, ip: string) => {
    const from = performance.now();
    const answer = await kit.visit({ "x-forwarded-for": ip }).post("/api/account/sign-in", body);
    return { ms: performance.now() - from, status: answer.status, body: JSON.stringify(answer.body) };
  };
  const times: Record<string, number[]> = { email: [], password: [] };
  for (let i = 0; i < 6; i++) {
    const email = await ask({ email: "nobody@example.com", password: ANA.password }, `10.0.1.${i}`);
    const password = await ask({ email: ANA.email, password: "wrong wrong" }, `10.0.2.${i}`);
    assert.deepEqual([email.status, email.body], [password.status, password.body]);
    times.email.push(email.ms);
    times.password.push(password.ms);
  }
  // Both hash a password (tens of ms). Skipping it would take about one.
  assert.ok(Math.min(...times.email) > Math.min(...times.password) / 3, JSON.stringify(times));
});

test("five wrong tries wait, with the time left, and never a device that signed in before", async (t) => {
  const kit = await setup(t);
  const known = await kit.owner();
  await known.post("/api/account/sign-out");
  const page = kit.visit();
  const wrong = { email: ANA.email, password: "wrong wrong" };
  for (let i = 0; i < 5; i++) assert.equal((await page.post("/api/account/sign-in", wrong)).status, 401);
  const blocked = await page.post("/api/account/sign-in", { ...wrong, password: ANA.password });
  assert.deepEqual([blocked.status, blocked.body.code], [429, "wait"]);
  assert.ok(blocked.body.retryAfterMs > 14 * 60_000 && blocked.body.retryAfterMs <= 15 * 60_000);
  assert.ok(Number(blocked.headers.get("retry-after")) > 0);
  assert.ok((await page.get("/api/account")).body.retryAfterMs > 0, "a reload still knows");
  assert.equal((await known.post("/api/account/sign-in", { password: ANA.password })).status, 200);
  kit.later(15 * 60_000 + 1000);
  assert.equal((await page.post("/api/account/sign-in", { ...wrong, password: ANA.password })).status, 200);
});

test("tries sent together can't all pass before one counts, and thirty from many addresses shut strangers out", async (t) => {
  const kit = await setup(t);
  const known = await kit.owner();
  const wrong = { email: ANA.email, password: "wrong wrong" };
  const together = await Promise.all(Array.from({ length: 12 }, () => kit.visit().post("/api/account/sign-in", wrong)));
  assert.equal(together.filter((each) => each.status === 401).length, 5);
  for (let i = 0; i < 25; i++)
    await kit.visit({ "x-forwarded-for": `10.9.0.${i}` }).post("/api/account/sign-in", wrong);
  const stranger = kit.visit({ "x-forwarded-for": "10.9.9.9" });
  assert.equal((await stranger.post("/api/account/sign-in", { email: ANA.email, password: ANA.password })).status, 429);
  await known.post("/api/account/sign-out");
  assert.equal((await known.post("/api/account/sign-in", { password: ANA.password })).status, 200);
});

test("the cookies: out of scripts' reach, Secure on https, 90 days only when asked to stay", async (t) => {
  const kit = await setup(t);
  await kit.owner();
  const enter = (headers: Record<string, string>, remember: boolean) =>
    kit.visit(headers).post("/api/account/sign-in", { email: ANA.email, password: ANA.password, remember });
  const stay = await enter({ "x-forwarded-proto": "https" }, true);
  for (const name of ["session", "device"])
    for (const part of ["HttpOnly", "SameSite=Lax", "Path=/", "Secure"])
      assert.ok(line(stay, name).includes(part), `${name} ${part}`);
  assert.match(line(stay, "session"), /Max-Age=7776000/);
  const leave = await enter({}, false);
  assert.doesNotMatch(line(leave, "session"), /Max-Age|Secure/);
  // The one that asks to stay undoes what the one before it said, with two steps as well.
  const page = kit.visit();
  const enterHere = (remember: boolean) =>
    page.post("/api/account/sign-in", { email: ANA.email, password: ANA.password, remember });
  const { secret } = await kit.twoSteps((await enterHere(true), page));
  for (const remember of [false, true, false]) {
    assert.equal((await enterHere(remember)).body.needs, "code");
    const entered = await page.post("/api/account/code", { code: totp(secret) });
    assert.equal(entered.status, 200);
    assert.equal(/Max-Age=7776000/.test(line(entered, "session")), remember, `remember ${remember}`);
  }
});

test("a session runs out on time, and starts over while it is used", async (t) => {
  const kit = await setup(t);
  const page = await kit.owner({ remember: false });
  const signedIn = async () => (await page.get("/api/account")).body.signedIn;
  for (let i = 0; i < 3; i++) {
    kit.later(DAY - 3600_000);
    assert.equal(await signedIn(), true, "used within the day");
  }
  kit.later(DAY + 1000);
  assert.equal(await signedIn(), false);
  const stays = kit.visit();
  await stays.post("/api/account/sign-in", { email: ANA.email, password: ANA.password, remember: true });
  kit.later(89 * DAY);
  assert.equal((await stays.get("/api/account")).body.signedIn, true);
  kit.later(91 * DAY);
  assert.equal((await stays.get("/api/account")).body.needs, "password");
});

test("plain http is flagged only over the network, and a page of another kind than JSON is refused", async (t) => {
  const kit = await setup(t);
  await kit.owner();
  assert.equal((await kit.visit().get("/api/account")).body.insecure, false, "this computer");
  const res = await fetch(`${kit.base}/api/account/sign-in`, { method: "POST", body: "{}" });
  assert.equal(res.status, 415);
});

test("the app's own old routes: sign in on a known device, sign out", async (t) => {
  const kit = await setup(t);
  const page = await kit.owner();
  assert.equal((await page.get("/api/logout")).status, 200);
  assert.equal((await page.get("/api/account")).body.signedIn, false);
  assert.equal((await page.post("/api/login", { password: ANA.password })).status, 200);
  assert.equal((await kit.visit().post("/api/login", { password: ANA.password })).status, 401);
});

// ---------- two steps ----------

test("two steps: begun, confirmed, asked for at sign-in, and a device can skip them for thirty days", async (t) => {
  const kit = await setup(t);
  const page = await kit.owner();
  assert.equal((await page.post("/api/account/two-steps", { password: "wrong wrong" })).status, 401);
  const begun = (await page.post("/api/account/two-steps", { password: ANA.password })).body;
  assert.match(begun.uri, /^otpauth:\/\/totp\/Kinbot/);
  assert.equal(begun.backupCodes.length, 10);
  assert.equal((await page.get("/api/account/me")).body.twoSteps.on, false, "not until a code confirms it");
  assert.equal((await page.post("/api/account/two-steps/confirm", { code: "000000" })).status, 401);
  assert.equal((await page.post("/api/account/two-steps/confirm", { code: totp(begun.secret) })).status, 200);
  assert.equal((await page.get("/api/account")).body.signedIn, true, "the session goes on");
  assert.deepEqual((await page.get("/api/account/me")).body.twoSteps, { on: true, backupCodesLeft: 10 });
  assert.equal((await page.post("/api/account/two-steps", { password: ANA.password })).body.code, "two-steps-on");

  const phone = kit.visit();
  const half = await phone.post("/api/account/sign-in", { email: ANA.email, password: ANA.password, remember: true });
  assert.deepEqual(half.body, { signedIn: false, needs: "code" });
  const state = (await phone.get("/api/account")).body;
  assert.deepEqual([state.signedIn, state.needs], [false, "code"], "a reload is still at the code");
  assert.equal((await phone.post("/api/account/code", { code: "000000" })).body.code, "wrong");
  const code = totp(begun.secret).replace(/^(\d{3})/, "$1 ");
  assert.equal((await phone.post("/api/account/code", { code, trust: true })).status, 200);
  await phone.post("/api/account/sign-out");
  const again = await phone.post("/api/account/sign-in", { password: ANA.password });
  assert.equal(again.body.signedIn, true, "trusted: no code");
  await phone.post("/api/account/sign-out");
  kit.account.store.endDevice(kit.account.store.devices().find((each) => !each.live)!.id);
  const forgotten = await phone.post("/api/account/sign-in", { email: ANA.email, password: ANA.password });
  assert.equal(forgotten.body.needs, "code", "ending a device takes its trust");
});

test("a clock half a minute off still works; minutes off doesn't", async (t) => {
  const kit = await setup(t);
  const { secret } = await kit.twoSteps(await kit.owner());
  for (const [seconds, status] of [
    [-30, 200],
    [30, 200],
    [-120, 401],
    [120, 401],
  ]) {
    const page = kit.visit({ "x-forwarded-for": `10.3.0.${200 + seconds}` });
    await page.post("/api/account/sign-in", { email: ANA.email, password: ANA.password });
    // The codes go by the real clock. Near the end of a half minute the next one could begin between the code and the answer, and the
    // sign-in above may take seconds on a busy computer: this is looked at now, and waited out.
    const left = 30_000 - (Date.now() % 30_000);
    if (left < 5_000) await new Promise((resolve) => setTimeout(resolve, left + 50));
    const answer = await page.post("/api/account/code", { code: totp(secret, Date.now() + seconds * 1000) });
    assert.equal(answer.status, status, `${seconds} s`);
  }
});

test("a backup code opens once; new ones replace them all", async (t) => {
  const kit = await setup(t);
  const page = await kit.owner();
  const { backupCodes } = await kit.twoSteps(page);
  const use = async (code: string) => {
    const device = kit.visit({ "x-forwarded-for": `10.4.0.${Math.floor(Math.random() * 250)}` });
    await device.post("/api/account/sign-in", { email: ANA.email, password: ANA.password });
    return (await device.post("/api/account/code", { code, backup: true })).status;
  };
  assert.equal(await use(backupCodes[0]), 200);
  assert.equal(await use(backupCodes[0]), 401);
  assert.equal((await page.get("/api/account/me")).body.twoSteps.backupCodesLeft, 9);
  assert.equal((await page.post("/api/account/two-steps/codes", { password: "wrong wrong" })).status, 401);
  const fresh = await page.post("/api/account/two-steps/codes", { password: ANA.password });
  assert.equal(fresh.body.backupCodes.length, 10);
  assert.equal(await use(backupCodes[1]), 401);
  assert.equal(await use(fresh.body.backupCodes[0]), 200);
});

test("a code needs the password before it, five wrong ones start over, and turning it off asks for the password", async (t) => {
  const kit = await setup(t);
  const page = await kit.owner();
  const { secret } = await kit.twoSteps(page);
  const stranger = kit.visit();
  assert.equal((await stranger.post("/api/account/code", { code: totp(secret) })).body.code, "code-expired");
  await stranger.post("/api/account/sign-in", { email: ANA.email, password: ANA.password });
  for (let i = 0; i < 5; i++)
    assert.equal((await stranger.post("/api/account/code", { code: "000000" })).body.code, "wrong");
  assert.equal((await stranger.post("/api/account/code", { code: totp(secret) })).status, 429);
  assert.equal((await page.delete("/api/account/two-steps", { password: "wrong wrong" })).status, 401);
  assert.equal((await page.delete("/api/account/two-steps", { password: ANA.password })).status, 200);
  assert.equal((await page.get("/api/account")).body.signedIn, true);
  assert.equal((await page.get("/api/account/me")).body.twoSteps.on, false);
  const later = kit.visit({ "x-forwarded-for": "10.5.0.1" });
  assert.equal(
    (await later.post("/api/account/sign-in", { email: ANA.email, password: ANA.password })).body.signedIn,
    true,
  );
});

// ---------- changes and devices ----------

test("nothing of the account's answers without a session", async (t) => {
  const kit = await setup(t);
  await kit.owner();
  const page = kit.visit();
  for (const answer of [
    await page.get("/api/account/me"),
    await page.patch("/api/account/me", { name: "Eve" }),
    await page.put("/api/account/password", { password: ANA.password, next: "another one" }),
    await page.post("/api/account/two-steps", { password: ANA.password }),
    await page.delete("/api/account/two-steps", { password: ANA.password }),
    await page.post("/api/account/two-steps/codes", { password: ANA.password }),
    await page.post("/api/account/sign-out-others"),
    await page.delete(`/api/account/devices/${kit.account.store.devices()[0].id}`),
  ])
    assert.deepEqual([answer.status, answer.body.code], [401, "signed-out"]);
  assert.equal(kit.account.store.devices().length, 1);
});

test("the name and colour change freely; the e-mail asks for the password", async (t) => {
  const kit = await setup(t);
  const page = await kit.owner();
  const named = await page.patch("/api/account/me", { name: "  Ana\nMaria ", color: "#FF8800" });
  assert.deepEqual([named.body.person.name, named.body.person.color], ["Ana Maria", "#FF8800"]);
  assert.deepEqual(kit.names, ["Ana", "Ana Maria"]);
  assert.equal((await page.patch("/api/account/me", { email: "new@example.com" })).status, 401);
  assert.equal(kit.account.store.owner()!.email, ANA.email);
  const changed = await page.patch("/api/account/me", { email: "new@example.com", password: ANA.password });
  assert.equal(changed.body.person.email, "new@example.com");
  assert.equal(
    (await kit.visit().post("/api/account/sign-in", { email: "new@example.com", password: ANA.password })).status,
    200,
  );
});

test("a new password asks for the old one, and ends the other devices only when told to", async (t) => {
  const kit = await setup(t);
  const page = await kit.owner();
  const other = kit.visit();
  await other.post("/api/account/sign-in", { email: ANA.email, password: ANA.password });
  const signedIn = async () => (await other.get("/api/account")).body.signedIn;
  const change = (password: string, next: string, signOutOthers?: boolean) =>
    page.put("/api/account/password", { password, next, signOutOthers });
  assert.equal((await change("wrong wrong", "second password")).status, 401);
  assert.equal((await change(ANA.password, "short")).body.code, "password");
  assert.equal((await change(ANA.password, "second password")).status, 200);
  assert.equal(await signedIn(), true);
  assert.equal((await change("second password", "third password", true)).status, 200);
  assert.equal(await signedIn(), false);
  assert.equal((await other.get("/api/account")).body.needs, "sign-in", "an ended device is a new one again");
  assert.equal((await page.get("/api/account")).body.signedIn, true);
});

test("the devices: named, this one marked, one ended or all the others, notifications with them", async (t) => {
  const kit = await setup(t);
  const page = await kit.owner();
  const phone = kit.visit({ "user-agent": "Mozilla/5.0 (Linux; Android 16) Chrome/143.0 Mobile Safari/537.36" });
  await phone.post("/api/account/sign-in", { email: ANA.email, password: ANA.password });
  const { devices } = (await page.get("/api/account/me")).body;
  assert.deepEqual(
    devices.map((each: any) => [each.current, each.browser, each.os, each.phone, each.signedIn]).toSorted(),
    [
      [false, "Chrome", "Android", true, true],
      [true, "Chrome", "Linux", false, true],
    ],
  );
  const there = devices.find((each: any) => !each.current);
  kit.account.store.notePush(there.id, "https://push.example/phone");
  const left = await page.delete(`/api/account/devices/${there.id}`);
  assert.equal(left.body.devices.length, 1);
  assert.deepEqual(kit.ended, ["https://push.example/phone"]);
  assert.equal((await phone.get("/api/account")).body.signedIn, false);
  await phone.post("/api/account/sign-in", { email: ANA.email, password: ANA.password });
  assert.equal((await page.post("/api/account/sign-out-others")).body.devices.length, 1);
  assert.equal((await phone.get("/api/account")).body.signedIn, false);
  await page.delete(`/api/account/devices/${devices.find((each: any) => each.current).id}`);
  assert.equal((await page.get("/api/account")).body.needs, "sign-in");
});

test("ending a device closes what it has open, at once, and nothing else", async (t) => {
  const kit = await setup(t);
  const page = await kit.owner();
  const phone = kit.visit();
  await phone.post("/api/account/sign-in", { email: ANA.email, password: ANA.password });
  const stream = async (visit: typeof page) => {
    const res = await fetch(`${kit.base}/stream`, {
      headers: { cookie: visit.cookie(), "x-kinbot-key": visit.key()! },
    });
    const reader = res.body!.getReader();
    await reader.read();
    const state = { open: true };
    const closed = reader.read().then(
      () => (state.open = false),
      () => (state.open = false),
    );
    return { state, closed };
  };
  const mine = await stream(page);
  const theirs = await stream(phone);
  const { devices } = (await page.get("/api/account/me")).body;
  await page.delete(`/api/account/devices/${devices.find((each: any) => !each.current).id}`);
  await theirs.closed;
  assert.deepEqual([theirs.state.open, mine.state.open], [false, true]);
  // One the CLI ended, or that ran out, is found within seconds.
  kit.later(100 * DAY);
  kit.account.sweepOpen();
  await mine.closed;
  assert.equal(mine.state.open, false);
});

test("isolation going on: this device gets new tokens, the old ones and the other devices are done", async (t) => {
  const kit = await setup(t);
  const page = await kit.owner();
  const copied = kit.visit();
  for (const [name, value] of page.jar) copied.jar.set(name, value);
  copied.setKey(page.key()); // the key too: both are new after this
  const other = kit.visit();
  await other.post("/api/account/sign-in", { email: ANA.email, password: ANA.password });
  const req = {
    headers: { cookie: page.cookie(), "x-kinbot-key": page.key() },
    socket: {},
  } as unknown as http.IncomingMessage;
  const renewed = kit.account.renew(req)!;
  page.setKey(renewed.key);
  for (const set of renewed.cookies) {
    const [name, ...rest] = set.split(";")[0].split("=");
    page.jar.set(name, rest.join("="));
  }
  for (const [who, expected] of [
    [page, true],
    [copied, false],
    [other, false],
  ] as const)
    assert.equal((await who.get("/api/account")).body.signedIn, expected);
  for (const [name, value] of page.jar) copied.jar.set(name, value);
  assert.equal((await copied.get("/api/account")).body.signedIn, false, "the new cookie with the old key");
});

// ---------- the forgotten password ----------

test("a password link: once, half an hour, every device out, two steps kept unless the link says otherwise", async (t) => {
  const kit = await setup(t);
  const page = await kit.owner();
  const { secret } = await kit.twoSteps(page);
  const reset = (token: string, password: string) =>
    kit.visit().post("/api/account/password/reset", { token, password });
  assert.equal((await reset("guess", "new password")).body.code, "bad-link");
  const first = kit.account.store.mintLink("password");
  assert.equal((await reset(first, "short")).body.code, "password", "and the link is still good");
  const halfway = kit.visit();
  assert.equal(
    (await halfway.post("/api/account/sign-in", { email: ANA.email, password: ANA.password })).body.needs,
    "code",
  );
  assert.equal((await reset(first, "new password")).status, 200);
  assert.equal((await halfway.post("/api/account/code", { code: totp(secret) })).body.code, "code-expired");
  assert.equal((await reset(first, "again again")).body.code, "bad-link");
  assert.equal((await page.get("/api/account")).body.signedIn, false);
  const enter = (password: string) => kit.visit().post("/api/account/sign-in", { email: ANA.email, password });
  assert.equal((await enter(ANA.password)).status, 401);
  assert.equal((await enter("new password")).body.needs, "code", "a link alone doesn't skip the second step");
  const late = kit.account.store.mintLink("password");
  kit.later(30 * 60_000 + 1000);
  assert.equal((await reset(late, "new password")).body.code, "bad-link");
  const both = kit.account.store.mintLink("password", { resetTwoSteps: true });
  assert.equal((await reset(both, "newer password")).status, 200);
  assert.equal((await enter("newer password")).body.signedIn, true);
});

test("a setup link never works as a password link, nor the other way", async (t) => {
  const kit = await setup(t);
  const setupToken = kit.account.store.mintLink("setup");
  assert.equal(
    (await kit.visit().post("/api/account/link", { kind: "password", token: setupToken })).body.valid,
    false,
  );
  await kit.owner();
  const passwordToken = kit.account.store.mintLink("password");
  assert.equal(
    (await kit.visit().post("/api/account/link", { kind: "setup", token: passwordToken })).body.valid,
    false,
  );
});

test("nothing secret reaches the log", async (t) => {
  const lines: string[] = [];
  for (const name of ["log", "warn", "error"] as const)
    t.mock.method(console, name, (...args: unknown[]) => void lines.push(args.map(String).join(" ")));
  const kit = await setup(t);
  const page = await kit.owner();
  const { secret } = await kit.twoSteps(page);
  const other = kit.visit();
  await other.post("/api/account/sign-in", { email: ANA.email, password: "wrong wrong" });
  await other.post("/api/account/sign-in", { email: ANA.email, password: ANA.password });
  await other.post("/api/account/code", { code: "123123" });
  await other.post("/api/account/code", { code: totp(secret) });
  const text = lines.join("\n");
  assert.ok(text.includes("[account]"), "wrong tries are logged");
  for (const word of [ANA.email, ANA.password, "wrong wrong", "123123", secret, ...page.jar.values()])
    assert.ok(!text.includes(word), word);
  assert.ok(existsSync(path.join(kit.keysDir, ACCOUNT_DB)));
});
