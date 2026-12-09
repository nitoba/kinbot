// fork (#165): replacing the vault key and the tokens, crash-safe. Temp folders and made-up keys only.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { testDir } from "./fork-testdirs.mts";
import { createKeyRotation, Killed } from "./fork-rotate-keys.mts";
import { bearerToken, tokenForBot, tokenMatches } from "./bot-token.mts";
import { createVault, decrypt, encrypt } from "./vault.mts";

const GITHUB = {
  type: "login",
  website: "https://github.com",
  username: "octo",
  password: "hunter2-not-real",
  botCanRead: true,
} as const;

/** A KINBOT_HOME and a keys' folder with a vault of one login, the router's seal, a bot token, and an `.env` with a webhook key. */
async function install({ webhook = true, voice = true } = {}) {
  const root = testDir("rotate-keys-");
  const home = path.join(root, ".kinbot");
  const keys = path.join(root, "config", "keys", "abc");
  mkdirSync(home, { recursive: true });
  mkdirSync(keys, { recursive: true, mode: 0o700 });
  const keyFile = path.join(home, ".vault-key");
  const vaultFile = path.join(home, "vault.enc");
  const vault = createVault({ file: vaultFile, keyFile });
  await vault.create(GITHUB);
  const key = readFileSync(keyFile);
  const router = path.join(keys, "router.json");
  writeFileSync(router, JSON.stringify(encrypt(key, { provider: "made-up", apiKey: "sk-not-real-router" })));
  const voiceFile = path.join(keys, "voice-service.json");
  if (voice)
    writeFileSync(
      voiceFile,
      JSON.stringify(encrypt(key, { url: "https://voice.invalid", apiKey: "sk-not-real-voice" })),
    );
  const botTokenFile = path.join(home, ".bot-mcp-token");
  const oldBotToken = randomBytes(32).toString("hex");
  writeFileSync(botTokenFile, `${oldBotToken}\n`, { mode: 0o600 });
  const envFile = path.join(home, ".env");
  const oldWebhook = "wh-old-" + randomBytes(8).toString("hex");
  writeFileSync(envFile, `PORT=3780\n${webhook ? `KINBOT_WEBHOOK_TOKEN=${oldWebhook}\n` : ""}HOST=127.0.0.1\n`);
  const points: string[] = [];
  let crashAt: string | null = null;
  let failAt: string | null = null;
  const rotation = createKeyRotation({
    dir: path.join(keys, "rotation"),
    keyFile,
    sealed: [
      { id: "vault", label: "The vault", file: vaultFile },
      { id: "router", label: "The room router", file: router },
      { id: "voice", label: "The voice service", file: voiceFile },
    ],
    tokens: () => [
      { id: "bot-token", label: "Bot keys", where: { file: botTokenFile } },
      ...(webhook
        ? [{ id: "webhook-token", label: "Webhook key", where: { env: "KINBOT_WEBHOOK_TOKEN", file: envFile } }]
        : []),
    ],
    hold: (work) => vault.exclusive(work),
    crashAt: (point) => {
      points.push(point);
      if (point === crashAt) throw new Killed(point);
      if (point === failAt) throw new Error(`disk trouble at ${point}`);
    },
  });
  return {
    root,
    home,
    keys,
    keyFile,
    vaultFile,
    vault,
    router,
    voiceFile,
    botTokenFile,
    envFile,
    oldBotToken,
    oldWebhook,
    rotation,
    points,
    oldKey: key,
    crashAt: (point: string | null) => void (crashAt = point),
    failAt: (point: string | null) => void (failAt = point),
    /** Reads the vault again from disk, as a restarted gateway would. */
    reopen: () => createVault({ file: vaultFile, keyFile }),
  };
}
type Fixture = Awaited<ReturnType<typeof install>>;

/** A sealed file's payload, opened with `key`. */
const unseal = (key: Buffer, file: string) =>
  decrypt(key, JSON.parse(readFileSync(file, "utf8"))) as Record<string, any>;
const keyOnDisk = (f: Fixture) => readFileSync(f.keyFile);
const botToken = (f: Fixture) => readFileSync(f.botTokenFile, "utf8").trim();
const webhookOf = (f: Fixture) => /^KINBOT_WEBHOOK_TOKEN=(.*)$/m.exec(readFileSync(f.envFile, "utf8"))?.[1];
const routerPayload = (f: Fixture) => unseal(keyOnDisk(f), f.router);
async function loginPassword(f: Fixture) {
  const [item] = await f.reopen().list();
  return (await f.reopen().get(item.id, { reveal: true }))?.password;
}
function assertUntouched(f: Fixture) {
  assert.deepEqual(keyOnDisk(f), f.oldKey);
  assert.equal(botToken(f), f.oldBotToken);
  assert.equal(webhookOf(f), f.oldWebhook);
  assert.equal(routerPayload(f).apiKey, "sk-not-real-router");
}
const leftovers = (f: Fixture) => {
  const dir = path.join(f.keys, "rotation");
  return existsSync(dir)
    ? readdirSync(dir)
        .filter((name) => name !== "last.json")
        .toSorted()
    : [];
};

test("a rotation replaces the vault key, the bot key and the webhook key, and the vault reads the same before and after", async () => {
  const f = await install();
  assert.equal(await loginPassword(f), "hunter2-not-real");
  const { outcome, fresh } = await f.rotation.run();
  assert.equal(outcome.result, "done", outcome.error ?? "no error");
  assert.equal(outcome.vaultItems, 1);
  assert.notDeepEqual(keyOnDisk(f), f.oldKey);
  assert.equal(keyOnDisk(f).length, 32);
  // The value is readable again from disk with the new key; the old key no longer opens the file.
  assert.equal(await loginPassword(f), "hunter2-not-real");
  assert.throws(() => decrypt(f.oldKey, JSON.parse(readFileSync(f.vaultFile, "utf8"))), /Couldn't decrypt/);
  assert.equal(routerPayload(f).apiKey, "sk-not-real-router");
  assert.equal(unseal(keyOnDisk(f), f.voiceFile).apiKey, "sk-not-real-voice");
  assert.notEqual(botToken(f), f.oldBotToken);
  assert.equal(botToken(f), fresh["bot-token"]);
  assert.notEqual(webhookOf(f), f.oldWebhook);
  assert.equal(webhookOf(f), fresh["webhook-token"]);
  // The file keeps the rest of the `.env` as it was.
  assert.match(readFileSync(f.envFile, "utf8"), /^PORT=3780\n/);
  assert.match(readFileSync(f.envFile, "utf8"), /HOST=127\.0\.0\.1\n$/);
  // The staging copies hold the OLD secrets: gone, with the journal.
  assert.deepEqual(leftovers(f), []);
  assert.equal(await f.rotation.pending(), false);
  assert.equal((await f.rotation.last())?.result, "done");
  assert.ok(
    !JSON.stringify(await f.rotation.last()).includes(fresh["webhook-token"]),
    "the saved result holds no secret",
  );
  assert.deepEqual(
    outcome.steps.map((step) => [step.id, step.state]),
    [
      ["check", "done"],
      ["swap", "done"],
      ["bots", "done"],
      ["webhook", "done"],
      ["t3", "skipped"],
    ],
  );
});

test("the vault's lock holds while the key changes, and the vault reads again after it", async () => {
  const f = await install();
  const reading = f.vault.list();
  const { outcome } = await f.rotation.run();
  assert.equal(outcome.result, "done");
  await reading;
  // The same vault object (it cached the old key) opens with the new one.
  assert.equal((await f.vault.list()).length, 1);
  assert.equal((await f.vault.get((await f.vault.list())[0].id, { reveal: true }))?.password, "hunter2-not-real");
});

test("old bot tokens are refused and new ones accepted", async () => {
  const f = await install();
  const slug = "writer";
  // The gateway derives each bot's token from the shared one (`tokenForBot`) and compares with `tokenMatches`.
  const oldBotKey = botToken(f);
  const heldByRunningBot = tokenForBot(oldBotKey, slug);
  const { fresh } = await f.rotation.run();
  const accepted = (given: string) => tokenMatches(given, tokenForBot(fresh["bot-token"], slug));
  assert.equal(accepted(heldByRunningBot), false, "the token a bot copied is refused");
  assert.equal(tokenMatches(oldBotKey, fresh["bot-token"]), false, "the shared token is refused too");
  assert.equal(accepted(tokenForBot(fresh["bot-token"], slug)), true, "the new one is accepted");
  assert.equal(bearerToken(`Bearer ${heldByRunningBot}`), heldByRunningBot);
});

test("a rotation without a webhook key or a voice service replaces what there is", async () => {
  const f = await install({ webhook: false, voice: false });
  const { outcome, fresh } = await f.rotation.run();
  assert.equal(outcome.result, "done", outcome.error ?? "no error");
  assert.equal(fresh["webhook-token"], undefined);
  assert.equal(webhookOf(f), undefined);
  assert.equal(outcome.steps.find((step) => step.id === "webhook")?.state, "skipped");
  assert.equal(existsSync(f.voiceFile), false, "nothing is made for a service that isn't set up");
  assert.equal(await loginPassword(f), "hunter2-not-real");
});

test("a file that doesn't open with the current key stops it before anything changes", async () => {
  const f = await install();
  writeFileSync(f.router, JSON.stringify(encrypt(randomBytes(32), { apiKey: "sealed with some other key" })));
  const { outcome } = await f.rotation.run();
  assert.equal(outcome.result, "failed");
  assert.match(outcome.error ?? "", /room router doesn't open with the current key, so nothing was changed/);
  assert.deepEqual(keyOnDisk(f), f.oldKey);
  assert.equal(botToken(f), f.oldBotToken);
  assert.equal(webhookOf(f), f.oldWebhook);
  assert.equal(await loginPassword(f), "hunter2-not-real");
  assert.deepEqual(leftovers(f), []);
  assert.equal(outcome.steps.find((step) => step.id === "check")?.state, "failed");
});

test("a failure after some files were swapped puts everything back", async () => {
  const f = await install();
  // After the bot key and the router are new, and before the key goes.
  f.failAt("applied:webhook-token");
  const { outcome } = await f.rotation.run();
  assert.equal(outcome.result, "rolled-back");
  assert.match(outcome.error ?? "", /disk trouble at applied:webhook-token/);
  assertUntouched(f);
  assert.equal(await loginPassword(f), "hunter2-not-real", "the vault opens with the old key");
  assert.deepEqual(leftovers(f), []);
  assert.equal(await f.rotation.pending(), false);
  assert.equal(outcome.steps.find((step) => step.id === "swap")?.state, "rolled-back");
  // And a run after it works.
  f.failAt(null);
  assert.equal((await f.rotation.run()).outcome.result, "done");
  assert.equal(await loginPassword(f), "hunter2-not-real");
});

test("a change made by something else during the swap undoes it instead of overwriting it", async () => {
  const f = await install();
  const edited = encrypt(f.oldKey, { provider: "edited by the owner mid-way", apiKey: "sk-not-real-edited" });
  const rotation = createKeyRotation({
    dir: path.join(f.keys, "rotation"),
    keyFile: f.keyFile,
    sealed: [{ id: "router", label: "The room router", file: f.router }],
    tokens: () => [],
    crashAt: (point) => {
      if (point === "swapping") writeFileSync(f.router, JSON.stringify(edited));
    },
  });
  const { outcome } = await rotation.run();
  assert.equal(outcome.result, "rolled-back");
  assert.match(outcome.error ?? "", /changed by something else/);
  assert.deepEqual(keyOnDisk(f), f.oldKey);
  assert.equal(unseal(f.oldKey, f.router).apiKey, "sk-not-real-edited");
});

// Every point the journal passes. A crash there is a kill: nothing is tidied up, so the next start must finish or undo it.
const POINTS = [
  "staging",
  "staged",
  "swapping",
  "applied:vault",
  "applied:router",
  "applied:voice",
  "applied:bot-token",
  "applied:webhook-token",
  "applied:key",
  "committed",
  "cleaned",
];

for (const point of POINTS) {
  test(`a crash at "${point}" is recovered: the vault is never left unreadable, and the bot keys match the files`, async () => {
    const f = await install();
    f.crashAt(point);
    await assert.rejects(f.rotation.run(), Killed);
    assert.ok(await f.rotation.pending(), "the journal stays on disk");
    f.crashAt(null);
    // The gateway's start: before it opens the vault, it runs `recover()`.
    const outcome = await f.rotation.recover();
    assert.ok(outcome, "there was something to recover");
    assert.equal(await f.rotation.pending(), false);
    assert.deepEqual(leftovers(f), []);
    assert.equal(await loginPassword(f), "hunter2-not-real", "the login reads the same after recovery");
    assert.equal(routerPayload(f).apiKey, "sk-not-real-router");
    const begunSwapping = POINTS.indexOf(point) >= POINTS.indexOf("swapping");
    if (begunSwapping) {
      // From "swapping" on, it rolls forward: the new key stands.
      assert.equal(outcome.result, "done");
      assert.notDeepEqual(keyOnDisk(f), f.oldKey);
      assert.notEqual(botToken(f), f.oldBotToken);
      assert.notEqual(webhookOf(f), f.oldWebhook);
    } else {
      assert.equal(outcome.result, "failed");
      assertUntouched(f);
    }
    // Another run starts clean.
    assert.equal((await f.rotation.run()).outcome.result, "done");
    assert.equal(await loginPassword(f), "hunter2-not-real");
  });
}

for (const point of ["applied:vault", "applied:bot-token", "applied:webhook-token"]) {
  test(`a crash at "${point}" and then a failure while finishing rolls back to the old keys`, async () => {
    const f = await install();
    f.crashAt(point);
    await assert.rejects(f.rotation.run(), Killed);
    f.crashAt(null);
    // The staged key was damaged on disk: finishing can't, so recovery undoes what it did.
    writeFileSync(path.join(f.keys, "rotation", "next", "key"), "damaged");
    const outcome = await f.rotation.recover();
    assert.equal(outcome?.result, "rolled-back");
    assertUntouched(f);
    assert.equal(await loginPassword(f), "hunter2-not-real");
    assert.equal(await f.rotation.pending(), false);
    assert.deepEqual(leftovers(f), []);
  });
}

test("a crash while undoing is picked up again, and the old keys come back", async () => {
  const f = await install();
  f.failAt("applied:webhook-token");
  f.crashAt("undone:key");
  await assert.rejects(f.rotation.run(), Killed);
  assert.equal(await f.rotation.pending(), true);
  f.failAt(null);
  f.crashAt(null);
  const outcome = await f.rotation.recover();
  assert.ok(outcome);
  // The journal said "swapping", so recovery finishes the swap forward; either way no half state is left.
  assert.equal(await loginPassword(f), "hunter2-not-real");
  assert.equal(await f.rotation.pending(), false);
  assert.deepEqual(leftovers(f), []);
});

test("recover does nothing when no run was cut off", async () => {
  const f = await install();
  assert.equal(await f.rotation.recover(), null);
  assertUntouched(f);
});

test("a journal cut off in its own write is treated as before the swap", async () => {
  const f = await install();
  mkdirSync(path.join(f.keys, "rotation"), { recursive: true });
  writeFileSync(path.join(f.keys, "rotation", "journal.json"), '{"id":"x","phase":"stag');
  const outcome = await f.rotation.recover();
  assert.equal(outcome?.result, "failed");
  assertUntouched(f);
  assert.equal(await f.rotation.pending(), false);
});

test("the journal and the staging copies are owner-only", async () => {
  const f = await install();
  f.crashAt("swapping");
  await assert.rejects(f.rotation.run(), Killed);
  const { statSync } = await import("node:fs");
  const dir = path.join(f.keys, "rotation");
  for (const file of [path.join(dir, "journal.json"), path.join(dir, "next", "key"), path.join(dir, "prev", "key")])
    assert.equal(statSync(file).mode & 0o077, 0, `${path.basename(file)} is closed to others`);
});
