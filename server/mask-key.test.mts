// the mask's key survives a replacement of the vault key. Temp folders and made-up keys only.
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { stableMaskKey } from "./mask-key.mts";
import { testDir } from "./testdirs.mts";

const derive = (vaultKey: Buffer) => createHmac("sha256", vaultKey).update("kinbot-mask-id:v1").digest();

function folders() {
  const root = testDir("mask-key-");
  mkdirSync(path.join(root, "keys"));
  return { vaultKeyFile: path.join(root, ".vault-key"), file: path.join(root, "keys", "mask-key") };
}

test("the first start keeps what the vault key gave, so the marks in the audit still match", async () => {
  const { vaultKeyFile, file } = folders();
  const vaultKey = randomBytes(32);
  writeFileSync(vaultKeyFile, vaultKey);
  const key = await stableMaskKey({ file, vaultKeyFile });
  assert.deepEqual(key, derive(vaultKey));
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
});

test("after the vault key is replaced, the key is the same, and with no file and no vault key there is none", async () => {
  const { vaultKeyFile, file } = folders();
  const first = randomBytes(32);
  writeFileSync(vaultKeyFile, first);
  const before = await stableMaskKey({ file, vaultKeyFile });
  writeFileSync(vaultKeyFile, randomBytes(32)); // the replacement
  assert.deepEqual(await stableMaskKey({ file, vaultKeyFile }), before);
  assert.notDeepEqual(await stableMaskKey({ file, vaultKeyFile }), derive(readFileSync(vaultKeyFile)));
  const none = folders();
  assert.equal(await stableMaskKey(none), undefined);
});

test("a file that isn't a key Kinbot made is ignored, and the folder is checked before it is written", async () => {
  const { vaultKeyFile, file } = folders();
  const vaultKey = randomBytes(32);
  writeFileSync(vaultKeyFile, vaultKey);
  writeFileSync(file, "not hex");
  let checked = 0;
  assert.deepEqual(
    await stableMaskKey({ file, vaultKeyFile, beforeWrite: () => void (checked += 1) }),
    derive(vaultKey),
  );
  assert.equal(checked, 1);
});
