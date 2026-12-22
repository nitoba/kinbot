// Kinbot's keys' folder, outside every folder a bot can write (app-keys.mts). Temp folders only.
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { appKeysDir, assertAppKeys, isolationTrustProblem, keysRootOf, prepareAppKeys } from "./app-keys.mts";
import { configHome } from "./isolation.mts";

/** A temp HOME with a data folder and its bots' `.botapp`; bots not isolated unless `isolated`. */
function install(t: TestContext, { isolated = false } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "app-keys-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = root;
  const kinbotHome = path.join(root, ".kinbot");
  const appDir = path.join(kinbotHome, "bots", ".botapp");
  const configDir = path.join(root, ".config");
  mkdirSync(appDir, { recursive: true });
  const where = { home, kinbotHome, appDir, isolated };
  return { root, configDir, ...where, where, dir: () => appKeysDir(home, kinbotHome) };
}

const quiet = () => {};

test("the keys go in the config folder, one folder per install, closed to others", async (t) => {
  const a = install(t);
  const keys = await prepareAppKeys(a.where, quiet);
  assert.equal(keys, a.dir());
  assert.equal(path.dirname(keys), keysRootOf(a.home));
  assert.equal(path.dirname(keys), path.join(a.configDir, "kinbot", "keys"));
  assert.ok(!keys.startsWith(a.kinbotHome), "nothing a bot writes is on the way");
  for (const part of [keys, path.dirname(keys), path.dirname(path.dirname(keys))])
    if (process.platform !== "win32") assert.equal(lstatSync(part).mode & 0o777, 0o700, part);
  assert.notEqual(appKeysDir(a.home, path.join(a.root, "other")), keys, "another install gets its own folder");
});

test("KINBOT_HOME spelled through a link names the same folder", async (t) => {
  const a = install(t);
  symlinkSync(a.kinbotHome, path.join(a.root, "alias"));
  assert.equal(appKeysDir(a.home, path.join(a.root, "alias")), a.dir());
  // A data folder not made yet is named by its parent's real path, so making it later doesn't move the keys.
  const later = path.join(a.root, "alias", "nested");
  assert.equal(appKeysDir(a.home, later), appKeysDir(a.home, path.join(a.kinbotHome, "nested")));
});

test("the tools' config folder follows XDG_CONFIG_HOME; the keys never do, so the CLI and the service agree", () => {
  assert.equal(configHome({ XDG_CONFIG_HOME: "/x/conf" }, "/h"), "/x/conf");
  assert.equal(configHome({ XDG_CONFIG_HOME: "rel" }, "/h"), path.join("/h", ".config"));
  assert.equal(configHome({}, "/h"), path.join("/h", ".config"));
});

test("with bots not isolated, the password and push keys main kept loose in .botapp move in once; secrets never do", async (t) => {
  const a = install(t);
  mkdirSync(path.join(a.appDir, "keys"));
  writeFileSync(path.join(a.appDir, "keys", "access.json"), '{"password":{"planted":1}}');
  writeFileSync(path.join(a.appDir, "session-secret"), "a".repeat(64));
  writeFileSync(path.join(a.appDir, "device-secret"), "b".repeat(64));
  writeFileSync(path.join(a.appDir, "access.json"), '{"password":{}}');
  writeFileSync(path.join(a.appDir, "push.json"), '{"subs":[]}');
  writeFileSync(path.join(a.appDir, "shared-memory.md"), "notes");
  const keys = await prepareAppKeys(a.where, quiet);
  assert.equal(readFileSync(path.join(keys, "access.json"), "utf8"), '{"password":{}}', "main's loose file, not keys/");
  assert.equal(readFileSync(path.join(keys, "push.json"), "utf8"), '{"subs":[]}');
  assert.ok(!existsSync(path.join(keys, "session-secret")) && !existsSync(path.join(keys, "device-secret")));
  for (const old of ["keys", "access.json", "push.json", "session-secret", "device-secret"])
    assert.ok(!existsSync(path.join(a.appDir, old)), old);
  assert.equal(readFileSync(path.join(a.appDir, "shared-memory.md"), "utf8"), "notes", "what bots read stays");
});

test("with bots isolated, a new keys' folder takes nothing a bot could have put in .botapp", async (t) => {
  const a = install(t, { isolated: true });
  // What a bot inside the sandbox can write: a session key it knows, and its own password hash.
  mkdirSync(path.join(a.appDir, "keys"));
  writeFileSync(path.join(a.appDir, "keys", "session-secret"), "c".repeat(64));
  writeFileSync(path.join(a.appDir, "keys", "access.json"), '{"password":{"bot":1}}');
  writeFileSync(path.join(a.appDir, "access.json"), '{"password":{"bot":1}}');
  writeFileSync(path.join(a.appDir, "push.json"), "{}");
  const warnings: string[] = [];
  const keys = await prepareAppKeys(a.where, (message) => warnings.push(message));
  assert.deepEqual(readdirSync(keys), [".moved-in"]);
  for (const old of ["keys", "access.json", "push.json"]) assert.ok(!existsSync(path.join(a.appDir, old)), old);
  assert.equal(warnings.filter((w) => /without reading it/.test(w)).length, 3, warnings.join("\n"));
});

test("a loose key that is a link is never read", async (t) => {
  const a = install(t);
  writeFileSync(path.join(a.root, "elsewhere.json"), '{"password":{"linked":1}}');
  symlinkSync(path.join(a.root, "elsewhere.json"), path.join(a.appDir, "access.json"));
  const keys = await prepareAppKeys(a.where, quiet);
  assert.ok(!existsSync(path.join(keys, "access.json")));
  assert.ok(!existsSync(path.join(a.appDir, "access.json")));
  assert.equal(
    readFileSync(path.join(a.root, "elsewhere.json"), "utf8"),
    '{"password":{"linked":1}}',
    "its target stays",
  );
});

test("with bots isolated, a link a bot could swap on the way to the keys or KINBOT_HOME refuses the keys", async (t) => {
  // `~/.config` is a link (a dotfiles setup): inside the sandbox a bot can point it at a folder of its own.
  const a = install(t, { isolated: true });
  mkdirSync(path.join(a.root, "dotfiles"));
  symlinkSync(path.join(a.root, "dotfiles"), a.configDir);
  await assert.rejects(prepareAppKeys(a.where, quiet), /\.config is a link .*keys' folder/);
  assert.deepEqual(readdirSync(path.join(a.root, "dotfiles")), [], "nothing was made behind the link");
  // Not isolated, the same link is the user's and is followed.
  const keys = await prepareAppKeys({ ...a.where, isolated: false }, quiet);
  assert.doesNotThrow(() => assertAppKeys(keys));
  assert.throws(() => assertAppKeys(keys, { isolated: true }), /\.config, on the way .* became a link/);

  const b = install(t, { isolated: true });
  rmSync(b.kinbotHome, { recursive: true });
  mkdirSync(path.join(b.root, "disk"));
  symlinkSync(path.join(b.root, "disk"), b.kinbotHome);
  assert.match(isolationTrustProblem(b.home, b.kinbotHome)!, /\.kinbot is a link .*KINBOT_HOME/);
  await assert.rejects(prepareAppKeys(b.where, quiet), /point KINBOT_HOME at the real folder/);

  const c = install(t, { isolated: true });
  mkdirSync(path.join(c.root, "evil"));
  mkdirSync(c.configDir);
  symlinkSync(path.join(c.root, "evil"), path.join(c.configDir, "kinbot"));
  await assert.rejects(prepareAppKeys(c.where, quiet), /kinbot is a link/);
  assert.ok(lstatSync(path.join(c.configDir, "kinbot")).isSymbolicLink(), "refused, not repaired");
});

test("after the move, keys a bot leaves in .botapp are deleted, never read", async (t) => {
  const a = install(t);
  writeFileSync(path.join(a.appDir, "access.json"), '{"password":{}}');
  const keys = await prepareAppKeys(a.where, quiet);
  writeFileSync(path.join(a.appDir, "access.json"), '{"tunnel":{"enabled":true}}');
  mkdirSync(path.join(a.appDir, "keys"));
  writeFileSync(path.join(a.appDir, "keys", "push.json"), "{}");
  const warnings: string[] = [];
  await prepareAppKeys(a.where, (message) => warnings.push(message));
  assert.equal(readFileSync(path.join(keys, "access.json"), "utf8"), '{"password":{}}');
  assert.ok(!existsSync(path.join(keys, "push.json")));
  assert.ok(!existsSync(path.join(a.appDir, "access.json")) && !existsSync(path.join(a.appDir, "keys")));
  assert.equal(warnings.length, 2, warnings.join("\n"));
});

test("a .botapp the user linked elsewhere stays a link, with everything behind it", async (t) => {
  const a = install(t);
  const data = path.join(a.root, "disk", "botapp");
  mkdirSync(data, { recursive: true });
  writeFileSync(path.join(data, "kinbot.db"), "db");
  rmSync(a.appDir, { recursive: true });
  symlinkSync(data, a.appDir);
  await prepareAppKeys(a.where, quiet);
  assert.ok(lstatSync(a.appDir).isSymbolicLink());
  assert.equal(readFileSync(path.join(a.appDir, "kinbot.db"), "utf8"), "db");
});

test("bots not isolated, a link where the keys' folder goes is replaced by an empty folder, and nothing is moved in", async (t) => {
  const a = install(t);
  const elsewhere = path.join(a.root, "elsewhere");
  mkdirSync(elsewhere);
  mkdirSync(path.join(a.configDir, "kinbot"), { recursive: true });
  symlinkSync(elsewhere, path.join(a.configDir, "kinbot", "keys"));
  // Whoever planted the link may have planted these too.
  writeFileSync(path.join(a.appDir, "access.json"), '{"tunnel":{"enabled":true}}');
  const warnings: string[] = [];
  const keys = await prepareAppKeys(a.where, (message) => warnings.push(message));
  assert.ok(!lstatSync(path.dirname(keys)).isSymbolicLink());
  assert.deepEqual(readdirSync(elsewhere), [], "nothing was written where the link pointed");
  assert.ok(!existsSync(path.join(keys, "access.json")), "a planted access.json is not taken in");
  assert.ok(!existsSync(path.join(a.appDir, "access.json")));
  assert.ok(
    warnings.some((w) => /password set in the app.*gone/.test(w)),
    warnings.join("\n"),
  );
});

test("a key write is refused when a folder on the way became a link, or the folder is a file, open or gone", async (t) => {
  const a = install(t);
  const keys = await prepareAppKeys(a.where, quiet);
  assert.doesNotThrow(() => assertAppKeys(keys));
  if (process.platform !== "win32") {
    chmodSync(keys, 0o755);
    assert.throws(() => assertAppKeys(keys), /open to other users/);
    chmodSync(keys, 0o700);
  }
  // Something moves `kinbot` out and links its place to a folder of its own.
  const kinbot = path.join(a.configDir, "kinbot");
  renameSync(kinbot, path.join(a.root, "evil"));
  symlinkSync(path.join(a.root, "evil"), kinbot);
  assert.throws(() => assertAppKeys(keys), /became a link/);
  rmSync(kinbot);
  mkdirSync(path.dirname(keys), { recursive: true });
  writeFileSync(keys, "");
  assert.throws(() => assertAppKeys(keys), /not a folder/);
  rmSync(keys);
  assert.throws(() => assertAppKeys(keys), /missing/);
});

const owners = { skip: process.platform === "win32" && "a POSIX owner, and sudo" };
test("a keys' folder another user owns fails with what to run, not a raw EPERM", owners, async (t) => {
  const a = install(t);
  await prepareAppKeys(a.where, quiet);
  const real = process.getuid!;
  // The folder stays the user's; Kinbot is made to see it as someone else's (`sudo kinbot password` made it root's).
  process.getuid = () => real() + 1;
  t.after(() => (process.getuid = real));
  await assert.rejects(prepareAppKeys(a.where, quiet), (error: Error) => {
    assert.match(error.message, /belongs to another user.*sudo chown -R "\$USER" .*kinbot/);
    assert.doesNotMatch(error.message, /Restart/);
    return true;
  });
  assert.throws(() => assertAppKeys(a.dir()), /sudo chown -R/);
});
