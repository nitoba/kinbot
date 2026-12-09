// `~/.threebot` → `~/.kinbot`, in a temp HOME: an old layout becomes the new one, a second run changes nothing, a run cut
// anywhere is finished by the next, and two folders with data are refused. Never the real ~/.threebot.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  realpathSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { keysRootOf } from "./fork-app-keys.mts";
import {
  claudeFolderName,
  ensureHome,
  legacyHomeLinkOf,
  MIGRATED_MARK,
  MOVING_MARK,
  moveHome,
} from "./fork-home-migration.mts";
import { adoptLegacyEnv, noteLegacyEnv, resolveHome, sameFolder } from "./fork-legacy.mts";
import { testDir } from "./fork-testdirs.mts";

const sha = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);

/** A HOME laid out like an install from before the rename: data, bots, an installed version, keys, Claude transcripts. */
function oldInstall() {
  const osHome = realpathSync(testDir("kb-home-"));
  const legacy = path.join(osHome, ".threebot");
  const target = path.join(osHome, ".kinbot");
  mkdirSync(path.join(legacy, "bots", "alpha", ".bot"), { recursive: true });
  mkdirSync(path.join(legacy, "bots", ".botapp"), { recursive: true });
  mkdirSync(path.join(legacy, "runtime", "versions", "0.2.0"), { recursive: true });
  symlinkSync(path.join(legacy, "runtime", "versions", "0.2.0"), path.join(legacy, "runtime", "current"));
  symlinkSync(path.join(legacy, "runtime", "versions", "0.1.9"), path.join(legacy, "runtime", "previous"));
  writeFileSync(
    path.join(legacy, ".env"),
    `PORT=3790\nBOTS_ROOT=${legacy}/bots\nT3_TOKEN_FILE="${legacy}/t3-token"\nHOST=127.0.0.1\n`,
  );
  writeFileSync(
    path.join(legacy, "profiles.json"),
    JSON.stringify([{ id: "work", t3SecretsDir: `${legacy}/profiles/work/secrets` }]),
  );
  writeFileSync(path.join(legacy, "bots", "alpha", "AGENTS.md"), "alpha\n");
  writeFileSync(path.join(legacy, "bots", ".botapp", "threebot.db"), "db");
  // The keys are named after the real path of the data folder: the old one.
  const oldKeys = path.join(keysRootOf(osHome), sha(legacy));
  mkdirSync(oldKeys, { recursive: true, mode: 0o700 });
  writeFileSync(path.join(oldKeys, "session-secret"), "secret");
  // Claude names a transcript folder after where the session started.
  const claude = path.join(osHome, ".claude");
  for (const name of [
    claudeFolderName(path.join(legacy, "bots", "alpha")),
    claudeFolderName(legacy),
    claudeFolderName(path.join(osHome, "other")),
  ])
    mkdirSync(path.join(claude, "projects", name), { recursive: true });
  return { osHome, legacy, target, oldKeys, claude, env: { HOME: osHome } as NodeJS.ProcessEnv };
}

const run = (l: ReturnType<typeof oldInstall>, env: NodeJS.ProcessEnv = l.env) =>
  ensureHome({ env, osHome: l.osHome, platform: process.platform, setEnv: false });

test("an old layout becomes the new one: renamed, linked, and what names the old path follows", () => {
  const l = oldInstall();
  const result = run(l);
  assert.equal(result.outcome, "moved");
  assert.equal(result.home, l.target);
  assert.ok(lstatSync(l.legacy).isSymbolicLink(), "~/.threebot is a link now");
  assert.equal(realpathSync(l.legacy), l.target);
  assert.equal(
    readFileSync(path.join(l.legacy, "bots", "alpha", "AGENTS.md"), "utf8"),
    "alpha\n",
    "the old path still reaches the bot",
  );
  assert.ok(existsSync(path.join(l.target, "bots", ".botapp", "threebot.db")), "the database is the next step's");
  // The links the runtime follows name the new folder.
  assert.equal(
    readlinkSync(path.join(l.target, "runtime", "current")),
    path.join(l.target, "runtime", "versions", "0.2.0"),
  );
  assert.equal(
    readlinkSync(path.join(l.target, "runtime", "previous")),
    path.join(l.target, "runtime", "versions", "0.1.9"),
  );
  // .env and profiles.json name the new folder, with a copy of each beside it.
  const env = readFileSync(path.join(l.target, ".env"), "utf8");
  assert.match(env, new RegExp(`BOTS_ROOT=${l.target}/bots`));
  assert.match(env, /PORT=3790/);
  assert.doesNotMatch(env, /\.threebot/);
  assert.match(readFileSync(path.join(l.target, ".env.pre-kinbot"), "utf8"), /\.threebot/);
  assert.match(readFileSync(path.join(l.target, "profiles.json"), "utf8"), /\.kinbot\/profiles\/work\/secrets/);
  // The keys' folder is named after the real path: it moved to the new name, or the password and sessions would be gone.
  const newKeys = path.join(keysRootOf(l.osHome), sha(l.target));
  assert.equal(readFileSync(path.join(newKeys, "session-secret"), "utf8"), "secret");
  assert.equal(existsSync(l.oldKeys), false);
  // Claude's transcripts of the bot and of the folder itself follow; an unrelated project's stay.
  const projects = readdirSync(path.join(l.claude, "projects")).toSorted();
  assert.deepEqual(
    projects,
    [
      claudeFolderName(path.join(l.target, "bots", "alpha")),
      claudeFolderName(l.target),
      claudeFolderName(path.join(l.osHome, "other")),
    ].toSorted(),
  );
  assert.ok(existsSync(path.join(l.target, MIGRATED_MARK)));
  assert.equal(legacyHomeLinkOf(l.osHome, l.target), l.legacy);
});

test("run twice, the second changes nothing", () => {
  const l = oldInstall();
  assert.equal(run(l).outcome, "moved");
  const before =
    JSON.stringify(readdirSync(l.target).toSorted()) +
    readFileSync(path.join(l.target, MIGRATED_MARK), "utf8") +
    readFileSync(path.join(l.target, ".env"), "utf8");
  const again = run(l);
  assert.equal(again.outcome, "done");
  assert.deepEqual(again.notes, []);
  assert.equal(
    JSON.stringify(readdirSync(l.target).toSorted()) +
      readFileSync(path.join(l.target, MIGRATED_MARK), "utf8") +
      readFileSync(path.join(l.target, ".env"), "utf8"),
    before,
  );
});

test("a run cut after the rename and before the link is finished by the next", () => {
  const l = oldInstall();
  writeFileSync(path.join(l.legacy, MOVING_MARK), "x\n"); // what the first half did: the mark, then the rename
  renameSync(l.legacy, l.target);
  assert.equal(existsSync(l.legacy), false);
  const result = run(l);
  assert.equal(result.outcome, "linked");
  assert.equal(realpathSync(l.legacy), l.target);
  // Every later step ran too: the keys, the transcripts, the links.
  assert.ok(existsSync(path.join(keysRootOf(l.osHome), sha(l.target), "session-secret")));
  assert.equal(
    readlinkSync(path.join(l.target, "runtime", "current")),
    path.join(l.target, "runtime", "versions", "0.2.0"),
  );
  assert.ok(existsSync(path.join(l.target, MIGRATED_MARK)));
});

test("a run cut after the link and before the keys moved is finished by the next", () => {
  const l = oldInstall();
  assert.equal(moveHome({ legacy: l.legacy, target: l.target }).outcome, "moved"); // the folder moved, nothing else yet
  assert.equal(existsSync(path.join(l.target, MIGRATED_MARK)), false);
  const result = run(l);
  assert.equal(result.outcome, "done");
  assert.ok(existsSync(path.join(keysRootOf(l.osHome), sha(l.target), "session-secret")));
  assert.equal(
    readlinkSync(path.join(l.target, "runtime", "previous")),
    path.join(l.target, "runtime", "versions", "0.1.9"),
  );
});

test("a folder renamed by the installer's shell step (a relative link) is the same state", () => {
  const l = oldInstall();
  renameSync(l.legacy, l.target);
  symlinkSync(".kinbot", l.legacy);
  assert.equal(run(l).outcome, "done");
  assert.ok(existsSync(path.join(keysRootOf(l.osHome), sha(l.target), "session-secret")), "the rest still ran");
});

test("both folders with data: refused, nothing changed", () => {
  const l = oldInstall();
  mkdirSync(path.join(l.target, "bots"), { recursive: true });
  writeFileSync(path.join(l.target, "bots", "mine"), "new data");
  const result = run(l);
  assert.equal(result.outcome, "refused");
  assert.match(result.refusal!, /hold data/);
  assert.match(result.refusal!, /mv .*\.threebot .*\.threebot\.old/);
  assert.equal(
    lstatSync(l.legacy).isDirectory() && !lstatSync(l.legacy).isSymbolicLink(),
    true,
    "the old folder is untouched",
  );
  assert.equal(readFileSync(path.join(l.target, "bots", "mine"), "utf8"), "new data");
  assert.equal(readFileSync(path.join(l.legacy, ".env"), "utf8").includes(".threebot"), true);
  assert.equal(existsSync(path.join(l.target, MIGRATED_MARK)), false);
});

test("an empty ~/.kinbot is replaced, never merged", () => {
  const l = oldInstall();
  mkdirSync(l.target);
  assert.equal(run(l).outcome, "moved");
  assert.ok(existsSync(path.join(l.target, "bots", "alpha", "AGENTS.md")));
});

test("a ~/.kinbot with no ~/.threebot beside it gets no link: not on a fresh install, and not when the person deleted it", () => {
  // A fresh install that was never Threebot.
  const osHome = realpathSync(testDir("kb-nolink-"));
  mkdirSync(path.join(osHome, ".kinbot", "bots"), { recursive: true });
  writeFileSync(path.join(osHome, ".kinbot", ".env"), "PORT=3780\n");
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = ensureHome({ env: { HOME: osHome }, osHome, setEnv: false });
    assert.equal(result.outcome, "none");
    assert.equal(result.home, path.join(osHome, ".kinbot"));
    assert.equal(existsSync(path.join(osHome, ".threebot")), false, `no link (run ${attempt + 1})`);
  }
  assert.equal(existsSync(path.join(osHome, ".kinbot", MIGRATED_MARK)), false, "and nothing to record");

  // One that was migrated, whose link the person then removed: it stays removed.
  const l = oldInstall();
  assert.equal(run(l).outcome, "moved");
  rmSync(l.legacy);
  assert.equal(run(l).outcome, "none");
  assert.equal(run(l).outcome, "none");
  assert.equal(existsSync(l.legacy), false);
  assert.equal(
    existsSync(path.join(l.target, MOVING_MARK)),
    false,
    "the mark of a move in progress is gone once it is over",
  );
});

test("a fresh machine has nothing to move", () => {
  const osHome = realpathSync(testDir("kb-fresh-"));
  const result = ensureHome({ env: { HOME: osHome }, osHome, setEnv: false });
  assert.equal(result.outcome, "none");
  assert.equal(result.home, path.join(osHome, ".kinbot"));
  assert.equal(existsSync(path.join(osHome, ".threebot")), false);
});

test("a data folder somebody chose is used as it is, and the default one isn't touched", () => {
  const l = oldInstall();
  const custom = path.join(l.osHome, "disk", "kb");
  mkdirSync(custom, { recursive: true });
  for (const env of [{ KINBOT_HOME: custom }, { THREEBOT_HOME: custom }]) {
    const result = run(l, env);
    assert.equal(result.outcome, "custom");
    assert.equal(result.home, custom);
  }
  assert.equal(lstatSync(l.legacy).isSymbolicLink(), false, "~/.threebot was not moved");
  // KINBOT_HOME naming ~/.threebot itself is the way to stay there.
  assert.equal(run(l, { KINBOT_HOME: l.legacy }).outcome, "custom");
});

test("what an old service unit says (THREEBOT_HOME=~/.threebot) means the default folder", () => {
  const l = oldInstall();
  const choice = resolveHome({ THREEBOT_HOME: l.legacy }, l.osHome);
  assert.equal(choice.isDefault, true);
  assert.equal(choice.home, l.target);
  assert.equal(choice.fromLegacyEnv, true);
  assert.equal(run(l, { THREEBOT_HOME: l.legacy }).home, l.target);
  assert.equal(
    resolveHome({ KINBOT_HOME: l.target, THREEBOT_HOME: l.legacy }, l.osHome).fromLegacyEnv,
    false,
    "the new name wins",
  );
});

test("a link to another disk that held ~/.threebot goes along: the link itself is renamed", () => {
  const osHome = realpathSync(testDir("kb-disk-"));
  const disk = path.join(osHome, "disk", "threebot");
  mkdirSync(path.join(disk, "bots"), { recursive: true });
  writeFileSync(path.join(disk, ".env"), "PORT=3781\n");
  symlinkSync(disk, path.join(osHome, ".threebot"));
  const result = ensureHome({ env: { HOME: osHome }, osHome, setEnv: false });
  assert.equal(result.outcome, "moved");
  assert.equal(realpathSync(path.join(osHome, ".kinbot")), disk);
  assert.equal(realpathSync(path.join(osHome, ".threebot")), disk);
  assert.equal(readFileSync(path.join(osHome, ".kinbot", ".env"), "utf8"), "PORT=3781\n");
});

test("Claude transcripts whose new name is taken stay where they are", () => {
  const l = oldInstall();
  mkdirSync(path.join(l.claude, "projects", claudeFolderName(path.join(l.target, "bots", "alpha"))), {
    recursive: true,
  });
  const result = run(l);
  assert.match(result.notes.join("\n"), /kept their old name/);
  assert.ok(existsSync(path.join(l.claude, "projects", claudeFolderName(path.join(l.legacy, "bots", "alpha")))));
});

test("only the folder's own transcripts move, not those of a neighbour whose name starts the same way", () => {
  const l = oldInstall();
  const projects = path.join(l.claude, "projects");
  const own = [claudeFolderName(path.join(l.legacy, "bots", "alpha")), claudeFolderName(l.legacy)];
  // `~/.threebot-bak/...` and `~/.threebot.old/...` encode to names that start like `~/.threebot/...`.
  const bak = claudeFolderName(path.join(l.osHome, ".threebot-bak", "bots", "x"));
  const old = claudeFolderName(path.join(l.osHome, ".threebot.old"));
  const dashes = claudeFolderName(`${l.legacy}-old`);
  for (const name of [bak, old, dashes]) mkdirSync(path.join(projects, name), { recursive: true });
  run(l);
  const names = readdirSync(projects);
  for (const name of [bak, old, dashes]) assert.ok(names.includes(name), `${name} was not Kinbot's and stays`);
  for (const name of own) assert.ok(!names.includes(name), `${name} moved`);
  assert.ok(names.includes(claudeFolderName(path.join(l.target, "bots", "alpha"))));
  assert.ok(names.includes(claudeFolderName(l.target)));
});

test("the settings that still carry the Threebot name are read as Kinbot's, and said once", () => {
  const env: NodeJS.ProcessEnv = {
    THREEBOT_SERVICE: "1",
    THREEBOT_RELEASE_BASE_URL: "http://mirror",
    KINBOT_RELEASE_BASE_URL: "http://new",
    THREEBOT_HOME: "/x",
  };
  const used = adoptLegacyEnv(env);
  assert.deepEqual(used, ["THREEBOT_SERVICE"]);
  assert.equal(env.KINBOT_SERVICE, "1");
  assert.equal(env.KINBOT_RELEASE_BASE_URL, "http://new", "the new name wins");
  assert.equal(env.KINBOT_HOME, undefined, "the home folder has a rule of its own");
  const home = testDir("kb-note-");
  const lines: string[] = [];
  assert.equal(noteLegacyEnv(home, used, (line) => lines.push(line)).length, 1);
  assert.equal(noteLegacyEnv(home, used, (line) => lines.push(line)).length, 0);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /THREEBOT_SERVICE .*deprecated.*KINBOT_SERVICE/);
});

test("~/.threebot and ~/.kinbot are the same folder to the code that compares them", () => {
  const l = oldInstall();
  run(l);
  assert.equal(sameFolder(path.join(l.legacy, "bots", "alpha"), path.join(l.target, "bots", "alpha")), true);
  assert.equal(sameFolder(path.join(l.legacy, "bots", "alpha"), path.join(l.target, "bots", "beta")), false);
  assert.equal(sameFolder(undefined, l.target), false);
});

test("a transcript folder two real folders could own is left alone: a child `bak` and a neighbour `~/.threebot-bak`", () => {
  const l = oldInstall();
  const projects = path.join(l.claude, "projects");
  mkdirSync(path.join(l.legacy, "bak"));
  const both = claudeFolderName(path.join(l.legacy, "bak", "x")); // = the flattened name of ~/.threebot-bak/x
  assert.equal(both, claudeFolderName(path.join(l.osHome, ".threebot-bak", "x")));
  mkdirSync(path.join(projects, both), { recursive: true });
  mkdirSync(path.join(l.osHome, ".threebot-bak"));
  const result = run(l);
  assert.ok(readdirSync(projects).includes(both), "the one that is ambiguous is not renamed");
  assert.match(result.notes.join("\n"), /could belong to a folder beside/);
  assert.ok(
    readdirSync(projects).includes(claudeFolderName(path.join(l.target, "bots", "alpha"))),
    "the unambiguous ones are",
  );

  // Without the neighbour the same child's transcripts move.
  const alone = oldInstall();
  mkdirSync(path.join(alone.legacy, "bak"));
  const own = claudeFolderName(path.join(alone.legacy, "bak", "x"));
  mkdirSync(path.join(alone.claude, "projects", own), { recursive: true });
  run(alone);
  assert.ok(
    readdirSync(path.join(alone.claude, "projects")).includes(claudeFolderName(path.join(alone.target, "bak", "x"))),
  );
});
