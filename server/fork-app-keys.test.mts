// fork: the keys' folder the isolation wrapper hides whole (fork-app-keys.mts). Temp folders only.
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { appKeysDir, prepareAppKeys } from "./fork-app-keys.mts";

function appDir(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "fork-app-keys-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, ".botapp");
  mkdirSync(dir);
  return { root, dir };
}

test("keys an older version kept loose in .botapp move into the keys' folder", async (t) => {
  const { dir } = appDir(t);
  writeFileSync(path.join(dir, "session-secret"), "old-session");
  writeFileSync(path.join(dir, "access.json"), '{"password":{}}');
  writeFileSync(path.join(dir, "shared-memory.md"), "notes");
  const keys = await prepareAppKeys(dir);
  assert.equal(keys, appKeysDir(dir));
  assert.equal(readFileSync(path.join(keys, "session-secret"), "utf8"), "old-session");
  assert.equal(readFileSync(path.join(keys, "access.json"), "utf8"), '{"password":{}}');
  assert.ok(!existsSync(path.join(dir, "session-secret")));
  assert.ok(!existsSync(path.join(dir, "access.json")));
  assert.equal(readFileSync(path.join(dir, "shared-memory.md"), "utf8"), "notes", "what bots read stays where it was");
  assert.equal(lstatSync(keys).mode & 0o777, 0o700);
});

test("a key already in the folder wins, and the loose copy goes", async (t) => {
  const { dir } = appDir(t);
  mkdirSync(appKeysDir(dir));
  writeFileSync(path.join(appKeysDir(dir), "access.json"), "kept");
  writeFileSync(path.join(dir, "access.json"), "stale");
  await prepareAppKeys(dir);
  assert.equal(readFileSync(path.join(appKeysDir(dir), "access.json"), "utf8"), "kept");
  assert.ok(!existsSync(path.join(dir, "access.json")));
});

test("a link in the folder's place is replaced, so no key is written where it points", async (t) => {
  const { root, dir } = appDir(t);
  mkdirSync(path.join(root, "elsewhere"));
  symlinkSync(path.join(root, "elsewhere"), appKeysDir(dir));
  writeFileSync(path.join(dir, "session-secret"), "s");
  await prepareAppKeys(dir);
  assert.ok(lstatSync(appKeysDir(dir)).isDirectory());
  assert.ok(!existsSync(path.join(root, "elsewhere", "session-secret")));
  assert.equal(readFileSync(path.join(appKeysDir(dir), "session-secret"), "utf8"), "s");
});
