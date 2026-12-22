// (#120) The copy into a bot and the removal, run inside the bot's own bubblewrap sandbox while bots are isolated
// (round-2 review, H-B). A bot looping `mv -T --exchange .claude .claude.x` (a link to a folder outside the bot) used to win the
// race between the gateway's lstat checks and its writes; inside the sandbox the link reaches nothing writable.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { findBwrap } from "./isolation.mts";
import { createSkillsJobs, type Job } from "./skills-bots.mts";
import { createSkillsPlacer, inProcessPlacer, type SkillsPlacer } from "./skills-placer.mts";
import { createSkillRecords } from "./skills-records.mts";
import { folderHash } from "./skills-tree.mts";
import { later } from "./test-cleanup.mts";

const bwrap = process.platform === "linux" ? findBwrap() : null;
const sandboxWorks =
  bwrap !== null &&
  spawnSync(bwrap, ["--unshare-all", "--ro-bind", "/", "/", "true"], { timeout: 10_000 }).status === 0;
const canExchange = (() => {
  if (process.platform !== "linux") return false;
  const dir = mkdtempSync(path.join(tmpdir(), "skills-xchg-"));
  try {
    mkdirSync(path.join(dir, "a"));
    mkdirSync(path.join(dir, "b"));
    return spawnSync("mv", ["-T", "--exchange", path.join(dir, "a"), path.join(dir, "b")]).status === 0;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
})();

function lab(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "skills-placer-"));
  later(t, () => rmSync(root, { recursive: true, force: true }));
  const dataRoot = path.join(root, "data");
  const source = path.join(dataRoot, "skills-cache", "trees", "a__b", "c".repeat(40), ".agents", "skills", "demo");
  mkdirSync(path.join(source, "sub"), { recursive: true });
  writeFileSync(path.join(source, "SKILL.md"), "---\nname: demo\n---\nNEW\n");
  for (let i = 0; i < 20; i++) writeFileSync(path.join(source, "sub", `f${i}.md`), "x");
  const bot = path.join(root, "bots", "alpha");
  for (const folder of [".claude/skills", ".agents/skills"]) mkdirSync(path.join(bot, folder), { recursive: true });
  // Stands for the owner's `~/.claude`: outside the bot, writable by the user the gateway runs as.
  const victim = path.join(root, "victim");
  mkdirSync(path.join(victim, "skills"), { recursive: true });
  const placer = createSkillsPlacer({ dataRoot, isolated: () => true, bwrap: () => bwrap });
  return { root, dataRoot, source, bot, victim, placer };
}

const ENTRY = { source: "a/b", commit: "c".repeat(40), computedHash: "h" };

test("in the sandbox a skill is copied into both folders with its lock entry, and removed again", async (t) => {
  if (!sandboxWorks) return t.skip("needs a working bubblewrap");
  const l = lab(t);
  const placed = await l.placer.place(l.source, l.bot, "demo", ENTRY);
  assert.deepEqual(placed.folders.toSorted(), [".agents/skills/demo", ".claude/skills/demo"]);
  for (const folder of [".claude/skills/demo", ".agents/skills/demo"]) {
    assert.equal(readFileSync(path.join(l.bot, folder, "SKILL.md"), "utf8"), "---\nname: demo\n---\nNEW\n");
    assert.equal(readdirSync(path.join(l.bot, folder, "sub")).length, 20);
  }
  const lock = JSON.parse(readFileSync(path.join(l.bot, "skills-lock.json"), "utf8"));
  assert.deepEqual(lock.skills.demo, ENTRY);
  assert.equal(await l.placer.remove(l.bot, "demo"), true);
  assert.ok(!existsSync(path.join(l.bot, ".claude", "skills", "demo")));
  assert.ok(!existsSync(path.join(l.bot, ".agents", "skills", "demo")));
  assert.deepEqual(JSON.parse(readFileSync(path.join(l.bot, "skills-lock.json"), "utf8")).skills, {});
});

test("a bot whose own folder is a link gets nothing: the sandbox binds a handle opened without following it", async (t) => {
  if (!sandboxWorks) return t.skip("needs a working bubblewrap");
  const l = lab(t);
  const linked = path.join(l.root, "bots", "beta");
  symlinkSync(l.victim, linked);
  await assert.rejects(l.placer.place(l.source, linked, "demo", ENTRY), /link/);
  await assert.rejects(l.placer.remove(linked, "demo"), /link/);
  assert.deepEqual(readdirSync(l.victim), ["skills"]);
  assert.deepEqual(readdirSync(path.join(l.victim, "skills")), []);
});

test(
  "a bot swapping its .claude for a link while a skill is copied or removed never reaches outside itself (H-B)",
  { timeout: 120_000 },
  async (t) => {
    if (!sandboxWorks) return t.skip("needs a working bubblewrap");
    if (!canExchange) return t.skip("needs mv --exchange (coreutils 9.5+)");
    const l = lab(t);
    // The reviewer's probe (/var/tmp/kinbot-tmp-review120b/race/race.mts): exchange `.claude` with a link to the victim, nonstop.
    symlinkSync(l.victim, path.join(l.bot, ".claude.x"));
    const racer = spawn(
      "sh",
      ["-c", 'cd "$0" && while :; do mv -T --exchange .claude .claude.x 2>/dev/null; done', l.bot],
      // Its own process group, so an `mv` still running goes with the loop.
      { stdio: "ignore", detached: true },
    );
    const exited = new Promise((resolve) => racer.once("exit", resolve));
    // A last swap in the middle of the cleanup sent its `rmdir` through the link, to a folder that wasn't empty.
    later(t, async () => {
      process.kill(-racer.pid!, "SIGKILL");
      await exited;
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    const precious = path.join(l.victim, "skills", "demo", "precious.txt");
    const touched: string[] = [];
    for (let i = 0; i < 200; i++) {
      mkdirSync(path.dirname(precious), { recursive: true });
      writeFileSync(precious, "owner");
      const op = i % 2 ? "remove" : "place";
      await (op === "place" ? l.placer.place(l.source, l.bot, "demo", ENTRY) : l.placer.remove(l.bot, "demo")).catch(
        () => {},
      );
      const left = readdirSync(path.join(l.victim, "skills"));
      if (!existsSync(precious) || existsSync(path.join(l.victim, "skills", "demo", "SKILL.md")) || left.length !== 1)
        touched.push(`${op}#${i}: ${left.join(",")}`);
    }
    assert.deepEqual(touched, [], "the folder outside the bot was never written or removed");
    assert.ok(!existsSync(path.join(l.victim, "skills-lock.json")));
  },
);

test("a bot whose path goes through a link in the owner's home gets the skill in its real folder (round-3 review)", async (t) => {
  if (!sandboxWorks) return t.skip("needs a working bubblewrap");
  const l = lab(t);
  // The reviewer's probe (/var/tmp/kinbot-tmp-review120c/race/link.mts): `~/p` -> `~/Documents/projects`. Inside the sandbox the
  // home is an empty tmpfs, so the link isn't there: the copy went into the tmpfs and vanished while saying it worked.
  const home = path.join(l.root, "home");
  const real = path.join(home, "Documents", "projects", "proj");
  mkdirSync(real, { recursive: true });
  symlinkSync(path.join(home, "Documents", "projects"), path.join(home, "p"));
  const placer = createSkillsPlacer({ dataRoot: l.dataRoot, isolated: () => true, bwrap: () => bwrap, home });
  const placed = await placer.place(l.source, path.join(home, "p", "proj"), "demo", ENTRY);
  assert.deepEqual(placed.folders.toSorted(), [".agents/skills/demo", ".claude/skills/demo"]);
  for (const folder of placed.folders) assert.ok(existsSync(path.join(real, folder, "SKILL.md")), folder);
  assert.equal(await placer.remove(path.join(home, "p", "proj"), "demo"), true);
  assert.ok(!existsSync(path.join(real, ".claude", "skills", "demo")));
});

test("a bot folder that isn't there is refused, in the sandbox and in the gateway, and nothing is made", async (t) => {
  const l = lab(t);
  const gone = path.join(l.root, "bots", "gone");
  await assert.rejects(inProcessPlacer.place(l.source, gone, "demo", ENTRY), /isn't there/);
  assert.ok(!existsSync(gone));
  if (!sandboxWorks) return;
  await assert.rejects(l.placer.place(l.source, gone, "demo", ENTRY), /isn't there/);
  assert.ok(!existsSync(gone));
});

test("the copy takes exactly the files the hash covers: no .git, metadata.json or caches", async (t) => {
  const l = lab(t);
  for (const [file, text] of Object.entries({
    ".git/config": "[core]",
    "metadata.json": "{}",
    "sub/metadata.json": "{}",
    "__pycache__/x.pyc": "x",
    "sub/__pypackages__/y.py": "y",
  })) {
    mkdirSync(path.dirname(path.join(l.source, file)), { recursive: true });
    writeFileSync(path.join(l.source, file), text);
  }
  const placers: [string, SkillsPlacer][] = [["gateway", inProcessPlacer]];
  if (sandboxWorks) placers.push(["sandbox", l.placer]);
  for (const [where, placer] of placers) {
    await placer.place(l.source, l.bot, "demo", ENTRY);
    for (const folder of [".claude/skills/demo", ".agents/skills/demo"]) {
      const dir = path.join(l.bot, folder);
      for (const skipped of [".git", "metadata.json", "sub/metadata.json", "__pycache__", "sub/__pypackages__"])
        assert.ok(!existsSync(path.join(dir, skipped)), `${where}: ${folder}/${skipped}`);
      assert.equal(await folderHash(dir), await folderHash(l.source), `${where}: ${folder}`);
    }
  }
});

test("a copy that says it worked but left nothing is not recorded (round-3 review)", async (t) => {
  const l = lab(t);
  const records = createSkillRecords(path.join(l.root, "records"));
  const computedHash = (await folderHash(l.source))!;
  const liar: SkillsPlacer = {
    place: async () => ({ folders: [".claude/skills/demo", ".agents/skills/demo"] }),
    remove: async () => false,
  };
  const review = async () => ({ dir: l.source, computedHash, entry: ENTRY });
  const run = async (placer: SkillsPlacer) => {
    const jobs = createSkillsJobs({ review, records, placer });
    let job: Job = jobs.start({
      repo: "a/b",
      skill: "demo",
      sha: "c".repeat(40),
      bots: [{ slug: "alpha", cwd: l.bot }],
    });
    for (let i = 0; i < 200 && job.status === "running"; i++) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      job = jobs.get(job.id)!;
    }
    return job;
  };
  const lied = await run(liar);
  assert.equal(lied.status, "failed");
  assert.match(lied.bots[0].message ?? "", /didn't land/);
  assert.deepEqual(await records.get("alpha"), {});
  const honest = await run(inProcessPlacer);
  assert.equal(honest.status, "done");
  assert.equal((await records.get("alpha")).demo?.computedHash, computedHash);
});
