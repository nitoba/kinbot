// fork (#144): the automatic update's state moved from `.botapp`, which a bot can write, to the keys' folder.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  AUTO_UPDATE_FILE,
  migrateAutoUpdate,
  openAutoUpdateStore,
  skipInLegacyCopy,
} from "./fork-auto-update-file.mts";
import { testDir } from "./fork-testdirs.mts";

function place() {
  const root = testDir("kb-auto-move-");
  const appDir = path.join(root, "bots", ".botapp");
  const keysDir = path.join(root, "keys");
  mkdirSync(appDir, { recursive: true });
  mkdirSync(keysDir, { recursive: true, mode: 0o700 });
  return {
    appDir,
    keysDir,
    oldFile: path.join(appDir, AUTO_UPDATE_FILE),
    newFile: path.join(keysDir, AUTO_UPDATE_FILE),
  };
}
const read = (file: string) => JSON.parse(readFileSync(file, "utf8"));

const OLD_STATE = {
  auto: true,
  skip: ["0.2.0"],
  pending: { from: "0.1.0", to: "0.3.0", url: "u", at: "2026-12-01T00:00:00.000Z" },
  notice: { kind: "updated", version: "0.1.0", from: "0.0.9", url: "u", at: "2026-11-30T00:00:00.000Z" },
};

test("an older version's state is copied to the keys' folder once, and the copy in .botapp is never read again", async () => {
  const p = place();
  writeFileSync(p.oldFile, JSON.stringify(OLD_STATE));
  assert.equal(await migrateAutoUpdate(p), "moved");
  assert.deepEqual(read(p.newFile), OLD_STATE);
  // A bot edits the old copy afterwards: running again changes nothing.
  writeFileSync(p.oldFile, JSON.stringify({ auto: false, skip: ["9.9.9"] }));
  assert.equal(await migrateAutoUpdate(p), "already-moved");
  assert.deepEqual(read(p.newFile), OLD_STATE);
  // The copy in .botapp stays, for an older version a rollback may start.
  assert.ok(existsSync(p.oldFile));
  assert.deepEqual(
    readdirSync(p.keysDir).filter((name) => name.includes("migrating")),
    [],
    "no temporary file left",
  );
});

test("with no old file there is nothing to move, and nothing is written", async () => {
  const p = place();
  assert.equal(await migrateAutoUpdate(p), "none");
  assert.equal(existsSync(p.newFile), false);
});

test("only the fields the state has are taken, each of the right shape", async () => {
  const p = place();
  writeFileSync(
    p.oldFile,
    JSON.stringify({ auto: "yes", skip: ["0.2.0", 7], pending: "soon", gaveUp: "0.4.0", extra: 1 }),
  );
  assert.equal(await migrateAutoUpdate(p), "moved");
  assert.deepEqual(read(p.newFile), { auto: false, skip: ["0.2.0"], gaveUp: "0.4.0" });
});

test("a link, a folder or junk at the old name is never followed nor taken, and the next start looks again", async () => {
  for (const plant of [
    (p: ReturnType<typeof place>) => {
      writeFileSync(path.join(p.keysDir, "session-secret"), "secret-77");
      symlinkSync(path.join(p.keysDir, "session-secret"), p.oldFile);
    },
    (p: ReturnType<typeof place>) => mkdirSync(path.join(p.oldFile, "inside"), { recursive: true }),
    (p: ReturnType<typeof place>) => writeFileSync(p.oldFile, "[1, 2]"),
    (p: ReturnType<typeof place>) => writeFileSync(p.oldFile, "{ not json"),
  ]) {
    const p = place();
    plant(p);
    const warnings: string[] = [];
    assert.equal(await migrateAutoUpdate({ ...p, warn: (line) => warnings.push(line) }), "unreadable");
    assert.equal(existsSync(p.newFile), false);
    assert.match(warnings.join("\n"), /starts from its default/);
  }
});

test("the gateway and the CLI moving it at the same time make one copy, whole", async () => {
  const p = place();
  writeFileSync(p.oldFile, JSON.stringify(OLD_STATE));
  const results = await Promise.all(Array.from({ length: 8 }, () => migrateAutoUpdate(p)));
  assert.equal(results.filter((result) => result === "moved").length, 1, results.join());
  assert.deepEqual(read(p.newFile), OLD_STATE);
});

test("a keys' folder that can't be trusted stops the move before anything is written", async () => {
  const p = place();
  writeFileSync(p.oldFile, JSON.stringify(OLD_STATE));
  await assert.rejects(
    migrateAutoUpdate({
      ...p,
      beforeWrite: () => {
        throw new Error("keys can't be trusted");
      },
    }),
    /can't be trusted/,
  );
  assert.equal(existsSync(p.newFile), false);
});

test("the store writes its file and its lock in the keys' folder, never in .botapp", async () => {
  const p = place();
  writeFileSync(p.oldFile, JSON.stringify(OLD_STATE));
  let checks = 0;
  const store = await openAutoUpdateStore({ ...p, beforeWrite: () => void checks++ });
  // Hold the lock open while looking: it is made beside the new file.
  let lockSeen = false;
  await store.update(() => {
    lockSeen = existsSync(`${p.newFile}.lock`);
    return { auto: false };
  });
  assert.ok(lockSeen, "the lock is beside the file in the keys' folder");
  assert.ok(checks >= 2, "the keys' folder is checked before the move and before the write");
  assert.equal(read(p.newFile).auto, false);
  assert.deepEqual(read(p.newFile).skip, ["0.2.0"], "what the old file held came along");
  assert.deepEqual(readdirSync(p.appDir), [AUTO_UPDATE_FILE], "nothing new in .botapp");
  assert.deepEqual(read(p.oldFile), OLD_STATE, ".botapp's copy is left as it was");
});

test("a rollback skips the version it left in .botapp's copy too, only when that copy is there", async () => {
  const p = place();
  await skipInLegacyCopy(p.appDir, "0.2.0");
  assert.equal(existsSync(p.oldFile), false, "no copy is made for a version that never had one");
  writeFileSync(p.oldFile, JSON.stringify({ auto: true }));
  await skipInLegacyCopy(p.appDir, "0.3.0");
  assert.deepEqual(read(p.oldFile).skip, ["0.3.0"]);
  assert.equal(read(p.oldFile).auto, true);
});
