// The config folders under isolation: a link that blocks the switch comes with the change that fixes it (#161), a keys'
// folder that has to start again keeps what it can find and says what it lost (#162), and the gateway's fixed-name files
// and its database are never written through a link (#175). Temp folders only.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { appKeysDir, isolationTrustError, keysRootOf, prepareAppKeys } from "./app-keys.mts";
import { answerClosedPage } from "./closed-page.mts";
import { foldersChecks } from "./health.mts";
import { isolationPlan, linkedSecretError } from "./isolation.mts";
import { keyOpensVault } from "./keys-move.mts";
import { readStartedEmpty, recordStartedEmpty, STARTED_EMPTY } from "./keys-kept.mts";
import { findLeftovers } from "./leftovers.mts";
import { databaseLinkFix, linkFix } from "./link-fix.mts";
import { checkFoldersBelow, replaceFile, replaceFileSync, unlinkedDatabase } from "./safe-write.mts";
import { translate } from "../shared/i18n/index.mts";
import { createCloudTranscription } from "./cloud-transcription.mts";
import { encrypt, firstSealed, loadOrCreateKey, refuseNewKeys } from "./vault.mts";

const quiet = () => {};

/** A temp HOME with a data folder and its `.botapp`. */
function install(t: TestContext) {
  // By its real path: macOS's /var/folders is a link to /private/var, and the fixes name the real one.
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "config-folders-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = root;
  const kinbotHome = path.join(root, ".kinbot");
  const appDir = path.join(kinbotHome, "bots", ".botapp");
  mkdirSync(appDir, { recursive: true });
  return { root, home, kinbotHome, appDir };
}

const sh = (command: string, env: NodeJS.ProcessEnv = process.env) => {
  const result = spawnSync("bash", ["-c", command], { encoding: "utf8", env });
  assert.equal(result.status, 0, result.stderr);
};

// ---------- #161 ----------

test("#161: ~/.config as a link refuses the switch, and the change offered makes it work with every file kept", async (t) => {
  if (process.platform === "win32") return t.skip("links");
  const a = install(t);
  const dotfiles = path.join(a.root, "dotfiles", "config");
  mkdirSync(path.join(dotfiles, "fish"), { recursive: true });
  writeFileSync(path.join(dotfiles, "fish", "config.fish"), "set x 1\n");
  symlinkSync(dotfiles, path.join(a.home, ".config"));
  const problem = isolationTrustError(a.home, a.kinbotHome);
  assert.ok(problem, "refused");
  assert.match(problem.message, /\.config is a link/);
  assert.ok(problem.fix, "with the change that fixes it");
  sh(problem.fix);
  assert.equal(isolationTrustError(a.home, a.kinbotHome), null, "after it, the switch can go on");
  assert.ok(lstatSync(path.join(a.home, ".config")).isDirectory());
  assert.equal(readFileSync(path.join(a.home, ".config", "fish", "config.fish"), "utf8"), "set x 1\n");
  assert.ok(lstatSync(dotfiles).isSymbolicLink(), "the dotfiles' place still leads there");
  assert.equal(readFileSync(path.join(dotfiles, "fish", "config.fish"), "utf8"), "set x 1\n");
});

test("#161: KINBOT_HOME through a link is pointed at the real folder, and its keys stay the same", async (t) => {
  if (process.platform === "win32") return t.skip("links");
  const a = install(t);
  const disk = path.join(a.root, "disk", "kinbot");
  mkdirSync(path.dirname(disk), { recursive: true });
  renameSync(a.kinbotHome, disk);
  symlinkSync(disk, a.kinbotHome);
  const problem = isolationTrustError(a.home, a.kinbotHome);
  assert.match(problem?.message ?? "", /on the way to KINBOT_HOME/);
  assert.equal(problem?.fix, `KINBOT_HOME='${disk}' kinbot service install && kinbot service restart`);
  assert.equal(isolationTrustError(a.home, disk), null);
  assert.equal(appKeysDir(a.home, disk), appKeysDir(a.home, a.kinbotHome), "the keys' folder doesn't change");
});

test("#161: a hidden file kept as a link (.env) comes with the change too", async (t) => {
  if (process.platform === "win32") return t.skip("links");
  const a = install(t);
  const real = path.join(a.root, "dotfiles", "kinbot.env");
  mkdirSync(path.dirname(real), { recursive: true });
  writeFileSync(real, "T3_URL=http://127.0.0.1:3773\n");
  symlinkSync(real, path.join(a.kinbotHome, ".env"));
  const plan = isolationPlan({
    home: a.home,
    kinbotHome: a.kinbotHome,
    botsRoot: path.dirname(a.appDir),
    vaultFile: path.join(a.kinbotHome, "vault.enc"),
    vaultKeyFile: path.join(a.kinbotHome, ".vault-key"),
  });
  const linked = linkedSecretError(plan);
  assert.match(linked?.message ?? "", /\.env is a link/);
  sh(linked!.fix!);
  assert.equal(linkedSecretError(plan), null);
  assert.equal(readFileSync(path.join(a.kinbotHome, ".env"), "utf8"), "T3_URL=http://127.0.0.1:3773\n");
});

test("#161: a link to nothing is offered an empty folder; nothing is offered where the move can't work", (t) => {
  if (process.platform === "win32") return t.skip("links");
  const a = install(t);
  const dangling = path.join(a.root, "gone");
  symlinkSync(path.join(a.root, "nowhere"), dangling);
  assert.equal(linkFix(dangling, { kinbotHome: a.kinbotHome }), `rm '${dangling}' && mkdir -m 700 '${dangling}'`);
  const up = path.join(a.root, "a", "b");
  mkdirSync(up, { recursive: true });
  symlinkSync(path.join(a.root, "a"), path.join(up, "loop"));
  assert.equal(linkFix(path.join(up, "loop"), { kinbotHome: a.kinbotHome }), null, "a folder can't move inside itself");
  assert.equal(linkFix(`${a.root}/it's`, { kinbotHome: a.kinbotHome }), null);
});

test("#161: a folder made again where the link was, between the rm and the mv, is not nested into", (t) => {
  if (process.platform !== "linux") return t.skip("GNU mv -T");
  const a = install(t);
  const dotfiles = path.join(a.root, "dotfiles", "config");
  mkdirSync(path.join(dotfiles, "fish"), { recursive: true });
  writeFileSync(path.join(dotfiles, "fish", "config.fish"), "set x 1\n");
  const link = path.join(a.home, ".config");
  symlinkSync(dotfiles, link);
  const fix = linkFix(link, { kinbotHome: a.kinbotHome })!;
  // A desktop program makes ~/.config again right after the rm: an empty folder is taken over, a full one stops the move.
  sh(fix.replace(" && mv ", ` && mkdir '${link}' && mv `));
  assert.equal(readFileSync(path.join(link, "fish", "config.fish"), "utf8"), "set x 1\n");
  assert.ok(!existsSync(path.join(link, "config")), "not nested");
});

// ---------- #162 ----------

test("#162: a repaired link keeps what it led to, and leaves the old place alone", async (t) => {
  if (process.platform === "win32") return t.skip("links");
  const a = install(t);
  const keys = appKeysDir(a.home, a.kinbotHome);
  const elsewhere = path.join(a.root, "dotfiles", "kinbot");
  const installKeys = path.join(elsewhere, "keys", path.basename(keys));
  mkdirSync(installKeys, { recursive: true });
  writeFileSync(path.join(installKeys, "access.json"), '{"password":1}', { mode: 0o600 });
  writeFileSync(path.join(installKeys, "vault-key"), randomBytes(32), { mode: 0o600 });
  mkdirSync(path.join(a.home, ".config"), { recursive: true });
  symlinkSync(elsewhere, path.join(a.home, ".config", "kinbot"));
  const warnings: string[] = [];
  assert.equal(await prepareAppKeys({ ...a, isolated: false }, (line) => warnings.push(line)), keys);
  assert.ok(lstatSync(path.join(a.home, ".config", "kinbot")).isDirectory(), "a real folder now");
  assert.equal(readFileSync(path.join(keys, "access.json"), "utf8"), '{"password":1}', "the password is kept");
  assert.ok(existsSync(path.join(keys, "vault-key")), "the vault key is kept");
  assert.equal(lstatSync(path.join(keys, "access.json")).mode & 0o777, 0o600);
  assert.equal(readStartedEmpty(keys), null, "nothing lost, nothing for Health");
  assert.ok(existsSync(path.join(installKeys, "access.json")), "the old place is the way back");
  assert.match(warnings.join("\n"), /a copy of what .* held/);
});

test("#162: what a repaired link held that can't be copied is written down for Health, by name", async (t) => {
  if (process.platform === "win32") return t.skip("links");
  const a = install(t);
  const keys = appKeysDir(a.home, a.kinbotHome);
  const elsewhere = path.join(a.root, "elsewhere");
  mkdirSync(elsewhere);
  writeFileSync(path.join(elsewhere, "push.json"), "{}");
  symlinkSync(path.join(a.root, "outside"), path.join(elsewhere, "access.json")); // a link inside isn't followed
  mkdirSync(path.dirname(keys), { recursive: true });
  symlinkSync(elsewhere, keys);
  await prepareAppKeys({ ...a, isolated: false }, quiet);
  assert.ok(existsSync(path.join(keys, "push.json")));
  assert.deepEqual(readStartedEmpty(keys), {
    at: readStartedEmpty(keys)!.at,
    why: "repaired",
    lost: ["access.json"],
    from: elsewhere,
  });
});

test("#162: a link to nothing starts empty, and Health says exactly which keys are gone", async (t) => {
  if (process.platform === "win32") return t.skip("links");
  const a = install(t);
  const keys = appKeysDir(a.home, a.kinbotHome);
  mkdirSync(path.dirname(keys), { recursive: true });
  symlinkSync(path.join(a.root, "nowhere"), keys);
  await prepareAppKeys({ ...a, isolated: false }, quiet);
  const lost = readStartedEmpty(keys);
  assert.deepEqual(lost?.lost, ["*"]);
  const [row] = foldersChecks({ keysDir: keys, lost, leftovers: [] });
  assert.equal(row?.id, "keys-lost");
  assert.equal(row?.needsYou, true);
  const guide = row?.guide?.join("\n") ?? "";
  for (const what of [/password set in the app/, /Tailscale and tunnel/, /push subscriptions/, /vault key/])
    assert.match(guide, what);
  assert.match(guide, new RegExp(STARTED_EMPTY));
});

/** A data folder with a vault, and its keys' folder with the key that opens it and a password. */
async function dataWithVault(a: ReturnType<typeof install>) {
  const key = randomBytes(32);
  writeFileSync(path.join(a.appDir, "kinbot.db"), "");
  writeFileSync(path.join(a.kinbotHome, "vault.enc"), JSON.stringify(encrypt(key, { items: [] })));
  const keys = await prepareAppKeys({ ...a, isolated: false }, quiet);
  writeFileSync(path.join(keys, "vault-key"), key, { mode: 0o600 });
  writeFileSync(path.join(keys, "access.json"), '{"password":1}', { mode: 0o600 });
  return keys;
}

test("#162: a data folder that moved takes the keys whose vault key opens its vault; the old folder stays", async (t) => {
  const a = install(t);
  const old = await dataWithVault(a);
  // The old folder once lost something itself: that is its story, not this one's.
  await recordStartedEmpty(old, { why: "repaired", lost: ["push.json"] });
  const moved = path.join(a.root, "disk", "kinbot");
  mkdirSync(path.dirname(moved));
  renameSync(a.kinbotHome, moved);
  const b = { ...a, kinbotHome: moved, appDir: path.join(moved, "bots", ".botapp") };
  const keys = await prepareAppKeys(
    {
      ...b,
      isolated: false,
      ownVault: (other) => keyOpensVault(path.join(other, "vault-key"), path.join(moved, "vault.enc")),
    },
    quiet,
  );
  assert.notEqual(keys, old);
  assert.equal(readFileSync(path.join(keys, "access.json"), "utf8"), '{"password":1}', "the password came along");
  assert.ok(keyOpensVault(path.join(keys, "vault-key"), path.join(moved, "vault.enc")), "and the vault key");
  assert.equal(readStartedEmpty(keys), null);
  assert.ok(existsSync(path.join(old, "access.json")), "the old folder is kept");
});

test("#162: a moved data folder no keys' folder proves starts empty, and Health says so", async (t) => {
  const a = install(t);
  await dataWithVault(a);
  const moved = path.join(a.root, "moved");
  renameSync(a.kinbotHome, moved);
  writeFileSync(path.join(moved, "vault.enc"), JSON.stringify(encrypt(randomBytes(32), { items: [] }))); // another vault
  const b = { ...a, kinbotHome: moved, appDir: path.join(moved, "bots", ".botapp") };
  const keys = await prepareAppKeys(
    {
      ...b,
      isolated: false,
      ownVault: (other) => keyOpensVault(path.join(other, "vault-key"), path.join(moved, "vault.enc")),
    },
    quiet,
  );
  assert.ok(!existsSync(path.join(keys, "access.json")), "nobody else's keys are taken");
  assert.equal(readStartedEmpty(keys)?.why, "moved");
  assert.equal(foldersChecks({ keysDir: keys, lost: readStartedEmpty(keys), leftovers: [] })[0]?.state, "warn");
});

test("#162: a first start (no other install, no database yet) writes nothing for Health", async (t) => {
  const a = install(t);
  const keys = await prepareAppKeys({ ...a, isolated: false }, quiet);
  assert.equal(readStartedEmpty(keys), null);
  assert.equal(path.dirname(keys), keysRootOf(a.home));
});

test("#162: with the vault there and its key gone, no new key is made", async (t) => {
  const a = install(t);
  const keyFile = path.join(a.root, "vault-key");
  t.after(() => refuseNewKeys(() => null));
  refuseNewKeys((file) => (file === keyFile ? "the vault is there" : null));
  await assert.rejects(loadOrCreateKey(keyFile), (error: Error & { status?: number }) => {
    assert.equal(error.status, 503);
    assert.match(error.message, /the vault is there/);
    return true;
  });
  assert.ok(!existsSync(keyFile));
  assert.equal(
    (await loadOrCreateKey(path.join(a.root, "other-key"))).length,
    32,
    "another key file is made as before",
  );
});

test("#162: with no vault but a sealed key file there (transcription, router, voice), no new key is made", async (t) => {
  const a = install(t);
  const keyFile = path.join(a.root, "vault-key");
  const sealed = path.join(a.root, "transcription.json");
  const files = [path.join(a.root, "vault.enc"), sealed, path.join(a.root, "router.json")];
  assert.equal(firstSealed(files), null, "nothing sealed: a first key may be made");
  writeFileSync(sealed, JSON.stringify(encrypt(randomBytes(32), { provider: "openai", keys: { openai: "sk-x" } })));
  assert.equal(firstSealed(files), sealed);
  t.after(() => refuseNewKeys(() => null));
  refuseNewKeys((file) => (file === keyFile && firstSealed(files) ? `${firstSealed(files)} is there` : null));
  await assert.rejects(loadOrCreateKey(keyFile), /transcription\.json is there/);
  // Reading the transcription settings never makes a key, even with no refusal set.
  refuseNewKeys(() => null);
  const transcription = createCloudTranscription({ file: sealed, keyFile });
  await assert.rejects(transcription.status());
  assert.ok(!existsSync(keyFile), "no key was made");
});

test("#162: the closed page says what is wrong in plain words, with the fix and the off switch to copy", async (t) => {
  const server = http.createServer((req, res) =>
    answerClosedPage(req, res, {
      title: "closed.untrusted.title",
      text: "closed.untrusted.text",
      how: "closed.untrusted.how",
      found: "/h/.config is a link <b>",
      commands: [
        { lead: "closed.untrusted.fix", command: "rm '/h/.config' && mv x y" },
        { lead: "closed.untrusted.off", command: "kinbot isolation off" },
      ],
      json: { code: "isolation-untrusted", fix: "rm '/h/.config' && mv x y", off: "kinbot isolation off" },
    }),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const api = await fetch(`${url}/api/isolation`);
  assert.equal(api.status, 503);
  assert.deepEqual(await api.json(), {
    code: "isolation-untrusted",
    fix: "rm '/h/.config' && mv x y",
    off: "kinbot isolation off",
  });
  const page = await fetch(`${url}/`, { headers: { accept: "text/html", "accept-language": "pt-BR" } });
  assert.equal(page.status, 503);
  const html = await page.text();
  assert.match(html, /O Kinbot está fechado/);
  assert.match(html, /data-copy="kinbot isolation off"/);
  assert.match(html, /data-copy="rm &#39;\/h\/\.config&#39; &amp;&amp; mv x y"/);
  assert.match(html, /is a link &lt;b&gt;/, "what was found, escaped");
});

// ---------- #175 ----------

test("#175: while bots are isolated, a fixed-name file is never written through a folder swapped for a link", async (t) => {
  if (process.platform === "win32") return t.skip("links");
  const a = install(t);
  const target = path.join(a.root, "target");
  mkdirSync(target);
  symlinkSync(target, path.join(a.appDir, "machines"));
  let on = true;
  checkFoldersBelow([a.kinbotHome, a.appDir], () => on);
  t.after(() => checkFoldersBelow([], () => false));
  await assert.rejects(replaceFile(path.join(a.appDir, "machines", "cache.json"), "{}"), /machines is a link/);
  assert.throws(() => replaceFileSync(path.join(a.appDir, "machines", "cache.json"), "{}"), /machines is a link/);
  assert.ok(!existsSync(path.join(target, "cache.json")), "nothing landed where the link points");
  await replaceFile(path.join(a.appDir, "tunnel-url"), "x", 0o600); // a file right in a root is fine
  on = false;
  await replaceFile(path.join(a.appDir, "machines", "cache.json"), "{}"); // bots not isolated: as before
  assert.ok(existsSync(path.join(target, "cache.json")));
});

test("#175: `.botapp` itself on another disk (a link) is still accepted", async (t) => {
  if (process.platform === "win32") return t.skip("links");
  const a = install(t);
  const disk = path.join(a.root, "disk-botapp");
  renameSync(a.appDir, disk);
  symlinkSync(disk, a.appDir);
  mkdirSync(path.join(disk, "machines"));
  checkFoldersBelow([a.kinbotHome, a.appDir], () => true);
  t.after(() => checkFoldersBelow([], () => false));
  await replaceFile(path.join(a.appDir, "machines", "cache.json"), "{}");
  assert.ok(existsSync(path.join(disk, "machines", "cache.json")));
});

test("#175: the bots' folder on another disk (a link) still takes the bots' own files", async (t) => {
  if (process.platform === "win32") return t.skip("links");
  const a = install(t);
  const botsRoot = path.dirname(a.appDir);
  const disk = path.join(a.root, "disk-bots");
  renameSync(botsRoot, disk);
  symlinkSync(disk, botsRoot);
  mkdirSync(path.join(disk, "atlas", "memory"), { recursive: true });
  // The roots the gateway names: KINBOT_HOME, the bots' folder, `.botapp`.
  checkFoldersBelow([a.kinbotHome, botsRoot, a.appDir], () => true);
  t.after(() => checkFoldersBelow([], () => false));
  await replaceFile(path.join(botsRoot, "atlas", "memory", "MEMORY.md"), "# notes");
  assert.equal(readFileSync(path.join(disk, "atlas", "memory", "MEMORY.md"), "utf8"), "# notes");
  // A folder inside it swapped for a link is still refused.
  const elsewhere = path.join(a.root, "elsewhere");
  mkdirSync(elsewhere);
  rmSync(path.join(disk, "atlas", "memory"), { recursive: true });
  symlinkSync(elsewhere, path.join(disk, "atlas", "memory"));
  await assert.rejects(replaceFile(path.join(botsRoot, "atlas", "memory", "MEMORY.md"), "x"), /memory is a link/);
});

test("#175: SQLite's companions are never links, and a linked database is refused with its fix", async (t) => {
  if (process.platform === "win32") return t.skip("links");
  const a = install(t);
  const db = path.join(a.appDir, "kinbot.db");
  writeFileSync(db, "");
  const victim = path.join(a.root, "victim");
  writeFileSync(victim, "keep me");
  symlinkSync(victim, `${db}-wal`);
  await unlinkedDatabase(db, { fix: () => null, warn: quiet });
  assert.ok(!existsSync(`${db}-wal`), "the link went");
  assert.equal(readFileSync(victim, "utf8"), "keep me", "what it pointed at is untouched");
  rmSync(db);
  const real = path.join(a.root, "real.db");
  writeFileSync(real, "");
  symlinkSync(real, db);
  await assert.rejects(
    unlinkedDatabase(db, { fix: databaseLinkFix, warn: quiet }),
    (error: Error & { fix?: string }) => {
      assert.match(error.message, /kinbot\.db: it is a link/);
      assert.equal(error.fix, databaseLinkFix(db));
      assert.match(error.fix!, /-wal/);
      return true;
    },
  );
});

test("#175: the command for a linked database moves its last writes (-wal) with it, with the service stopped", (t) => {
  if (process.platform === "win32") return t.skip("links");
  const a = install(t);
  const db = path.join(a.appDir, "kinbot.db");
  const real = path.join(a.root, "disk", "kinbot.db");
  mkdirSync(path.dirname(real));
  writeFileSync(real, "pages");
  writeFileSync(`${real}-wal`, "the last writes");
  writeFileSync(`${real}-shm`, "index");
  symlinkSync(real, db);
  const fix = databaseLinkFix(db)!;
  assert.ok(fix.startsWith("kinbot service stop && "), fix);
  // A stand-in for the CLI that notes what it was asked.
  const bin = path.join(a.root, "bin");
  mkdirSync(bin);
  const said = path.join(a.root, "said");
  writeFileSync(path.join(bin, "kinbot"), `#!/bin/sh\necho "$*" >> '${said}'\n`, { mode: 0o755 });
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
  sh(fix, env);
  assert.equal(readFileSync(said, "utf8"), "service stop\nservice start\n");
  assert.ok(lstatSync(db).isFile());
  assert.equal(readFileSync(db, "utf8"), "pages");
  assert.equal(readFileSync(`${db}-wal`, "utf8"), "the last writes");
  assert.equal(readFileSync(`${db}-shm`, "utf8"), "index");
  assert.ok(!existsSync(`${real}-wal`));
  assert.ok(lstatSync(real).isSymbolicLink(), "the old place leads to it");
  // Run again (a cut, or by mistake): it stops before touching anything.
  const again = spawnSync("bash", ["-c", fix], { encoding: "utf8", env });
  assert.notEqual(again.status, 0);
  assert.equal(readFileSync(db, "utf8"), "pages");
  assert.equal(readFileSync(`${db}-wal`, "utf8"), "the last writes");
  // With no service to stop, nothing moves.
  rmSync(db);
  rmSync(real);
  writeFileSync(real, "pages");
  symlinkSync(real, db);
  writeFileSync(path.join(bin, "kinbot"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  assert.notEqual(spawnSync("bash", ["-c", databaseLinkFix(db)!], { env }).status, 0);
  assert.ok(lstatSync(db).isSymbolicLink());
  assert.equal(readFileSync(real, "utf8"), "pages");
});

test("#175: Health lists a renamed copy of a hidden folder or file, and nothing else", async (t) => {
  const a = install(t);
  const botsRoot = path.dirname(a.appDir);
  const plan = isolationPlan({
    home: a.home,
    kinbotHome: a.kinbotHome,
    botsRoot,
    vaultFile: path.join(a.kinbotHome, "vault.enc"),
    vaultKeyFile: path.join(a.kinbotHome, ".vault-key"),
  });
  mkdirSync(path.join(a.appDir, "machines"));
  mkdirSync(path.join(botsRoot, ".botapp.old", "machines"), { recursive: true });
  mkdirSync(path.join(a.appDir, "machines~"));
  writeFileSync(path.join(a.kinbotHome, ".env"), "");
  writeFileSync(path.join(a.kinbotHome, ".env.bak"), "BOT_PASSWORD=x");
  writeFileSync(path.join(a.kinbotHome, ".envoy"), ""); // another name that happens to start the same
  mkdirSync(path.join(botsRoot, "alpha"));
  const found = findLeftovers(plan);
  assert.deepEqual(
    found,
    [
      path.join(botsRoot, ".botapp.old"),
      path.join(a.appDir, "machines~"),
      path.join(a.kinbotHome, ".env.bak"),
    ].toSorted(),
  );
  const [row] = foldersChecks({ keysDir: "/k", lost: null, leftovers: found });
  assert.equal(row?.id, "hidden-copies");
  assert.deepEqual(row?.guide?.slice(0, 3), found);
});

test("Health names each file above the bots' folders with what it does, in both languages, and never as a fault of the owner's own", () => {
  const above = {
    planted: [
      { file: "/home/me/.kinbot/CLAUDE.md", does: "obeyed" as const },
      { file: "/home/me/.t3/.mcp.json", does: "runs" as const },
    ],
    yours: [{ file: "/home/me/CLAUDE.md", does: "obeyed" as const }],
  };
  assert.deepEqual(foldersChecks({ keysDir: "/k", lost: null, leftovers: [], above: { planted: [], yours: [] } }), []);
  const [bad, mine] = foldersChecks({ keysDir: "/k", lost: null, leftovers: [], above });
  assert.deepEqual([bad?.id, bad?.state, bad?.needsYou], ["files-above", "warn", true]);
  assert.match(bad!.guide![0]!, /^\/home\/me\/\.kinbot\/CLAUDE\.md \(every bot reads it/);
  assert.match(bad!.guide![1]!, /^\/home\/me\/\.t3\/\.mcp\.json \(it can start a program/);
  assert.deepEqual([mine?.id, mine?.state, mine?.needsYou], ["files-above-yours", "optional", undefined]);
  for (const count of [1, 2])
    assert.doesNotMatch(translate("pt-BR", "health.above.message", { count, product: "Kinbot" }), /[{}#]/);
});
