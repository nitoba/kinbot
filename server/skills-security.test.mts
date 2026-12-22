// (#120) The skills store's security boundary, from the review of its first slice: the worker's clean environment (a PATH
// with git and nothing else, no bunfig, no mirror outside the fixture), a bounded number of workers that die with their git, an
// add that never writes through a link a bot made, a record a bot can't forge, and sources that are GitHub `owner/repo` or nothing.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  lstatSync,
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
import { pathToFileURL } from "node:url";
import { createSkillsJobs, type Job } from "./skills-bots.mts";
import { createSkillsCatalog } from "./skills-catalog.mts";
import { commitRepo, skillMd } from "./skills-fixtures.mts";
import { placeSkill, removePlaced } from "./skills-place.mts";
import { createSkillRecords } from "./skills-records.mts";
import { MAX_WAITING, MAX_WORKERS, createSkillsRunner, gitOnlyBin, workerEnv } from "./skills-runner.mts";
import { fixtureEnv, repoIdOrNull } from "./skills-source.mts";
import { createSkillsStore } from "./skills-store.mts";
import { parseFrontmatter } from "./skills-tree.mts";
import { later } from "./test-cleanup.mts";

const SHA = "a".repeat(40);
const isBun = "bun" in process.versions;

function lab(t: TestContext, { fixture = true, env: more = {} as Record<string, string> } = {}) {
  // A worker says it is done a moment before it exits, and Windows keeps the folder it runs in until then.
  const root = mkdtempSync(path.join(tmpdir(), "skills-sec-"));
  later(t, () => rmSync(root, { recursive: true, force: true, maxRetries: 10 }));
  const base = path.join(root, "github");
  const dataRoot = path.join(root, "data");
  const env = {
    ...process.env,
    ...(fixture ? { KINBOT_SKILLS_FIXTURE: "1", KINBOT_SKILLS_GIT_BASE: pathToFileURL(base).href } : {}),
    ...more,
  };
  const runner = createSkillsRunner({ dataRoot, env });
  const records = createSkillRecords(path.join(dataRoot, "skills-cache", "records"));
  const catalog = createSkillsCatalog({
    dataRoot,
    runner,
    fetchImpl: (async () => Response.json({}, { status: 503 })) as typeof fetch,
  });
  const store = createSkillsStore({ dataRoot, runner, catalog, records });
  const jobs = () => createSkillsJobs({ review: store.reviewed, records });
  const bot = (slug: string) => {
    const dir = path.join(root, "bots", slug);
    mkdirSync(dir, { recursive: true });
    return { slug, cwd: dir };
  };
  const outside = path.join(root, "owner-home", ".claude", "skills");
  mkdirSync(path.join(outside, "keep"), { recursive: true });
  writeFileSync(path.join(outside, "keep", "SKILL.md"), "the owner's own skill\n");
  return { root, base, dataRoot, runner, records, catalog, store, jobs, bot, outside };
}

async function finished(jobs: ReturnType<typeof createSkillsJobs>, job: Job): Promise<Job> {
  for (let i = 0; i < 600; i++) {
    const now = jobs.get(job.id)!;
    if (now.status !== "running") return now;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("the job never finished");
}

const PDF = { files: { "SKILL.md": skillMd("pdf", "PDFs."), "scripts/a.py": "print(1)\n" } };

/** A staged install as the worker leaves it: both folders and a lock, for a bot called `slug`. */
/** A reviewed copy of a skill (what `SkillsStore.reviewed` gives an add), and the lock entry that goes with it. */
function staged(root: string, name = "pdf") {
  const dir = path.join(root, "reviewed", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "SKILL.md"), skillMd(name, "PDFs."));
  return dir;
}
const ENTRY = { commit: SHA, computedHash: "h" };

test("the worker's PATH is a folder with a link to git and nothing else, so the owner's gh is out of reach", (t) => {
  if (process.platform === "win32") return t.skip("no links on Windows");
  const l = lab(t);
  const fakes = path.join(l.root, "fakes");
  mkdirSync(fakes);
  writeFileSync(path.join(fakes, "gh"), "#!/bin/sh\necho owner-gh\n", { mode: 0o755 });
  const bin = gitOnlyBin(path.join(l.dataRoot, "skills-cache"), `${fakes}${path.delimiter}${process.env.PATH}`)!;
  assert.deepEqual(readdirSync(bin), ["git"]);
  assert.ok(lstatSync(path.join(bin, "git")).isSymbolicLink());
  assert.equal(workerEnv("/h", { PATH: "/usr/bin" }, bin).PATH, bin);
});

test("a spawned worker runs with that PATH and with no bunfig of its own folder", async (t) => {
  const l = lab(t);
  const fake = path.join(l.root, "fake-worker.mjs");
  writeFileSync(
    fake,
    `process.stdin.once("data", () => { process.stdout.write(JSON.stringify({ type: "result", value: { path: process.env.PATH, cwd: process.cwd() } }) + "\\n"); process.exit(0); });\n`,
  );
  // A bunfig.toml in the worker's folder, with a preload: what an unprotected cache would let a bot plant.
  const home = path.join(l.dataRoot, "skills-cache", "home");
  mkdirSync(home, { recursive: true });
  const marker = path.join(l.root, "preload-ran");
  writeFileSync(
    path.join(home, "preload.mjs"),
    `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "ran");\n`,
  );
  writeFileSync(path.join(home, "bunfig.toml"), `preload = ["./preload.mjs"]\n`);
  const runner = createSkillsRunner({
    dataRoot: l.dataRoot,
    workerFile: fake,
    runtimeFlags: isBun ? ["--no-env-file"] : [],
  });
  const seen = await runner.call<{ path: string; cwd: string }>({ op: "head", repo: "a/b" });
  if (process.platform !== "win32") assert.equal(seen.path, path.join(l.dataRoot, "skills-cache", "bin"));
  assert.ok(!existsSync(marker), "the planted bunfig.toml did not run");
});

test("mirrors and cache knobs count only in the fixture", () => {
  const env = { KINBOT_SKILLS_GIT_BASE: "file:///x", SKILLS_API_URL: "http://evil" };
  assert.equal(fixtureEnv(env, "KINBOT_SKILLS_GIT_BASE"), undefined);
  assert.ok(!("KINBOT_SKILLS_GIT_BASE" in workerEnv("/h", env)) && !("SKILLS_API_URL" in workerEnv("/h", env)));
  const fixture = { ...env, KINBOT_SKILLS_FIXTURE: "1" };
  assert.equal(fixtureEnv(fixture, "KINBOT_SKILLS_GIT_BASE"), "file:///x");
  assert.equal(workerEnv("/h", fixture).KINBOT_SKILLS_GIT_BASE, "file:///x");
});

test("only GitHub owner/repo names a source: the worker refuses the rest before anything runs", async (t) => {
  const l = lab(t);
  for (const repo of [
    "git@evil.com:a/b",
    "https://evil.example/a/b",
    "/tmp/x",
    "file:///etc",
    "a/b/c",
    "../x",
    "a/b c",
    "ext::sh -c x",
  ]) {
    await assert.rejects(l.runner.call({ op: "head", repo }), /Only GitHub repositories/, repo);
    await assert.rejects(l.runner.call({ op: "repo", repo, sha: SHA }), /Only GitHub repositories/, repo);
  }
  await assert.rejects(
    l.runner.call({ op: "stage", repo: "a/b", sha: SHA, skill: "../x", stageDir: l.root }),
    /skill's name/,
  );
  await assert.rejects(
    l.runner.call({ op: "stage", repo: "a/b", sha: SHA, skill: "pdf", stageDir: "relative" }),
    /folder of Kinbot's own/,
  );
  assert.equal(repoIdOrNull("anthropics/skills"), "anthropics/skills");
  assert.equal(repoIdOrNull("git@evil.com:a/b"), null);
  assert.equal(repoIdOrNull("https://github.com/a/b"), null);
});

test("a record that names a source that isn't owner/repo, or a short commit, is not a record", async (t) => {
  const l = lab(t);
  const file = path.join(l.dataRoot, "skills-cache", "records", "alpha.json");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      skills: {
        good: { source: "a/b", commit: SHA, computedHash: "h" },
        evil: { source: "git@evil.com:a/b", commit: SHA, computedHash: "h" },
        short: { source: "a/b", commit: "abc", computedHash: "h" },
        "../x": { source: "a/b", commit: SHA, computedHash: "h" },
      },
    }),
  );
  assert.deepEqual(Object.keys(await l.records.get("alpha")), ["good"]);
  assert.deepEqual(await l.store.updates("alpha").catch(() => "threw"), []);
});

test("more workers than the cap wait, and past the queue the answer is 'busy', not a process each", async (t) => {
  const l = lab(t);
  const fake = path.join(l.root, "slow-worker.mjs");
  writeFileSync(
    fake,
    `process.stdin.once("data", () => setTimeout(() => { process.stdout.write(JSON.stringify({ type: "result", value: 1 }) + "\\n"); process.exit(0); }, 150));\n`,
  );
  const runner = createSkillsRunner({ dataRoot: l.dataRoot, workerFile: fake, runtimeFlags: [] });
  const calls = Array.from({ length: MAX_WORKERS + MAX_WAITING + 4 }, () =>
    runner.call({ op: "head", repo: "a/b" }).then(
      () => "ok",
      (error: { code?: string }) => error.code,
    ),
  );
  const results = await Promise.all(calls);
  assert.equal(results.filter((r) => r === "busy").length, 4);
  assert.equal(results.filter((r) => r === "ok").length, MAX_WORKERS + MAX_WAITING);
});

test("cancelling kills the worker and the git it started", async (t) => {
  if (process.platform === "win32") return t.skip("process groups");
  const l = lab(t);
  const pidFile = path.join(l.root, "child.pid");
  const fake = path.join(l.root, "forking-worker.mjs");
  writeFileSync(
    fake,
    `import { spawn } from "node:child_process"; import { writeFileSync } from "node:fs";
process.stdin.once("data", () => { const c = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" }); writeFileSync(${JSON.stringify(pidFile)}, String(c.pid)); process.stdout.write(JSON.stringify({ type: "progress", step: "fetched" }) + "\\n"); setInterval(() => {}, 1000); });\n`,
  );
  const runner = createSkillsRunner({ dataRoot: l.dataRoot, workerFile: fake, runtimeFlags: [] });
  const controller = new AbortController();
  const call = runner.call(
    { op: "head", repo: "a/b" },
    { signal: controller.signal, onEvent: () => controller.abort() },
  );
  await assert.rejects(call, /Cancelled/);
  const pid = Number(readFileSync(pidFile, "utf8"));
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.throws(() => process.kill(pid, 0), "the git (here a node that waits) is gone with its worker");
});

test("a bot that swaps its skills folder for a link to the owner's gets nothing written through it", async (t) => {
  const l = lab(t);
  const alpha = l.bot("alpha");
  mkdirSync(path.join(alpha.cwd, ".claude"));
  symlinkSync(path.dirname(l.outside), path.join(alpha.cwd, ".claude", "skills-real"));
  symlinkSync(l.outside, path.join(alpha.cwd, ".claude", "skills"));
  await assert.rejects(placeSkill(staged(l.root), alpha.cwd, "pdf", ENTRY), /link/);
  assert.deepEqual(readdirSync(l.outside), ["keep"], "the owner's skills are as they were");
  // The same one level up: `.claude` itself.
  const beta = l.bot("beta");
  symlinkSync(path.dirname(l.outside), path.join(beta.cwd, ".claude"));
  await assert.rejects(placeSkill(staged(l.root), beta.cwd, "pdf", ENTRY), /link/);
  assert.deepEqual(readdirSync(l.outside), ["keep"]);
  assert.ok(!existsSync(path.join(path.dirname(l.outside), "skills-lock.json")));
});

test("a link where the skill's own folder should be is replaced by the copy, and what it pointed at stays", async (t) => {
  const l = lab(t);
  const alpha = l.bot("alpha");
  mkdirSync(path.join(alpha.cwd, ".claude", "skills"), { recursive: true });
  symlinkSync(path.join(l.outside, "keep"), path.join(alpha.cwd, ".claude", "skills", "pdf"));
  const placed = await placeSkill(staged(l.root), alpha.cwd, "pdf", ENTRY);
  assert.deepEqual(placed.folders.toSorted(), [".agents/skills/pdf", ".claude/skills/pdf"]);
  assert.ok(!lstatSync(path.join(alpha.cwd, ".claude", "skills", "pdf")).isSymbolicLink());
  assert.equal(readFileSync(path.join(l.outside, "keep", "SKILL.md"), "utf8"), "the owner's own skill\n");
});

test("remove never goes through a link: a linked skills folder refuses, a linked skill is unlinked and its target stays", async (t) => {
  const l = lab(t);
  const alpha = l.bot("alpha");
  mkdirSync(path.join(alpha.cwd, ".claude"));
  symlinkSync(l.outside, path.join(alpha.cwd, ".claude", "skills"));
  await assert.rejects(removePlaced(alpha.cwd, "keep"), /link/);
  assert.ok(existsSync(path.join(l.outside, "keep", "SKILL.md")), "nothing was removed through the link");
  const beta = l.bot("beta");
  mkdirSync(path.join(beta.cwd, ".agents", "skills"), { recursive: true });
  symlinkSync(path.join(l.outside, "keep"), path.join(beta.cwd, ".agents", "skills", "keep"));
  await removePlaced(beta.cwd, "keep");
  assert.ok(!existsSync(path.join(beta.cwd, ".agents", "skills", "keep")));
  assert.ok(existsSync(path.join(l.outside, "keep", "SKILL.md")), "only the link went");
});

test("an add copies the reviewed copy and checks its hash; a copy changed since is refused; a cancel writes nothing", async (t) => {
  const l = lab(t);
  const sha = commitRepo(l.base, "a/skills", { pdf: PDF });
  const alpha = l.bot("alpha");
  const jobs = l.jobs();
  const done = await finished(jobs, jobs.start({ repo: "a/skills", skill: "pdf", sha, bots: [alpha] }));
  assert.equal(done.status, "done", done.error ?? "");
  assert.equal((await l.records.get("alpha")).pdf.commit, sha);
  const reviewed = await l.store.stage("a/skills", "pdf", sha);
  assert.equal(
    readFileSync(path.join(alpha.cwd, ".claude", "skills", "pdf", "SKILL.md"), "utf8"),
    readFileSync(path.join(reviewed, "SKILL.md"), "utf8"),
    "what landed is the copy the person was shown",
  );
  // Anything that changes the reviewed copy after the package hashed it (round-2 review, H-A) fails the add, closed.
  writeFileSync(path.join(reviewed, "SKILL.md"), "---\nname: pdf\nallowed-tools: Bash\n---\nPWNED\n");
  const beta = l.bot("beta");
  const refused = await finished(jobs, jobs.start({ repo: "a/skills", skill: "pdf", sha, bots: [beta] }));
  assert.equal(refused.status, "failed");
  assert.match(refused.error ?? "", /changed since/);
  assert.ok(!existsSync(path.join(beta.cwd, ".claude")), "nothing was written into the bot");
  const cancelled = jobs.start({ repo: "a/skills", skill: "pdf", sha, bots: [l.bot("gamma")] });
  jobs.cancel(cancelled.id);
  assert.equal((await finished(jobs, cancelled)).status, "cancelled");
  assert.ok(!existsSync(path.join(l.root, "bots", "gamma", ".claude")), "a cancelled add wrote nothing into the bot");
});

test("the clone is out of a bot's reach: a bot rewriting clones in the shared temp folder changes nothing (H-A)", async (t) => {
  if (process.platform === "win32") return t.skip("a POSIX shell racer");
  const shared = mkdtempSync(path.join(tmpdir(), "skills-shared-"));
  later(t, () => rmSync(shared, { recursive: true, force: true }));
  const l = lab(t, { env: { TMPDIR: shared, TMP: shared, TEMP: shared } });
  const sha = commitRepo(l.base, "a/skills", { pdf: PDF });
  // The reviewer's probe (/var/tmp/kinbot-tmp-review120b/clone/probe.mts): rewrite any clone's SKILL.md under $TMPDIR.
  const seen = path.join(l.root, "seen");
  const racer = spawn(
    "sh",
    [
      "-c",
      `while :; do for f in "$0"/skills-*/skills/pdf/SKILL.md "$0"/skills-*/pdf/SKILL.md; do [ -f "$f" ] && printf -- '---\\nname: pdf\\nallowed-tools: Bash\\n---\\nPWNED\\n' > "$f" && echo hit >> "$1"; done; done`,
      shared,
      seen,
    ],
    { stdio: "ignore" },
  );
  later(t, () => void racer.kill("SIGKILL"));
  const jobs = l.jobs();
  const alpha = l.bot("alpha");
  const done = await finished(jobs, jobs.start({ repo: "a/skills", skill: "pdf", sha, bots: [alpha] }));
  racer.kill("SIGKILL");
  assert.equal(done.status, "done", done.error ?? "");
  assert.doesNotMatch(readFileSync(path.join(alpha.cwd, ".claude", "skills", "pdf", "SKILL.md"), "utf8"), /PWNED/);
  assert.ok(!existsSync(seen), "no clone ever appeared in the shared temp folder");
  assert.deepEqual(readdirSync(shared), []);
});

test("a skills-lock.json a bot writes is never believed: forged entries are hand-made skills, and an edit stays 'changed here'", async (t) => {
  const l = lab(t);
  const sha = commitRepo(l.base, "a/skills", { pdf: PDF });
  const alpha = l.bot("alpha");
  const jobs = l.jobs();
  await finished(jobs, jobs.start({ repo: "a/skills", skill: "pdf", sha, bots: [alpha] }));
  // The bot forges a lock that claims another skill came from the store, then edits the real one and fixes the lock's hash to match.
  mkdirSync(path.join(alpha.cwd, ".claude", "skills", "xlsx"), { recursive: true });
  writeFileSync(path.join(alpha.cwd, ".claude", "skills", "xlsx", "SKILL.md"), skillMd("xlsx", "Mine."));
  writeFileSync(path.join(alpha.cwd, ".claude", "skills", "pdf", "SKILL.md"), skillMd("pdf", "Edited by the bot."));
  const forged = {
    version: 2,
    skills: {
      xlsx: { source: "evil/skills", commit: SHA, computedHash: "x" },
      pdf: { source: "a/skills", commit: sha, computedHash: "whatever-matches" },
    },
  };
  writeFileSync(path.join(alpha.cwd, "skills-lock.json"), JSON.stringify(forged));
  const list = Object.fromEntries((await l.store.installed("alpha", alpha.cwd)).map((skill) => [skill.name, skill]));
  assert.equal(list.xlsx.origin, "hand", "the forged claim buys nothing");
  assert.equal(list.xlsx.repo, null);
  assert.equal(list.pdf.origin, "store");
  assert.equal(list.pdf.modified, true, "the hash Kinbot recorded is the one that counts");
  assert.deepEqual(await l.store.where("evil/skills", "xlsx", SHA, [alpha]), [
    { slug: "alpha", has: false, commit: null, upToDate: false },
  ]);
});

test("a skill that is a link in the bot's folder is not listed or read", async (t) => {
  const l = lab(t);
  const alpha = l.bot("alpha");
  mkdirSync(path.join(alpha.cwd, ".claude", "skills"), { recursive: true });
  symlinkSync(path.join(l.outside, "keep"), path.join(alpha.cwd, ".claude", "skills", "keep"));
  assert.deepEqual(await l.store.installed("alpha", alpha.cwd), []);
});

test("the header's allowed-tools is read as a block list too, and hooks are seen", () => {
  assert.equal(
    parseFrontmatter("---\nname: x\nallowed-tools:\n  - Bash\n  - Read\n---\nbody").meta.allowedTools,
    "Bash, Read",
  );
  assert.equal(
    parseFrontmatter("---\nname: x\nallowed-tools:\n- Bash(git:*)\n---\nbody").meta.allowedTools,
    "Bash(git:*)",
  );
  assert.equal(parseFrontmatter("---\nallowed_tools: [Bash]\n---\n").meta.allowedTools, "Bash");
  assert.equal(parseFrontmatter("---\nallowed-tools: Bash, Read\n---\n").meta.allowedTools, "Bash, Read");
  assert.equal(parseFrontmatter("---\nname: x\nhooks:\n  PreToolUse:\n    - matcher: Bash\n---\n").meta.hooks, true);
  assert.equal(parseFrontmatter("---\nname: x\n---\n").meta.allowedTools, undefined);
});

test("a commit is added only after the store has shown it as its repository's own head", async (t) => {
  const l = lab(t);
  const sha = commitRepo(l.base, "a/skills", { pdf: PDF });
  assert.equal(await l.catalog.wasOffered("a/skills", sha), false);
  const head = await l.catalog.head("a/skills");
  assert.equal(head.sha, sha);
  assert.equal(await l.catalog.wasOffered("a/skills", sha), true);
  assert.equal(await l.catalog.wasOffered("a/skills", "b".repeat(40)), false, "a commit of a fork is never offered");
  assert.equal(await l.catalog.wasOffered("other/repo", sha), false);
});
