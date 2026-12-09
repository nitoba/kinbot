// the key the secret mask derives its marks' ids from (`fork-secret-mask.mts`), kept in the keys' folder. It used
// to be derived from the vault key at every start, so replacing the vault key changed every mark and the audit's old marks
// stopped meaning the same value. Now the first start after this change writes what the vault key gave (the ids stay as they
// were), and the file is what every later start reads, whatever the vault key becomes.
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { replaceFile } from "./fork-safe-write.mts";
import { loadOrCreateKey } from "./vault.mts";

const HEX = /^[0-9a-f]{64}$/;

export async function stableMaskKey({
  file,
  vaultKeyFile,
  beforeWrite,
}: {
  file: string;
  vaultKeyFile: string;
  beforeWrite?: () => void;
}): Promise<Buffer | undefined> {
  try {
    const saved = readFileSync(file, "utf8").trim();
    if (HEX.test(saved)) return Buffer.from(saved, "hex");
  } catch {}
  // Where the vault key opens, the old derivation is what the marks already in the audit were made with.
  const derived = await loadOrCreateKey(vaultKeyFile, { create: false }).then(
    (vaultKey) => createHmac("sha256", vaultKey).update("kinbot-mask-id:v1").digest(),
    () => undefined,
  );
  if (!derived) return undefined;
  beforeWrite?.();
  await replaceFile(file, derived.toString("hex") + "\n", 0o600);
  return derived;
}
