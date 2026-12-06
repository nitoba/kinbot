// fork: the keys' folder the isolation wrapper hides whole (fork-app-keys.mts). Temp folders only.
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { appKeysDir, assertAppKeys, prepareAppKeys } from "./fork-app-keys.mts";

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

test("a link in the folder's place is replaced by an empty folder, and what lies loose is not moved in", async (t) => {
  const { root, dir } = appDir(t);
  mkdirSync(path.join(root, "elsewhere"));
  symlinkSync(path.join(root, "elsewhere"), appKeysDir(dir));
  // Whoever planted the link may have planted these too.
  writeFileSync(path.join(dir, "access.json"), '{"tunnel":{"enabled":true}}');
  const warnings: string[] = [];
  await prepareAppKeys(dir, (message) => warnings.push(message));
  assert.ok(lstatSync(appKeysDir(dir)).isDirectory() && !lstatSync(appKeysDir(dir)).isSymbolicLink());
  assert.ok(!existsSync(path.join(appKeysDir(dir), "access.json")), "a planted access.json is not taken in");
  assert.ok(!existsSync(path.join(dir, "access.json")));
  assert.ok(!existsSync(path.join(root, "elsewhere", "session-secret")));
  assert.ok(
    warnings.some((w) => /password set in the app.*gone/.test(w)),
    warnings.join("\n"),
  );
});

test("a link in .botapp's own place is replaced too", async (t) => {
  const { root, dir } = appDir(t);
  rmSync(dir, { recursive: true });
  mkdirSync(path.join(root, "elsewhere", "keys"), { recursive: true });
  symlinkSync(path.join(root, "elsewhere"), dir);
  await prepareAppKeys(dir, () => {});
  assert.ok(!lstatSync(dir).isSymbolicLink());
  assert.doesNotThrow(() => assertAppKeys(dir));
});

test("loose keys move in once: one a bot makes in .botapp later is deleted, not read", async (t) => {
  const { dir } = appDir(t);
  writeFileSync(path.join(dir, "access.json"), '{"password":{}}');
  await prepareAppKeys(dir);
  writeFileSync(path.join(dir, "access.json"), '{"tunnel":{"enabled":true}}');
  writeFileSync(path.join(dir, "push.json"), "{}");
  const warnings: string[] = [];
  await prepareAppKeys(dir, (message) => warnings.push(message));
  assert.equal(readFileSync(path.join(appKeysDir(dir), "access.json"), "utf8"), '{"password":{}}');
  assert.ok(!existsSync(path.join(appKeysDir(dir), "push.json")));
  assert.ok(!existsSync(path.join(dir, "access.json")) && !existsSync(path.join(dir, "push.json")));
  assert.equal(warnings.length, 2, warnings.join("\n"));
});

test("a key write is refused when the folder became a link, a file, or open to others", async (t) => {
  const { root, dir } = appDir(t);
  const keys = await prepareAppKeys(dir);
  assert.doesNotThrow(() => assertAppKeys(dir));
  chmodSync(keys, 0o755);
  assert.throws(() => assertAppKeys(dir), /open to other users/);
  chmodSync(keys, 0o700);
  // What the review found: a bot moves the folder out and links its place to one of its own, while the switch is off.
  mkdirSync(path.join(root, "evil"));
  renameSync(keys, path.join(root, "evil", "k"));
  symlinkSync(path.join(root, "evil", "k"), keys);
  assert.throws(() => assertAppKeys(dir), /is a link.*Restart Kinbot/);
  rmSync(keys);
  writeFileSync(keys, "");
  assert.throws(() => assertAppKeys(dir), /not a folder/);
  rmSync(keys);
  assert.throws(() => assertAppKeys(dir), /missing/);
});
