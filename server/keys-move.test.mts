// (#170) The vault key and the tokens moving into the keys' folder (keys-move.mts), on real folders of an old layout in a
// temp HOME: the first move, a cut at every step, a full or read-only folder, a rollback that wrote the old files, the
// drop once no older version can come back. The vault key must open the vault after every one of them.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import {
  envWithSecrets,
  findMovedVaultKey,
  keyPlaces,
  moveEnvSecrets,
  oldCopies,
  restartKeeping,
  secretsProblem,
  MOVED_FILE,
  readSecretsEnv,
  rollbackReachesOldLayout,
  settleKeys,
  type KeyPlaces,
} from "./keys-move.mts";
import { isolationPlan } from "./isolation.mts";
import { decrypt, encrypt } from "./vault.mts";

const quiet = () => {};
const write = async (file: string, text: string) => writeFileSync(file, text);
const root = process.getuid?.() === 0;

/** A HOME with an install laid out as before the move: the vault, its key, the bots' token, the T3 token, a `.env`. */
function oldInstall(t: TestContext, { env = {} as NodeJS.ProcessEnv } = {}) {
  const home = mkdtempSync(path.join(tmpdir(), "keys-move-"));
  t.after(() => {
    chmodTree(home);
    rmSync(home, { recursive: true, force: true });
  });
  const kinbotHome = path.join(home, ".kinbot");
  const keysDir = path.join(home, ".config", "kinbot", "keys", "abc");
  mkdirSync(kinbotHome, { recursive: true });
  mkdirSync(keysDir, { recursive: true, mode: 0o700 });
  const key = randomBytes(32);
  writeFileSync(path.join(kinbotHome, ".vault-key"), key, { mode: 0o600 });
  writeFileSync(path.join(kinbotHome, "vault.enc"), JSON.stringify(encrypt(key, { items: [{ id: "a" }] })));
  writeFileSync(path.join(kinbotHome, ".bot-mcp-token"), randomBytes(32).toString("hex") + "\n");
  writeFileSync(path.join(kinbotHome, "t3-token"), "t3-old-token\n");
  writeFileSync(
    path.join(kinbotHome, ".env"),
    `# Kinbot settings\nT3_URL=http://127.0.0.1:3773\nT3_TOKEN_FILE=${path.join(kinbotHome, "t3-token")}\nBOT_PASSWORD=hunter2\nPORT=3780\n`,
  );
  const places = keyPlaces({ kinbotHome, keysDir, env: { T3_TOKEN_FILE: path.join(kinbotHome, "t3-token"), ...env } });
  return { home, kinbotHome, keysDir, key, places };
}

function chmodTree(dir: string) {
  try {
    chmodSync(dir, 0o700);
    for (const entry of readdirSync(dir, { withFileTypes: true }))
      if (entry.isDirectory()) chmodTree(path.join(dir, entry.name));
  } catch {}
}

const vaultOpens = (places: KeyPlaces, keyFile: string) => {
  const envelope = JSON.parse(readFileSync(places.vaultFile, "utf8"));
  return (decrypt(readFileSync(keyFile), envelope).items as unknown[]).length === 1;
};

class Cut extends Error {
  killed = true;
}

test("the first start copies each file into the keys' folder and keeps the old one while an older version can come back", async (t) => {
  const { places, kinbotHome, keysDir, key } = oldInstall(t);
  const settled = await settleKeys(places, { mirror: true, warn: quiet });
  assert.equal(settled.use["vault-key"], path.join(keysDir, "vault-key"));
  assert.equal(settled.use["bot-mcp-token"], path.join(keysDir, "bot-mcp-token"));
  assert.equal(settled.use["t3-token"], path.join(keysDir, "t3-token"));
  assert.deepEqual(readFileSync(path.join(keysDir, "vault-key")), key);
  assert.deepEqual(readFileSync(path.join(kinbotHome, ".vault-key")), key);
  assert.ok(vaultOpens(places, path.join(kinbotHome, ".vault-key")));
  assert.ok(vaultOpens(places, path.join(keysDir, "vault-key")));
  assert.ok(existsSync(path.join(keysDir, MOVED_FILE)));
  if (!root && process.platform !== "win32") assert.equal(statSync(path.join(keysDir, "vault-key")).mode & 0o077, 0);
  // A second start changes nothing.
  const again = await settleKeys(places, { mirror: true, warn: quiet });
  assert.deepEqual(again.stale, []);
});

test("a cut at any step of the move leaves a vault key that opens the vault, and the next start finishes it", async (t) => {
  const points = [
    "vault-key:copy",
    "vault-key:copied",
    "vault-key:recorded",
    "bot-mcp-token:copy",
    "bot-mcp-token:copied",
    "t3-token:copy",
    "t3-token:recorded",
  ];
  for (const at of points) {
    const { places, kinbotHome, keysDir, key } = oldInstall(t);
    await assert.rejects(
      settleKeys(places, {
        mirror: true,
        warn: quiet,
        crashAt: (point) => {
          if (point === at) throw new Cut(at);
        },
      }),
      Cut,
    );
    // Whatever was cut, the old key is still there and whole.
    assert.deepEqual(readFileSync(path.join(kinbotHome, ".vault-key")), key, at);
    const settled = await settleKeys(places, { mirror: true, warn: quiet });
    assert.deepEqual(readFileSync(settled.use["vault-key"]!), key, at);
    assert.deepEqual(readFileSync(path.join(keysDir, "vault-key")), key, at);
    assert.equal(
      readFileSync(path.join(keysDir, "bot-mcp-token"), "utf8"),
      readFileSync(path.join(kinbotHome, ".bot-mcp-token"), "utf8"),
    );
    assert.equal(readdirSync(keysDir).filter((name) => name.endsWith(".tmp")).length, 0, at);
  }
});

test("a keys' folder it can't write (full or read-only) leaves every file where it was, read from there", async (t) => {
  if (root || process.platform === "win32") return t.skip("needs a folder the user can't write");
  const { places, kinbotHome, keysDir, key } = oldInstall(t);
  chmodSync(keysDir, 0o500);
  const lines: string[] = [];
  const settled = await settleKeys(places, { mirror: true, warn: (line) => lines.push(line) });
  chmodSync(keysDir, 0o700);
  assert.equal(settled.use["vault-key"], path.join(kinbotHome, ".vault-key"));
  assert.equal(settled.use["bot-mcp-token"], path.join(kinbotHome, ".bot-mcp-token"));
  assert.deepEqual(readFileSync(path.join(kinbotHome, ".vault-key")), key);
  assert.ok(lines.some((line) => line.includes("read where it is")));
  // Writable again: the next start moves them.
  const next = await settleKeys(places, { mirror: true, warn: quiet });
  assert.equal(next.use["vault-key"], path.join(keysDir, "vault-key"));
});

test("a key replaced in the keys' folder is written over the old copy in place, so a running session keeps it hidden", async (t) => {
  const { places, kinbotHome, keysDir } = oldInstall(t);
  await settleKeys(places, { mirror: true, warn: quiet });
  const inode = statSync(path.join(kinbotHome, ".vault-key")).ino;
  // What "Replace the keys" does: a new key, the vault sealed again with it.
  const fresh = randomBytes(32);
  writeFileSync(places.vaultFile, JSON.stringify(encrypt(fresh, { items: [{ id: "a" }] })));
  writeFileSync(path.join(keysDir, "vault-key"), fresh);
  const settled = await settleKeys(places, { mirror: true, warn: quiet });
  assert.deepEqual(settled.stale, []);
  assert.deepEqual(readFileSync(path.join(kinbotHome, ".vault-key")), fresh);
  assert.equal(statSync(path.join(kinbotHome, ".vault-key")).ino, inode);
  assert.ok(vaultOpens(places, path.join(kinbotHome, ".vault-key")));
});

test("a rollback whose older version replaced the key: going forward again takes the older version's key in", async (t) => {
  const { places, kinbotHome, keysDir } = oldInstall(t);
  await settleKeys(places, { mirror: true, warn: quiet });
  // The older version ran, replaced the keys, and wrote only the old files.
  const fresh = randomBytes(32);
  writeFileSync(places.vaultFile, JSON.stringify(encrypt(fresh, { items: [{ id: "a" }] })));
  writeFileSync(path.join(kinbotHome, ".vault-key"), fresh);
  writeFileSync(path.join(kinbotHome, ".bot-mcp-token"), "newer-token\n");
  const settled = await settleKeys(places, { mirror: true, warn: quiet });
  assert.deepEqual(readFileSync(path.join(keysDir, "vault-key")), fresh);
  assert.ok(vaultOpens(places, settled.use["vault-key"]!));
  assert.equal(readFileSync(path.join(keysDir, "bot-mcp-token"), "utf8"), "newer-token\n");
});

test("while bots are isolated, an old token that changed is never taken in; a vault key that opens the real vault is", async (t) => {
  const { places, kinbotHome, keysDir } = oldInstall(t);
  await settleKeys(places, { mirror: true, warn: quiet });
  const ours = readFileSync(path.join(keysDir, "bot-mcp-token"), "utf8");
  writeFileSync(path.join(kinbotHome, ".bot-mcp-token"), "a-bots-token\n");
  writeFileSync(path.join(kinbotHome, ".vault-key"), randomBytes(32)); // opens nothing
  await settleKeys(places, { mirror: true, isolated: true, warn: quiet });
  assert.equal(readFileSync(path.join(keysDir, "bot-mcp-token"), "utf8"), ours);
  // The old copy is put back, and what was there is kept aside, never lost.
  assert.equal(readFileSync(path.join(kinbotHome, ".bot-mcp-token"), "utf8"), ours);
  assert.ok(vaultOpens(places, path.join(kinbotHome, ".vault-key")));
  assert.ok(readdirSync(path.join(keysDir, "aside")).length >= 2);
  // A rollback's key replacement opens the vault: that one is taken in even while isolated.
  const fresh = randomBytes(32);
  writeFileSync(places.vaultFile, JSON.stringify(encrypt(fresh, { items: [{ id: "a" }] })));
  writeFileSync(path.join(kinbotHome, ".vault-key"), fresh);
  await settleKeys(places, { mirror: true, isolated: true, warn: quiet });
  assert.deepEqual(readFileSync(path.join(keysDir, "vault-key")), fresh);
});

test("once no older version can come back, the old files go, after one more compare, and .env's secrets move", async (t) => {
  const { places, kinbotHome, keysDir, key } = oldInstall(t);
  await settleKeys(places, { mirror: true, warn: quiet });
  const settled = await settleKeys(places, { mirror: false, warn: quiet });
  assert.deepEqual(readFileSync(settled.use["vault-key"]!), key);
  assert.equal(existsSync(path.join(kinbotHome, ".vault-key")), false);
  assert.equal(existsSync(path.join(kinbotHome, ".bot-mcp-token")), false);
  assert.equal(existsSync(path.join(kinbotHome, "t3-token")), false);
  const written: string[] = [];
  await moveEnvSecrets(places, {
    write: async (file, text) => {
      written.push(text);
      writeFileSync(file, text);
    },
    warn: quiet,
  });
  const env = readFileSync(path.join(kinbotHome, ".env"), "utf8");
  assert.doesNotMatch(env, /hunter2/);
  assert.match(env, /^PORT=3780$/m);
  assert.match(env, new RegExp(`^T3_TOKEN_FILE=${path.join(keysDir, "t3-token").replace(/[\\.]/g, "\\$&")}$`, "m"));
  assert.deepEqual(readSecretsEnv(places.secretsEnvFile), { BOT_PASSWORD: "hunter2" });
  // A secret set in .env again moves at the next start, and wins over the one kept.
  writeFileSync(path.join(kinbotHome, ".env"), env + "BOT_PASSWORD=changed\n");
  await moveEnvSecrets(places, { write: async (file, text) => writeFileSync(file, text), warn: quiet });
  assert.deepEqual(readSecretsEnv(places.secretsEnvFile), { BOT_PASSWORD: "changed" });
});

test("a cut drop leaves the key in the keys' folder, and the old copy is gone or equal", async (t) => {
  for (const at of ["vault-key:drop", "bot-mcp-token:drop"]) {
    const { places, kinbotHome, keysDir, key } = oldInstall(t);
    await settleKeys(places, { mirror: true, warn: quiet });
    await assert.rejects(
      settleKeys(places, {
        mirror: false,
        warn: quiet,
        crashAt: (point) => {
          if (point === at) throw new Cut(at);
        },
      }),
      Cut,
    );
    assert.deepEqual(readFileSync(path.join(keysDir, "vault-key")), key);
    await settleKeys(places, { mirror: false, warn: quiet });
    assert.equal(existsSync(path.join(kinbotHome, ".vault-key")), false);
    // A rollback back to an older version after all: `kinbot rollback` makes the old copies again first.
    await settleKeys(places, { mirror: true, warn: quiet });
    assert.ok(vaultOpens(places, path.join(kinbotHome, ".vault-key")));
  }
});

test("an old copy Kinbot can't write (a read-only data folder) is reported, so a rollback stops", async (t) => {
  if (root || process.platform === "win32") return t.skip("needs a folder the user can't write");
  const { places, kinbotHome, keysDir } = oldInstall(t);
  await settleKeys(places, { mirror: true, warn: quiet });
  const fresh = randomBytes(32);
  writeFileSync(places.vaultFile, JSON.stringify(encrypt(fresh, { items: [{ id: "a" }] })));
  writeFileSync(path.join(keysDir, "vault-key"), fresh);
  chmodSync(path.join(kinbotHome, ".vault-key"), 0o400);
  const settled = await settleKeys(places, { mirror: true, warn: quiet });
  assert.deepEqual(settled.stale, [path.join(kinbotHome, ".vault-key")]);
  assert.deepEqual(readFileSync(path.join(keysDir, "vault-key")), fresh);
});

test("VAULT_KEY_FILE, a T3_TOKEN_FILE of one's own and a profile's gateway keep their files where they are", (t) => {
  const { kinbotHome, keysDir } = oldInstall(t);
  const custom = keyPlaces({
    kinbotHome,
    keysDir,
    env: { VAULT_KEY_FILE: "/data/secrets/key", T3_TOKEN_FILE: "/data/t3" },
  });
  assert.equal(custom.vaultKeyFile, "/data/secrets/key");
  assert.equal(custom.legacyDir, path.dirname("/data/secrets/key"));
  assert.equal(custom.t3TokenFile, null);
  assert.deepEqual(
    custom.moves.map((entry) => [entry.id, entry.from]),
    [["bot-mcp-token", path.join("/data/secrets", ".bot-mcp-token")]],
  );
  const profile = keyPlaces({ kinbotHome, keysDir, env: {}, secondary: true });
  assert.deepEqual(profile.moves, []);
  assert.equal(profile.vaultKeyFile, path.join(kinbotHome, ".vault-key"));
});

test("an old key that is a link (dotfiles) is read through, never written or deleted", async (t) => {
  if (process.platform === "win32") return t.skip("links need rights on Windows");
  const { places, kinbotHome, keysDir, home, key } = oldInstall(t);
  const real = path.join(home, "dotfiles-key");
  writeFileSync(real, key);
  rmSync(path.join(kinbotHome, ".vault-key"));
  symlinkSync(real, path.join(kinbotHome, ".vault-key"));
  await settleKeys(places, { mirror: false, warn: quiet });
  assert.deepEqual(readFileSync(path.join(keysDir, "vault-key")), key);
  assert.deepEqual(readFileSync(real), key);
  assert.ok(existsSync(path.join(kinbotHome, ".vault-key")));
});

test("a data folder that moved finds its vault key in the keys' folder of its old place", async (t) => {
  const { places, keysDir, key } = oldInstall(t);
  await settleKeys(places, { mirror: true, warn: quiet });
  await settleKeys(places, { mirror: false, warn: quiet });
  // KINBOT_HOME moved: a new keys' folder, empty, and no old copy beside the vault.
  const movedKeys = path.join(path.dirname(keysDir), "def");
  mkdirSync(movedKeys, { mode: 0o700 });
  const moved = {
    ...places,
    keysDir: movedKeys,
    moves: places.moves.map((m) => ({ ...m, to: path.join(movedKeys, path.basename(m.to)) })),
  };
  assert.equal(await findMovedVaultKey(moved, quiet), true);
  assert.deepEqual(readFileSync(path.join(movedKeys, "vault-key")), key);
});

test("rollbackReachesOldLayout: only an installed runtime whose previous version never ran this code needs the old files", async (t) => {
  const { kinbotHome, keysDir } = oldInstall(t);
  const versions = path.join(kinbotHome, "runtime", "versions");
  const current = path.join(versions, "0.3.0");
  const older = path.join(versions, "0.2.9");
  mkdirSync(current, { recursive: true });
  mkdirSync(older, { recursive: true });
  if (process.platform === "win32") return;
  const point = (name: string, to: string) => {
    rmSync(path.join(kinbotHome, "runtime", name), { force: true });
    symlinkSync(to, path.join(kinbotHome, "runtime", name));
  };
  point("current", current);
  // A checkout, not an installed runtime: kept for good.
  assert.equal(await rollbackReachesOldLayout({ keysDir, runtimeHome: kinbotHome, packageRoot: kinbotHome }), true);
  // No previous version: nothing to go back to.
  assert.equal(await rollbackReachesOldLayout({ keysDir, runtimeHome: kinbotHome, packageRoot: current }), false);
  point("previous", older);
  assert.equal(await rollbackReachesOldLayout({ keysDir, runtimeHome: kinbotHome, packageRoot: current }), true);
  // The previous version ran this code too (it recorded itself): no old file needed.
  await rollbackReachesOldLayout({ keysDir, runtimeHome: kinbotHome, packageRoot: older });
  assert.equal(await rollbackReachesOldLayout({ keysDir, runtimeHome: kinbotHome, packageRoot: current }), false);
  // `current` already names another version (a rollback has begun), or `previous` names one that can't be found.
  point("current", older);
  assert.equal(await rollbackReachesOldLayout({ keysDir, runtimeHome: kinbotHome, packageRoot: current }), true);
  point("current", current);
  point("previous", path.join(versions, "0.1.0"));
  assert.equal(await rollbackReachesOldLayout({ keysDir, runtimeHome: kinbotHome, packageRoot: current }), true);
});

const ROTATION_POINTS = [
  "staging",
  "staged",
  "swapping",
  "applied:vault",
  "applied:bot-token",
  "applied:key",
  "committed",
];

/** "Replace the keys" (rotate-keys.mts) on the given files, cut at `crash` (or not at all). */
async function replaceKeys(places: KeyPlaces, keyFile: string, tokenFile: string, crash: string | null) {
  const { createKeyRotation, Killed } = await import("./rotate-keys.mts");
  let armed = true;
  const rotation = createKeyRotation({
    dir: path.join(places.keysDir, "rotation"),
    keyFile,
    sealed: [{ id: "vault", label: "The vault", file: places.vaultFile }],
    files: [tokenFile],
    tokens: () => [{ id: "bot-token", label: "Bot keys", where: { file: tokenFile } }],
    isolated: () => false,
    crashAt: (point) => {
      if (armed && point === crash) throw new Killed(point);
    },
  });
  if (crash) await assert.rejects(rotation.run(), Killed);
  else await rotation.run();
  armed = false;
  return rotation;
}

test("keys replaced in the keys' folder, cut at any step: after the start's recovery, the old copy opens the vault too", async (t) => {
  for (const crash of [...ROTATION_POINTS, null]) {
    const { places, kinbotHome, keysDir } = oldInstall(t);
    await settleKeys(places, { mirror: true, warn: quiet });
    const rotation = await replaceKeys(
      places,
      path.join(keysDir, "vault-key"),
      path.join(keysDir, "bot-mcp-token"),
      crash,
    );
    await rotation.recover();
    await settleKeys(places, { mirror: true, warn: quiet });
    assert.ok(vaultOpens(places, path.join(keysDir, "vault-key")), String(crash));
    // What `kinbot rollback` hands the older version.
    assert.ok(vaultOpens(places, path.join(kinbotHome, ".vault-key")), String(crash));
    assert.equal(
      readFileSync(path.join(kinbotHome, ".bot-mcp-token"), "utf8"),
      readFileSync(path.join(keysDir, "bot-mcp-token"), "utf8"),
    );
  }
});

test("a replacement an older version left cut off is finished on the old files, then they move", async (t) => {
  for (const crash of ROTATION_POINTS) {
    const { places, kinbotHome, keysDir } = oldInstall(t);
    const oldKey = path.join(kinbotHome, ".vault-key");
    const oldToken = path.join(kinbotHome, ".bot-mcp-token");
    await replaceKeys(places, oldKey, oldToken, crash);
    const recover = async (keyFile: string, tokenFile: string) => {
      const { createKeyRotation } = await import("./rotate-keys.mts");
      await createKeyRotation({
        dir: path.join(keysDir, "rotation"),
        keyFile,
        sealed: [{ id: "vault", label: "The vault", file: places.vaultFile }],
        files: [tokenFile],
        tokens: () => [],
        isolated: () => false,
      }).recover();
    };
    // What the gateway does (gateway.mts recoverOldRotation): a journal that names the old files is recovered on them, before
    // they move. One cut before anything was staged names none, and changed nothing.
    const journal = readFileSync(path.join(keysDir, "rotation", "journal.json"), "utf8");
    if (journal.includes(JSON.stringify(oldKey))) await recover(oldKey, oldToken);
    else assert.equal(crash, "staging");
    const settled = await settleKeys(places, { mirror: true, warn: quiet });
    await recover(settled.use["vault-key"]!, settled.use["bot-mcp-token"]!);
    await settleKeys(places, { mirror: true, warn: quiet });
    assert.ok(vaultOpens(places, settled.use["vault-key"]!), crash);
    assert.ok(vaultOpens(places, oldKey), crash);
  }
});

test("the start that copies a file never deletes the old one, even when no older version can come back", async (t) => {
  const { places, kinbotHome } = oldInstall(t);
  await settleKeys(places, { mirror: false, warn: quiet });
  assert.ok(existsSync(path.join(kinbotHome, ".vault-key")));
  await settleKeys(places, { mirror: false, warn: quiet });
  assert.equal(existsSync(path.join(kinbotHome, ".vault-key")), false);
});

test("a T3 token renewed in the old place is taken in while bots are isolated too", async (t) => {
  const { places, kinbotHome, keysDir } = oldInstall(t);
  await settleKeys(places, { mirror: true, warn: quiet });
  writeFileSync(path.join(kinbotHome, "t3-token"), "renewed\n");
  await settleKeys(places, { mirror: true, isolated: true, warn: quiet });
  assert.equal(readFileSync(path.join(keysDir, "t3-token"), "utf8"), "renewed\n");
});

test("before an older version is installed, the old files and .env's secrets come back", async (t) => {
  const { places, kinbotHome, keysDir } = oldInstall(t);
  await settleKeys(places, { mirror: true, warn: quiet });
  await settleKeys(places, { mirror: false, warn: quiet });
  await moveEnvSecrets(places, { write, warn: quiet });
  assert.doesNotMatch(readFileSync(places.envFile, "utf8"), /hunter2/);
  // `.env` names the moved token now: it is still Kinbot's own copy, so it moves back too.
  const after = keyPlaces({ kinbotHome, keysDir, env: { T3_TOKEN_FILE: path.join(keysDir, "t3-token") } });
  const settled = await settleKeys(after, { mirror: true, warn: quiet });
  assert.deepEqual(settled.stale, []);
  assert.ok(vaultOpens(places, path.join(kinbotHome, ".vault-key")));
  assert.equal(readFileSync(path.join(kinbotHome, "t3-token"), "utf8"), "t3-old-token\n");
  assert.match(envWithSecrets(after)!, /^BOT_PASSWORD=hunter2$/m);
  writeFileSync(places.envFile, envWithSecrets(after)!);
  assert.equal(envWithSecrets(after), null);
});

test("a vault key put back in the data folder (a backup restored on another machine) opens the vault again", async (t) => {
  const { places, kinbotHome, keysDir, key } = oldInstall(t);
  await settleKeys(places, { mirror: true, warn: quiet });
  await settleKeys(places, { mirror: false, warn: quiet });
  rmSync(keysDir, { recursive: true });
  mkdirSync(keysDir, { mode: 0o700 });
  writeFileSync(path.join(kinbotHome, ".vault-key"), key);
  const settled = await settleKeys(places, { mirror: false, isolated: true, warn: quiet });
  assert.ok(vaultOpens(places, settled.use["vault-key"]!));
});

test("the wrapper hides the keys' folder whole, and the old copies by name while they are there", (t) => {
  const { home, kinbotHome, places } = oldInstall(t);
  const plan = isolationPlan({
    home,
    kinbotHome,
    botsRoot: path.join(kinbotHome, "bots"),
    vaultFile: places.vaultFile,
    vaultKeyFile: places.vaultKeyFile,
    secretsDir: places.legacyDir,
    t3TokenFile: places.t3TokenFile!,
  });
  assert.ok(plan.hideDirs.includes(path.join(home, ".config", "kinbot", "keys")));
  for (const name of [".vault-key", ".bot-mcp-token", "t3-token", ".env", "vault.enc"])
    assert.ok(plan.hideFiles.includes(path.join(kinbotHome, name)), name);
  assert.ok(
    plan.hideFiles.every((file) => !file.startsWith(places.keysDir)),
    "nothing in the folder is named twice",
  );
});

test(
  "the old copies wait seven days, each one seen by a version that reads the keys' folder; going back starts them again",
  { skip: process.platform === "win32" && "links" },
  async (t) => {
    const { home, kinbotHome, keysDir } = oldInstall(t);
    const packageRoot = path.join(kinbotHome, "runtime", "versions", "0.3.0");
    const older = path.join(kinbotHome, "runtime", "versions", "0.2.1");
    for (const dir of [packageRoot, older]) mkdirSync(dir, { recursive: true });
    symlinkSync(packageRoot, path.join(kinbotHome, "runtime", "current"));
    const day = 24 * 60 * 60 * 1000;
    const start = Date.parse("2026-12-10T12:00:00Z");
    const on = async (days: number) =>
      (await oldCopies({ keysDir, runtimeHome: kinbotHome, packageRoot, osHome: home }, start + days * day)).state;
    for (const days of [0, 1, 2, 3, 4, 5, 6]) assert.equal(await on(days), "waiting", `day ${days}`);
    assert.equal(await on(7), "go");
    // An older version can come back, and then can't: seven days from then.
    const previous = path.join(kinbotHome, "runtime", "previous");
    symlinkSync(older, previous);
    assert.equal(await on(8), "kept");
    rmSync(previous);
    assert.equal(await on(9), "waiting");
    // A clock that jumped (or a machine that was off) isn't a week that passed here.
    assert.equal(await on(400), "waiting");
    // A clock that went back starts again.
    assert.equal(await on(1), "waiting");
    for (const days of [2, 3, 4, 5, 6, 7]) assert.equal(await on(days), "waiting");
    assert.equal(await on(8), "go");
    await restartKeeping(keysDir);
    assert.equal(await on(8), "waiting");
  },
);

test("a vault that doesn't open with the new copy, or no vault to prove it: the old key stays", async (t) => {
  const { places, kinbotHome } = oldInstall(t);
  await settleKeys(places, { mirror: true, warn: quiet });
  const vault = readFileSync(places.vaultFile);
  writeFileSync(places.vaultFile, JSON.stringify(encrypt(randomBytes(32), { items: [] })));
  for (const spoil of [() => {}, () => writeFileSync(places.vaultFile, "{")]) {
    spoil();
    const settled = await settleKeys(places, { mirror: false, warn: quiet });
    assert.equal(settled.sure, false);
    for (const name of [".vault-key", ".bot-mcp-token", "t3-token"])
      assert.ok(existsSync(path.join(kinbotHome, name)), name);
  }
  rmSync(places.vaultFile);
  assert.equal((await settleKeys(places, { mirror: false, warn: quiet })).sure, true);
  assert.ok(existsSync(path.join(kinbotHome, ".vault-key")));
  writeFileSync(places.vaultFile, vault);
  await settleKeys(places, { mirror: false, warn: quiet });
  assert.equal(existsSync(path.join(kinbotHome, ".vault-key")), false);
});

test("during the week, an old file that is there follows the new one, and one that isn't is not made", async (t) => {
  const { places, kinbotHome, keysDir } = oldInstall(t);
  await settleKeys(places, { mirror: true, warn: quiet });
  rmSync(path.join(kinbotHome, ".bot-mcp-token"));
  writeFileSync(path.join(keysDir, "t3-token"), "renewed\n");
  await settleKeys(places, { mirror: true, existingOnly: true, warn: quiet });
  assert.equal(readFileSync(path.join(kinbotHome, "t3-token"), "utf8"), "renewed\n");
  assert.equal(existsSync(path.join(kinbotHome, ".bot-mcp-token")), false);
});

test("secrets that moved and can't be read close Kinbot, unless every one of them is set again", async (t) => {
  const { places } = oldInstall(t);
  assert.equal(secretsProblem(places, {}), null, "nothing moved yet");
  await moveEnvSecrets(places, { write, warn: quiet });
  assert.equal(secretsProblem(places, { BOT_PASSWORD: "hunter2" }), null);
  rmSync(places.secretsEnvFile);
  assert.match(secretsProblem(places, {})!, /secrets\.env is missing.*BOT_PASSWORD/);
  assert.equal(secretsProblem(places, { BOT_PASSWORD: "" }), null, "an empty line in .env is the owner's word");
  // Moved again by hand, the mark keeps naming what moved before.
  writeFileSync(places.envFile, readFileSync(places.envFile, "utf8") + "T3_TOKEN=abc\n");
  await moveEnvSecrets(places, { write, warn: quiet });
  assert.match(secretsProblem(places, { T3_TOKEN: "abc" })!, /\(BOT_PASSWORD\)/);
  assert.equal(readFileSync(places.envFile, "utf8").match(/KINBOT_SECRETS_MOVED/g)!.length, 1);
});
