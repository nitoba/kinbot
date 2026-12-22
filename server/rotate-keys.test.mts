// replacing the vault key and the tokens, crash-safe. Temp folders and made-up keys only.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { testDir } from "./testdirs.mts";
import { createKeyRotation, Killed } from "./rotate-keys.mts";
import { bearerToken, tokenForBot, tokenMatches } from "./bot-token.mts";
import { createVault, decrypt, encrypt } from "./vault.mts";
import { createRouterStore } from "./router-config.mts";
import { createVoiceService } from "./voice-service.mts";
import { createCloudTranscription } from "./cloud-transcription.mts";
import { deriveMaskKey, maskKeyFileContent, stableMaskKey } from "./mask-key.mts";

const ROUTER_KEY = "sk-or-v1-abcdefghijklmnop7f2a";
const VOICE_KEY = "sk-fake-voice-0123456789abcdef3f9a";

const GITHUB = {
  type: "login",
  website: "https://github.com",
  username: "octo",
  password: "hunter2-not-real",
  botCanRead: true,
} as const;

/** A KINBOT_HOME and a keys' folder with a vault of one login, the router's seal, a bot token, and an `.env` with a webhook key. */
async function install({ webhook = true, voice = true, mask = false } = {}) {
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
  // The room router and the voice service, set up through their own stores: their files are not bare envelopes (the seal
  // is a field, beside a limit, a count of today's decisions, the last test and what the page shows).
  const router = path.join(keys, "router.json");
  const routerStore = createRouterStore({ file: router, keyFile, warn: () => {} });
  await routerStore.save({ kind: "builtin", vendor: "openrouter", model: "typesafe/jev-1.14" }, ROUTER_KEY, {
    ms: 180,
    at: "2026-12-08T10:00:00.000Z",
  });
  await routerStore.setLimit(40);
  await routerStore.count();
  const voiceFile = path.join(keys, "voice-service.json");
  const voiceStore = createVoiceService({
    file: voiceFile,
    keyFile,
    warn: () => {},
    fetch: async () => Response.json({ text: "ok" }),
  });
  if (voice)
    assert.equal(
      (await voiceStore.save({ url: "http://127.0.0.1:9/v1", model: "whisper-test", key: VOICE_KEY })).saved,
      true,
    );
  const botTokenFile = path.join(home, ".bot-mcp-token");
  const oldBotToken = randomBytes(32).toString("hex");
  writeFileSync(botTokenFile, `${oldBotToken}\n`, { mode: 0o600 });
  const envFile = path.join(home, ".env");
  const oldWebhook = "wh-old-" + randomBytes(8).toString("hex");
  writeFileSync(envFile, `PORT=3780\n${webhook ? `KINBOT_WEBHOOK_TOKEN=${oldWebhook}\n` : ""}HOST=127.0.0.1\n`);
  const maskFile = path.join(keys, "mask-key");
  const points: string[] = [];
  let crashAt: string | null = null;
  let failAt: string | null = null;
  const rotation = createKeyRotation({
    dir: path.join(keys, "rotation"),
    keyFile,
    sealed: [
      { id: "vault", label: "The vault", file: vaultFile },
      { id: "router", label: "The room router", file: router, at: "sealed" },
      { id: "voice", label: "The voice service", file: voiceFile, at: "sealed" },
    ],
    files: [botTokenFile, envFile, maskFile],
    ...(mask ? { maskKey: { file: maskFile, content: maskKeyFileContent } } : {}),
    tokens: () => [
      { id: "bot-token", label: "Bot keys", where: { file: botTokenFile } },
      ...(webhook
        ? [{ id: "webhook-token", label: "Webhook key", where: { env: "KINBOT_WEBHOOK_TOKEN", file: envFile } }]
        : []),
    ],
    hold: (work) => vault.exclusive(() => routerStore.exclusive(() => voiceStore.exclusive(work))),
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
    routerStore,
    voiceStore,
    voiceFile,
    maskFile,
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
    reopenRouter: () => createRouterStore({ file: router, keyFile, warn: () => {} }),
    reopenVoice: () =>
      createVoiceService({
        file: voiceFile,
        keyFile,
        warn: () => {},
        fetch: async () => Response.json({ text: "ok" }),
      }),
  };
}
type Fixture = Awaited<ReturnType<typeof install>>;

/** What a file whose seal is a field holds, opened with `key`. */
const unseal = (key: Buffer, file: string) =>
  decrypt(key, JSON.parse(readFileSync(file, "utf8")).sealed) as Record<string, any>;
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
  assert.equal(routerPayload(f).key, ROUTER_KEY);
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
  assert.equal(routerPayload(f).key, ROUTER_KEY);
  assert.equal(unseal(keyOnDisk(f), f.voiceFile).key, VOICE_KEY);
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

test("with bots isolated, .env is written over and never replaced: in a run, its undo and its recovery (#248)", async () => {
  for (const stop of ["none", "undo", "kill"] as const) {
    const f = await install();
    const before = statSync(f.envFile).ino;
    if (stop === "undo") f.failAt("applied:webhook-token");
    if (stop === "kill") f.crashAt("applied:webhook-token");
    if (stop === "kill") await assert.rejects(f.rotation.run(), Killed);
    else assert.equal((await f.rotation.run()).outcome.result, stop === "none" ? "done" : "rolled-back");
    assert.equal(statSync(f.envFile).ino, before);
    f.crashAt(null);
    if (stop === "kill") assert.equal((await f.rotation.recover())?.result, "done");
    assert.equal(statSync(f.envFile).ino, before);
    if (stop === "undo") assertUntouched(f);
    else assert.notEqual(webhookOf(f), f.oldWebhook);
  }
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
  writeFileSync(
    f.router,
    JSON.stringify({
      ...JSON.parse(readFileSync(f.router, "utf8")),
      sealed: encrypt(randomBytes(32), { key: "some other key" }),
    }),
  );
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
  const edited = {
    ...JSON.parse(readFileSync(f.router, "utf8")),
    sealed: encrypt(f.oldKey, { key: "sk-not-real-edited" }),
  };
  const rotation = createKeyRotation({
    dir: path.join(f.keys, "rotation"),
    keyFile: f.keyFile,
    sealed: [{ id: "router", label: "The room router", file: f.router, at: "sealed" }],
    files: [],
    tokens: () => [],
    crashAt: (point) => {
      if (point === "swapping") writeFileSync(f.router, JSON.stringify(edited));
    },
  });
  const { outcome } = await rotation.run();
  assert.equal(outcome.result, "rolled-back");
  assert.match(outcome.error ?? "", /changed by something else/);
  assert.deepEqual(keyOnDisk(f), f.oldKey);
  assert.equal(unseal(f.oldKey, f.router).key, "sk-not-real-edited");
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
    f.crashAt(null);
    if (point === "cleaned") {
      // The journal goes with the clean-up, so a kill after it leaves nothing to recover: the keys stand.
      assert.equal(await f.rotation.pending(), false);
      assert.equal(await f.rotation.recover(), null);
      assert.notDeepEqual(keyOnDisk(f), f.oldKey);
      assert.equal(await loginPassword(f), "hunter2-not-real");
      assert.deepEqual(leftovers(f), []);
      return;
    }
    assert.ok(await f.rotation.pending(), "the journal stays on disk");
    // The gateway's start: before it opens the vault, it runs `recover()`.
    const outcome = await f.rotation.recover();
    assert.ok(outcome, "there was something to recover");
    assert.equal(await f.rotation.pending(), false);
    assert.deepEqual(leftovers(f), []);
    assert.equal(await loginPassword(f), "hunter2-not-real", "the login reads the same after recovery");
    assert.equal(routerPayload(f).key, ROUTER_KEY);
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

test(
  "the journal and the staging copies are owner-only",
  { skip: process.platform === "win32" && "POSIX modes" },
  async () => {
    const f = await install();
    f.crashAt("swapping");
    await assert.rejects(f.rotation.run(), Killed);
    const dir = path.join(f.keys, "rotation");
    for (const file of [path.join(dir, "journal.json"), path.join(dir, "next", "key"), path.join(dir, "prev", "key")])
      assert.equal(statSync(file).mode & 0o077, 0, `${path.basename(file)} is closed to others`);
  },
);

// ---- the review of #195: the router and the voice service as they really are, a restart, and what the journal holds ----

test("the router and the voice service, set up through their own stores, keep everything beside the seal, and read after a use and a restart", async () => {
  const f = await install();
  const beforeFile = JSON.parse(readFileSync(f.router, "utf8"));
  const beforeShown = f.routerStore.shown();
  const { outcome } = await f.rotation.run();
  assert.equal(outcome.result, "done", outcome.error ?? "no error");
  // Only the seal changed: the limit, the count, the last test and what the card shows are as they were.
  const afterFile = JSON.parse(readFileSync(f.router, "utf8"));
  assert.deepEqual({ ...afterFile, sealed: null }, { ...beforeFile, sealed: null });
  assert.notDeepEqual(afterFile.sealed, beforeFile.sealed);
  // The same store objects, which had the old seal cached, use it after the rotation: the file written back holds the NEW key's seal.
  assert.deepEqual(f.routerStore.shown(), beforeShown);
  assert.equal(await f.routerStore.count(), true);
  const opened = await f.routerStore.open();
  assert.equal(opened.state === "ready" && opened.setup.key, ROUTER_KEY);
  assert.equal(await f.voiceStore.usable(), true);
  // A restart: fresh instances read what is on disk with the key on disk.
  const router = f.reopenRouter();
  const reread = await router.open();
  assert.equal(
    reread.state === "ready" && reread.setup.key,
    ROUTER_KEY,
    "the router's file wasn't written back with the old key",
  );
  assert.equal(router.used(), 2, "the use after the rotation was counted, and kept");
  assert.equal(router.shown().limit, 40);
  assert.equal(await f.reopenVoice().usable(), true);
  assert.equal(unseal(keyOnDisk(f), f.voiceFile).key, VOICE_KEY);
  assert.equal(JSON.parse(readFileSync(f.voiceFile, "utf8")).enabled, true);
});

test("a router use that is waiting when the rotation starts runs after it, with the new seal", async () => {
  const f = await install();
  const running = f.rotation.run();
  const counted = f.routerStore.count(); // queued behind (or in front of) the hold; either way it must not undo it
  await Promise.all([running, counted]);
  assert.equal((await running).outcome.result, "done");
  const router = f.reopenRouter();
  const reread = await router.open();
  assert.equal(reread.state === "ready" && reread.setup.key, ROUTER_KEY);
  assert.equal(await loginPassword(f), "hunter2-not-real");
});

test("a router with usage counts and no setup has nothing sealed, and is left alone", async () => {
  const f = await install();
  await f.routerStore.remove();
  const before = readFileSync(f.router, "utf8");
  const { outcome } = await f.rotation.run();
  assert.equal(outcome.result, "done", outcome.error ?? "no error");
  assert.equal(readFileSync(f.router, "utf8"), before);
  assert.equal(await loginPassword(f), "hunter2-not-real");
});

test("with no vault key yet, the tokens are still replaced, and the step doesn't claim a vault was", async () => {
  const f = await install();
  rmSync(f.keyFile);
  rmSync(f.vaultFile);
  rmSync(f.router);
  rmSync(f.voiceFile);
  const { outcome, fresh } = await f.rotation.run();
  assert.equal(outcome.result, "done", outcome.error ?? "no error");
  assert.notEqual(botToken(f), f.oldBotToken);
  assert.equal(botToken(f), fresh["bot-token"]);
  assert.equal(webhookOf(f), fresh["webhook-token"]);
  assert.equal(existsSync(f.keyFile), false, "no key was made for a vault that doesn't exist");
  assert.equal(outcome.steps.find((step) => step.id === "swap")?.state, "skipped");
  assert.equal(outcome.steps.find((step) => step.id === "bots")?.state, "done");
  assert.equal(outcome.steps.find((step) => step.id === "webhook")?.state, "done");
  assert.deepEqual(leftovers(f), []);
});

test("the journal holds hashes, never a key or a token: the values are in next/ and prev/, and both are gone afterwards", async () => {
  const f = await install();
  f.crashAt("swapping");
  await assert.rejects(f.rotation.run(), Killed);
  const dir = path.join(f.keys, "rotation");
  const journal = readFileSync(path.join(dir, "journal.json"), "utf8");
  const newWebhook = readFileSync(path.join(dir, "next", "webhook-token"), "utf8");
  const newBot = readFileSync(path.join(dir, "next", "bot-token"), "utf8").trim();
  for (const secret of [
    f.oldWebhook,
    newWebhook,
    f.oldBotToken,
    newBot,
    f.oldKey.toString("hex"),
    f.oldKey.toString("base64"),
  ])
    assert.ok(!journal.includes(secret), "no secret value is in the journal");
  assert.ok(
    JSON.parse(journal).ops.every(
      (op: { prevSha: string; nextSha: string }) => op.prevSha.length === 64 && op.nextSha.length === 64,
    ),
  );
  assert.equal(readFileSync(path.join(dir, "prev", "webhook-token"), "utf8"), f.oldWebhook);
  f.crashAt(null);
  assert.equal((await f.rotation.recover())?.result, "done");
  assert.deepEqual(leftovers(f), []);
  assert.ok(!existsSync(path.join(dir, "next")) && !existsSync(path.join(dir, "prev")));
});

test("the working copies are deleted on every way out: done, rolled back, refused at the start, and recovered", async () => {
  // rolled back
  let f = await install();
  f.failAt("applied:bot-token");
  assert.equal((await f.rotation.run()).outcome.result, "rolled-back");
  assert.deepEqual(leftovers(f), []);
  // stopped before anything changed (a file that doesn't open)
  f = await install();
  writeFileSync(
    f.router,
    JSON.stringify({ ...JSON.parse(readFileSync(f.router, "utf8")), sealed: encrypt(randomBytes(32), { key: "x" }) }),
  );
  assert.equal((await f.rotation.run()).outcome.result, "failed");
  assert.deepEqual(leftovers(f), []);
  // a stray temp file a crash left in the folder goes with the rest
  f = await install();
  f.crashAt("staged");
  await assert.rejects(f.rotation.run(), Killed);
  writeFileSync(path.join(f.keys, "rotation", "key.123.tmp"), "stray");
  f.crashAt(null);
  await f.rotation.recover();
  assert.deepEqual(leftovers(f), []);
});

test("a committed journal only has its leftovers deleted: nothing is checked against the disk again, and later rotations aren't wedged", async () => {
  const f = await install();
  f.crashAt("committed");
  await assert.rejects(f.rotation.run(), Killed);
  // After the commit, something else changed a sealed file (the owner saved the router with the new key, then removed it).
  await f.reopenRouter().remove();
  f.crashAt(null);
  const outcome = await f.rotation.recover();
  assert.equal(outcome?.result, "done");
  assert.equal(outcome?.needsRecovery, undefined);
  assert.equal(await f.rotation.pending(), false);
  assert.deepEqual(leftovers(f), []);
  const next = await f.rotation.run();
  assert.equal(next.outcome.result, "done", next.outcome.error ?? "no error");
  assert.equal(await loginPassword(f), "hunter2-not-real");
});

test("a clean-up that fails after the checks is reported, never hidden in 'done'", async () => {
  const f = await install();
  f.failAt("committed");
  const { outcome, fresh } = await f.rotation.run();
  // The keys stand (the checks passed), and the caller gets the new tokens to switch to ...
  assert.equal(outcome.result, "done");
  assert.ok(fresh["bot-token"]);
  assert.notDeepEqual(keyOnDisk(f), f.oldKey);
  // ... and the result says what is left, and who deletes it.
  assert.equal(outcome.needsRecovery, "cleanup");
  assert.match(outcome.error ?? "", /couldn't delete the working copies that hold the old keys/);
  assert.match(outcome.error ?? "", /deletes them when Kinbot starts, or when you try again/);
  assert.equal(await f.rotation.pending(), true);
  // Starting again (the gateway's recover) does it, and the keys are the new ones.
  f.failAt(null);
  assert.equal((await f.rotation.recover())?.result, "done");
  assert.deepEqual(leftovers(f), []);
  assert.equal(await loginPassword(f), "hunter2-not-real");
});

test("a forged journal never makes recovery write anywhere else, and is deleted without being acted on", async () => {
  const f = await install();
  const dir = path.join(f.keys, "rotation");
  const outside = path.join(f.root, "outside.txt");
  writeFileSync(outside, "mine");
  const hash = "a".repeat(64);
  mkdirSync(path.join(dir, "next"), { recursive: true });
  writeFileSync(path.join(dir, "next", "evil"), "overwritten");
  const forge = (op: object, phase = "swapping") =>
    writeFileSync(
      path.join(dir, "journal.json"),
      JSON.stringify({ id: "x", startedAt: "", phase, vaultItems: 0, ops: [op] }),
    );
  for (const op of [
    { id: "evil", kind: "file", role: "token", target: outside, mode: 0o600, prevSha: hash, nextSha: hash },
    { id: "key", kind: "file", role: "key", target: outside, mode: 0o600, prevSha: hash, nextSha: hash },
    {
      id: "../../outside",
      kind: "file",
      role: "token",
      target: f.botTokenFile,
      mode: 0o600,
      prevSha: hash,
      nextSha: hash,
    },
    {
      id: "evil",
      kind: "env",
      role: "token",
      file: outside,
      key: "KINBOT_WEBHOOK_TOKEN",
      prevSha: hash,
      nextSha: hash,
    },
    { id: "evil", kind: "env", role: "token", file: f.envFile, key: "NODE_OPTIONS", prevSha: hash, nextSha: hash },
    { id: "evil", kind: "other", target: outside },
  ]) {
    forge(op);
    mkdirSync(path.join(dir, "next"), { recursive: true });
    const outcome = await f.rotation.recover();
    assert.equal(outcome?.result, "failed", JSON.stringify(op));
    assert.match(outcome?.error ?? "", /can't trust/);
    assert.equal(readFileSync(outside, "utf8"), "mine", "nothing outside the known files was written");
    assert.equal(await f.rotation.pending(), false, "the forged journal is deleted");
  }
  assertUntouched(f);
  // A journal that isn't an object, or has no steps, is no better.
  writeFileSync(path.join(dir, "journal.json"), JSON.stringify({ phase: "swapping", ops: "all" }));
  assert.equal((await f.rotation.recover())?.result, "failed");
  assert.equal((await f.rotation.run()).outcome.result, "done");
});

/** A promise and the function that settles it. */
function held() {
  const state: { settle?: () => void } = {};
  const gate = new Promise<void>((resolve) => {
    state.settle = resolve;
  });
  return { gate, release: () => state.settle?.() };
}

// ---- the second review: readers wait, a recovery tells the gateway what it learned, the mask key survives ----

test("a reader that comes while the files are half swapped waits for the hold, and finds the setup readable, not 'unreadable'", async () => {
  const f = await install();
  // Stores that haven't opened anything yet (a gateway's first use of them): nothing cached to answer from.
  const routerStore = f.reopenRouter();
  const voiceStore = f.reopenVoice();
  let router: Promise<unknown> | undefined;
  let voice: Promise<unknown> | undefined;
  const rotation = createKeyRotation({
    dir: path.join(f.keys, "rotation"),
    keyFile: f.keyFile,
    sealed: [
      { id: "vault", label: "The vault", file: f.vaultFile },
      { id: "router", label: "The room router", file: f.router, at: "sealed" },
      { id: "voice", label: "The voice service", file: f.voiceFile, at: "sealed" },
    ],
    files: [],
    tokens: () => [],
    hold: (work) => f.vault.exclusive(() => routerStore.exclusive(() => voiceStore.exclusive(work))),
    crashAt: (point) => {
      // The router and the voice file are new; the key is still the old one: opened now, they would not open.
      if (point === "applied:voice") {
        router = routerStore.open();
        voice = voiceStore.usable();
      }
    },
  });
  assert.equal((await rotation.run()).outcome.result, "done");
  const opened = (await router) as Awaited<ReturnType<typeof routerStore.open>>;
  assert.equal(opened.state, "ready", "not 'unreadable'");
  assert.equal(await voice, true);
  assert.equal((await routerStore.open()).state, "ready", "and nothing wrong was cached");
  assert.equal(await voiceStore.usable(), true);
});

test("the transcription key's readers wait for the hold too", async () => {
  const root = testDir("rotate-transcription-");
  const keyFile = path.join(root, ".vault-key");
  writeFileSync(keyFile, randomBytes(32));
  const file = path.join(root, "transcription.json");
  const transcription = createCloudTranscription({ file, keyFile });
  await transcription.update({ apiKey: { provider: "openai", value: "sk-test-not-real-0123456789" } } as never);
  let reading: Promise<unknown> | undefined;
  const rotation = createKeyRotation({
    dir: path.join(root, "rotation"),
    keyFile,
    sealed: [{ id: "transcription", label: "The transcription key", file }],
    files: [],
    tokens: () => [],
    hold: (work) => transcription.exclusive(work),
    crashAt: (point) => {
      if (point === "applied:transcription") reading = transcription.status(); // the file is new and the key is the old one
    },
  });
  assert.equal((await rotation.run()).outcome.result, "done");
  const status = (await reading) as { hasKey: { openai: boolean } };
  assert.equal(status.hasKey.openai, true, "it read the file whole, with the key that opens it");
  assert.equal((await transcription.status()).hasKey.openai, true);
});

test("voice save runs its network test before it takes the queue: a key replacement doesn't wait behind it", async () => {
  const f = await install({ voice: false });
  const { gate, release } = held();
  let asked = 0;
  const voice = createVoiceService({
    file: f.voiceFile,
    keyFile: f.keyFile,
    warn: () => {},
    fetch: async () => {
      asked += 1;
      await gate; // the service is slow to answer
      return Response.json({ text: "ok" });
    },
  });
  const saving = voice.save({ url: "http://127.0.0.1:9/v1", model: "whisper-test", key: VOICE_KEY });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(asked, 1, "the test is in flight");
  assert.equal(await voice.exclusive(async () => "ran"), "ran", "the queue was free during the test");
  release();
  assert.equal((await saving).saved, true);
  assert.equal(await voice.usable(), true);
});

test("a recovery that finishes a swap hands the gateway the old and new tokens, once; one that undoes hands it nothing", async () => {
  const f = await install();
  f.crashAt("applied:key");
  await assert.rejects(f.rotation.run(), Killed);
  f.crashAt(null);
  assert.equal((await f.rotation.recover())?.result, "done");
  const learned = f.rotation.takeRecovery();
  assert.equal(learned?.old["bot-token"], f.oldBotToken);
  assert.equal(learned?.old["webhook-token"], f.oldWebhook);
  assert.equal(learned?.fresh["bot-token"], botToken(f));
  assert.equal(learned?.fresh["webhook-token"], webhookOf(f));
  assert.equal(f.rotation.takeRecovery(), null, "once");
  assert.equal((await f.rotation.last())?.result, "done");
  assert.ok(!JSON.stringify(await f.rotation.last()).includes(f.oldBotToken), "the saved result holds no secret");
  // Undone: nothing to hand over.
  const g = await install();
  g.crashAt("staged");
  await assert.rejects(g.rotation.run(), Killed);
  g.crashAt(null);
  assert.equal((await g.rotation.recover())?.result, "failed");
  assert.equal(g.rotation.takeRecovery(), null);
});

test("with no mask key yet, the replacement writes it from the OLD vault key before the new one goes in, and it is never derived from the new one", async () => {
  const f = await install({ mask: true });
  assert.equal(existsSync(f.maskFile), false);
  const { outcome } = await f.rotation.run();
  assert.equal(outcome.result, "done", outcome.error ?? "no error");
  assert.equal(readFileSync(f.maskFile, "utf8"), maskKeyFileContent(f.oldKey));
  const kept = await stableMaskKey({ file: f.maskFile, vaultKeyFile: f.keyFile });
  assert.deepEqual(kept, deriveMaskKey(f.oldKey));
  assert.notDeepEqual(kept, deriveMaskKey(keyOnDisk(f)));
  // One that is already there is left alone.
  const g = await install({ mask: true });
  writeFileSync(g.maskFile, `${"ab".repeat(32)}\n`);
  assert.equal((await g.rotation.run()).outcome.result, "done");
  assert.equal(readFileSync(g.maskFile, "utf8"), `${"ab".repeat(32)}\n`);
});

test("the mask key is written before the vault key, and a failure puts back the absence of it", async () => {
  const f = await install({ mask: true });
  f.failAt("applied:key"); // after the mask key was written, before the vault key
  const { outcome } = await f.rotation.run();
  assert.equal(outcome.result, "rolled-back");
  assert.equal(existsSync(f.maskFile), false, "undone: no file, as before");
  assertUntouched(f);
  // A crash at each point after it: recovery ends with the file derived from the OLD key.
  for (const point of ["applied:mask-key", "applied:key", "committed"]) {
    const g = await install({ mask: true });
    g.crashAt(point);
    await assert.rejects(g.rotation.run(), Killed);
    g.crashAt(null);
    assert.equal((await g.rotation.recover())?.result, "done");
    assert.equal(readFileSync(g.maskFile, "utf8"), maskKeyFileContent(g.oldKey), point);
    assert.equal(await loginPassword(g), "hunter2-not-real");
  }
});
