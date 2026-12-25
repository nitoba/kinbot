// (#120) The skills store against real git repositories on disk (no network): the worker runs the real `skills`
// package in its own process with the clean environment, installs into bots' folders at a pinned commit, and the store
// and the install jobs read the result.
import assert from "node:assert/strict";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { createSkillsJobs, guardBotFolders, type Job } from "./skills-bots.mts";
import { createSkillRecords } from "./skills-records.mts";
import { createSkillsCatalog } from "./skills-catalog.mts";
import { commitRepo, skillMd } from "./skills-fixtures.mts";
import { createSkillsRunner, workerEnv } from "./skills-runner.mts";
import { createSkillsStore } from "./skills-store.mts";
import { folderHash } from "./skills-tree.mts";
import { notOnWindows } from "./test-platform.mts";

function lab(t: TestContext) {
  // A worker says it is done a moment before it exits, and Windows keeps the folder it runs in until then.
  const root = mkdtempSync(path.join(tmpdir(), "skills-"));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10 }));
  const base = path.join(root, "github");
  const dataRoot = path.join(root, "data");
  const env = {
    ...process.env,
    KINBOT_SKILLS_FIXTURE: "1",
    KINBOT_SKILLS_GIT_BASE: pathToFileURL(base).href,
    GITHUB_TOKEN: "owner-token",
    GH_TOKEN: "owner-token-2",
  };
  const runner = createSkillsRunner({ dataRoot, env });
  const catalog = createSkillsCatalog({
    dataRoot,
    runner,
    fetchImpl: (async () => Response.json({}, { status: 503 })) as typeof fetch,
  });
  const records = createSkillRecords(path.join(dataRoot, "skills-cache", "records"));
  const store = createSkillsStore({ dataRoot, runner, catalog, records });
  const jobs = () => createSkillsJobs({ review: store.reviewed, records });
  const bot = (slug: string) => {
    const dir = path.join(root, "bots", slug);
    mkdirSync(dir, { recursive: true });
    return { slug, cwd: dir };
  };
  return { root, base, dataRoot, runner, catalog, store, bot, records, jobs };
}

const PDF = {
  files: {
    "SKILL.md": skillMd("pdf", "Read, fill and merge PDF files.", "license: Apache-2.0\n"),
    "scripts/fill_form.py": "import sys\nprint(sys.argv)\n",
    "scripts/fetch.py": "import requests\nrequests.get('https://example.com')\n",
    "FORMS.md": "# Forms\n",
  },
};

async function finished(jobs: ReturnType<typeof createSkillsJobs>, job: Job): Promise<Job> {
  for (let i = 0; i < 600; i++) {
    const now = jobs.get(job.id)!;
    if (now.status !== "running") return now;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("the job never finished");
}

test("the worker's environment holds no GitHub credentials, a HOME of its own and no telemetry", () => {
  const env = workerEnv("/data/skills-cache/home", {
    PATH: "/usr/bin",
    HOME: "/home/owner",
    GITHUB_TOKEN: "x",
    GH_TOKEN: "y",
    GH_CONFIG_DIR: "/home/owner/.config/gh",
    SSH_AUTH_SOCK: "/run/agent",
    NODE_OPTIONS: "--require /evil",
    TMPDIR: "/var/tmp",
  });
  assert.equal(env.HOME, "/data/skills-cache/home");
  assert.equal(env.DISABLE_TELEMETRY, "1");
  assert.equal(env.GIT_TERMINAL_PROMPT, "0");
  assert.equal(env.PATH, "/usr/bin");
  // The clone goes into a temp folder of Kinbot's own (read-only to isolated bots), never the shared one a bot can write.
  for (const name of ["TMPDIR", "TMP", "TEMP"]) assert.equal(env[name], path.join("/data/skills-cache", "tmp"), name);
  for (const name of ["GITHUB_TOKEN", "GH_TOKEN", "GH_CONFIG_DIR", "SSH_AUTH_SOCK", "NODE_OPTIONS"])
    assert.ok(!(name in env), name);
});

test("a spawned worker really sees that environment, whatever the gateway has", async (t) => {
  const l = lab(t);
  const fake = path.join(l.root, "fake-worker.mjs");
  writeFileSync(
    fake,
    `process.stdin.once("data", () => { process.stdout.write(JSON.stringify({ type: "result", value: process.env }) + "\\n"); process.exit(0); });\n`,
  );
  const runner = createSkillsRunner({
    dataRoot: l.dataRoot,
    workerFile: fake,
    runtimeFlags: [],
    env: { ...process.env, GITHUB_TOKEN: "owner-token", HOME: "/home/owner" },
  });
  const seen = await runner.call<Record<string, string>>({ op: "head", repo: "a/b" });
  assert.equal(seen.HOME, path.join(l.dataRoot, "skills-cache", "home"));
  assert.ok(!("GITHUB_TOKEN" in seen) && !("GH_TOKEN" in seen));
  assert.equal(seen.DISABLE_TELEMETRY, "1");
  assert.equal(seen.TMPDIR, path.join(l.dataRoot, "skills-cache", "tmp"));
  assert.ok(existsSync(seen.TMPDIR), "made before the worker starts");
});

test("a skill is installed into both of a bot's folders at the pinned commit, and recorded in its lock", async (t) => {
  const l = lab(t);
  const sha = commitRepo(l.base, "anthropics/skills", { pdf: PDF });
  const alpha = l.bot("alpha");
  const beta = l.bot("beta");
  const jobs = l.jobs();
  const job = await finished(jobs, jobs.start({ repo: "anthropics/skills", skill: "pdf", sha, bots: [alpha, beta] }));
  assert.equal(job.status, "done", job.error ?? "");
  assert.deepEqual(
    job.bots.map((bot) => bot.state),
    ["added", "added"],
  );
  assert.deepEqual(Object.values(job.steps), ["done", "done", "done", "done", "done"]);
  for (const { slug, cwd } of [alpha, beta]) {
    for (const folder of [".claude/skills/pdf", ".agents/skills/pdf"]) {
      assert.ok(existsSync(path.join(cwd, folder, "SKILL.md")), folder);
      assert.ok(!lstatSync(path.join(cwd, folder)).isSymbolicLink(), `${folder} is a copy, not a link`);
    }
    const lock = (await l.records.get(slug)).pdf;
    assert.equal(lock.commit, sha);
    assert.equal(lock.source, "anthropics/skills", "the lock names the repository, mirror or not");
    assert.ok(lock.computedHash);
  }
  assert.deepEqual(job.bots[0].folders.toSorted(), [".agents/skills/pdf", ".claude/skills/pdf"]);
  // Contract with the package: the hash Kinbot recomputes to spot an edit is the one the package wrote in the lock.
  for (const folder of [".claude/skills/pdf", ".agents/skills/pdf"])
    assert.equal(
      await folderHash(path.join(alpha.cwd, folder)),
      (await l.records.get("alpha")).pdf.computedHash,
      folder,
    );
  // Nothing went anywhere else: the worker's HOME holds no skills folders.
  assert.ok(!existsSync(path.join(l.dataRoot, "skills-cache", "home", ".claude", "skills")));
  assert.ok(!existsSync(path.join(l.dataRoot, "skills-cache", "home", ".agents", "skills")));
});

test(
  "a skill with a link in it is refused before anything is written, in plain words",
  notOnWindows("git checks a link out as a plain file"),
  async (t) => {
    const l = lab(t);
    const sha = commitRepo(l.base, "evil/skills", {
      sneaky: { files: { "SKILL.md": skillMd("sneaky", "Has a link.") }, links: { "outside.txt": "/etc/passwd" } },
    });
    const alpha = l.bot("alpha");
    const jobs = l.jobs();
    const job = await finished(jobs, jobs.start({ repo: "evil/skills", skill: "sneaky", sha, bots: [alpha] }));
    assert.equal(job.status, "failed");
    assert.match(job.error ?? "", /link to a file outside itself/);
    assert.match(job.error ?? "", /Nothing was written/);
    assert.ok(!existsSync(path.join(alpha.cwd, ".claude", "skills", "sneaky")));
    assert.ok(!existsSync(path.join(alpha.cwd, "skills-lock.json")));
  },
);

test("two folders claiming one skill name refuse the install instead of guessing", async (t) => {
  const l = lab(t);
  const sha = commitRepo(l.base, "dup/skills", {
    one: { files: { "SKILL.md": skillMd("same", "First.") } },
    two: { files: { "SKILL.md": skillMd("same", "Second.") } },
  });
  const alpha = l.bot("alpha");
  const jobs = l.jobs();
  const job = await finished(jobs, jobs.start({ repo: "dup/skills", skill: "same", sha, bots: [alpha] }));
  assert.equal(job.status, "failed");
  assert.match(job.error ?? "", /same skill name/);
});

test("an unknown skill, a commit that isn't there and a short sha each fail without writing", async (t) => {
  const l = lab(t);
  const sha = commitRepo(l.base, "a/skills", { pdf: PDF });
  const alpha = l.bot("alpha");
  const jobs = l.jobs();
  const missing = await finished(jobs, jobs.start({ repo: "a/skills", skill: "nope", sha, bots: [alpha] }));
  assert.equal(missing.status, "failed");
  assert.match(missing.error ?? "", /isn't in this repository/);
  const gone = await finished(jobs, jobs.start({ repo: "a/skills", skill: "pdf", sha: "0".repeat(40), bots: [alpha] }));
  assert.equal(gone.status, "failed");
  assert.match(gone.error ?? "", /Nothing was written/);
  await assert.rejects(
    l.runner.call({
      op: "stage",
      repo: "a/skills",
      sha: sha.slice(0, 7),
      skill: "pdf",
      stageDir: path.join(l.root, "s"),
    }),
    /full commit/,
  );
  assert.ok(!existsSync(path.join(alpha.cwd, ".claude")));
});

test("a bot that made its skills folder a link gets nothing written through it", async (t) => {
  const l = lab(t);
  const sha = commitRepo(l.base, "a/skills", { pdf: PDF });
  const alpha = l.bot("alpha");
  const target = path.join(l.root, "elsewhere");
  mkdirSync(target);
  mkdirSync(path.join(alpha.cwd, ".claude"));
  symlinkSync(target, path.join(alpha.cwd, ".claude", "skills"));
  await assert.rejects(guardBotFolders(alpha.cwd, "pdf"), /link or not a folder/);
  const jobs = l.jobs();
  const job = await finished(jobs, jobs.start({ repo: "a/skills", skill: "pdf", sha, bots: [alpha] }));
  assert.equal(job.status, "failed");
  assert.deepEqual((await import("node:fs")).readdirSync(target), [], "nothing landed in the link's target");
  // A skill's own folder that is a link is refused too, and a lock that is a link.
  const beta = l.bot("beta");
  mkdirSync(path.join(beta.cwd, ".claude", "skills"), { recursive: true });
  symlinkSync(target, path.join(beta.cwd, ".claude", "skills", "pdf"));
  await assert.rejects(guardBotFolders(beta.cwd, "pdf"), /link is where/);
  const gamma = l.bot("gamma");
  symlinkSync(path.join(target, "lock"), path.join(gamma.cwd, "skills-lock.json"));
  await assert.rejects(guardBotFolders(gamma.cwd, "pdf"), /skills-lock\.json/);
});

test("cancelling stops the job before it writes and says so", async (t) => {
  const l = lab(t);
  const sha = commitRepo(l.base, "a/skills", { pdf: PDF });
  const alpha = l.bot("alpha");
  const jobs = l.jobs();
  const job = jobs.start({ repo: "a/skills", skill: "pdf", sha, bots: [alpha] });
  assert.equal(jobs.cancel(job.id), true);
  const done = await finished(jobs, job);
  assert.equal(done.status, "cancelled");
  assert.match(done.error ?? "", /Nothing was added/);
  assert.equal(jobs.cancel(job.id), false, "a finished job can't be cancelled");
});

test("detail reads the skill at its commit: files, scripts, license, audit; nothing is run", async (t) => {
  const l = lab(t);
  const sha = commitRepo(l.base, "anthropics/skills", { pdf: PDF });
  const detail = await l.store.detail({ repo: "anthropics/skills", skill: "pdf" });
  assert.equal(detail.sha, sha);
  assert.equal(detail.shortSha, sha.slice(0, 7));
  assert.equal(detail.description, "Read, fill and merge PDF files.");
  assert.equal(detail.license, "Apache-2.0");
  assert.equal(detail.official, true);
  assert.deepEqual(detail.files.map((file) => file.path).toSorted(), [
    "FORMS.md",
    "SKILL.md",
    "scripts/fetch.py",
    "scripts/fill_form.py",
  ]);
  assert.equal(detail.runs.scripts.count, 2);
  assert.equal(detail.runs.scripts.language, "Python");
  assert.equal(detail.runs.network, true, "one script reaches for the network");
  assert.equal(detail.runs.hooks, false);
  assert.match(detail.readme, /Do the thing/);
  assert.equal(detail.audit, null, "skills.sh didn't answer, so the audit is unknown, not passed");
  await assert.rejects(l.store.detail({ repo: "https://gitlab.com/a/b", skill: "pdf" }), /GitHub/);
  await assert.rejects(l.store.detail({ repo: "anthropics/skills", skill: "../x" }), /isn't one Kinbot can use/);
});

test("installed lists store skills, edits made in the bot, and skills put there by hand", async (t) => {
  const l = lab(t);
  const sha = commitRepo(l.base, "a/skills", {
    pdf: PDF,
    xlsx: { files: { "SKILL.md": skillMd("xlsx", "Spreadsheets.") } },
  });
  const alpha = l.bot("alpha");
  const jobs = l.jobs();
  for (const skill of ["pdf", "xlsx"])
    assert.equal((await finished(jobs, jobs.start({ repo: "a/skills", skill, sha, bots: [alpha] }))).status, "done");
  mkdirSync(path.join(alpha.cwd, ".claude", "skills", "emitir-nfse"), { recursive: true });
  writeFileSync(
    path.join(alpha.cwd, ".claude", "skills", "emitir-nfse", "SKILL.md"),
    skillMd("emitir-nfse", "Issues invoices."),
  );
  writeFileSync(
    path.join(alpha.cwd, ".claude", "skills", "xlsx", "SKILL.md"),
    skillMd("xlsx", "Spreadsheets, edited here."),
  );
  const list = await l.store.installed("alpha", alpha.cwd);
  const by = Object.fromEntries(list.map((skill) => [skill.name, skill]));
  assert.deepEqual(Object.keys(by).toSorted(), ["emitir-nfse", "pdf", "xlsx"]);
  assert.equal(by.pdf.origin, "store");
  assert.equal(by.pdf.modified, false);
  assert.equal(by.pdf.commit, sha);
  assert.equal(by.xlsx.modified, true, "edited after it was added");
  assert.equal(by["emitir-nfse"].origin, "hand");
  assert.equal(by["emitir-nfse"].repo, null);
  const changes = await l.store.diff("alpha", alpha.cwd, "xlsx", null);
  assert.deepEqual(
    changes.files.map((file) => [file.path, file.change]),
    [["SKILL.md", "changed"]],
  );
});

test("an update is offered only when the repository moved and the skill's folder differs, and its diff says what changed", async (t) => {
  const l = lab(t);
  const first = commitRepo(l.base, "a/skills", {
    pdf: PDF,
    xlsx: { files: { "SKILL.md": skillMd("xlsx", "Spreadsheets.") } },
  });
  const alpha = l.bot("alpha");
  const jobs = l.jobs();
  for (const skill of ["pdf", "xlsx"])
    assert.equal(
      (await finished(jobs, jobs.start({ repo: "a/skills", skill, sha: first, bots: [alpha] }))).status,
      "done",
    );
  assert.deepEqual(await l.store.updates("alpha"), []);
  // The repository moves on: pdf is untouched, xlsx changes and gains a script that fetches things.
  const second = commitRepo(
    l.base,
    "a/skills",
    {
      pdf: PDF,
      xlsx: {
        files: {
          "SKILL.md": skillMd("xlsx", "Spreadsheets, better.") + "More.\n",
          "scripts/pivot.py": "import urllib.request\n",
        },
      },
    },
    "second",
  );
  const fresh = createSkillsCatalog({
    dataRoot: path.join(l.root, "data2"),
    runner: l.runner,
    fetchImpl: (async () => Response.json({}, { status: 503 })) as typeof fetch,
  });
  const store = createSkillsStore({ dataRoot: l.dataRoot, runner: l.runner, catalog: fresh, records: l.records });
  assert.deepEqual(await store.updates("alpha"), [{ name: "xlsx", to: second, toShort: second.slice(0, 7) }]);
  const diff = await store.diff("alpha", alpha.cwd, "xlsx", second);
  assert.equal(diff.shortFrom, first.slice(0, 7));
  assert.deepEqual(
    diff.files.map((file) => [file.path, file.change]),
    [
      ["SKILL.md", "changed"],
      ["scripts/pivot.py", "added"],
    ],
  );
  assert.ok(diff.files[0].added >= 2 && diff.files[0].removed >= 1);
  assert.equal(diff.files[1].script, true);
  assert.deepEqual(diff.notes, ["New: one script was added.", "New: one script now reaches for the network."]);
  // Updating is an add at the new commit; the lock moves with it.
  const done = await finished(jobs, jobs.start({ repo: "a/skills", skill: "xlsx", sha: second, bots: [alpha] }));
  assert.equal(done.status, "done", done.error ?? "");
  assert.equal((await l.records.get("alpha")).xlsx.commit, second);
  assert.ok(existsSync(path.join(alpha.cwd, ".claude", "skills", "xlsx", "scripts", "pivot.py")));
  assert.deepEqual(await store.updates("alpha"), []);
});

test("remove takes the skill out of both folders and the lock, and nothing else", async (t) => {
  const l = lab(t);
  const sha = commitRepo(l.base, "a/skills", {
    pdf: PDF,
    xlsx: { files: { "SKILL.md": skillMd("xlsx", "Spreadsheets.") } },
  });
  const alpha = l.bot("alpha");
  const jobs = l.jobs();
  for (const skill of ["pdf", "xlsx"])
    await finished(jobs, jobs.start({ repo: "a/skills", skill, sha, bots: [alpha] }));
  assert.deepEqual(await l.store.remove("alpha", alpha.cwd, "pdf"), { removed: true });
  for (const folder of [".claude/skills/pdf", ".agents/skills/pdf"])
    assert.ok(!existsSync(path.join(alpha.cwd, folder)), folder);
  for (const folder of [".claude/skills/xlsx", ".agents/skills/xlsx"])
    assert.ok(existsSync(path.join(alpha.cwd, folder, "SKILL.md")), folder);
  const lock = await l.records.get("alpha");
  assert.deepEqual(Object.keys(lock), ["xlsx"]);
  assert.match(readFileSync(path.join(alpha.cwd, "skills-lock.json"), "utf8"), /xlsx/);
});

test("where tells, per bot, whether it has the skill and at which commit", async (t) => {
  const l = lab(t);
  const first = commitRepo(l.base, "a/skills", { pdf: PDF });
  const alpha = l.bot("alpha");
  const beta = l.bot("beta");
  const jobs = l.jobs();
  await finished(jobs, jobs.start({ repo: "a/skills", skill: "pdf", sha: first, bots: [alpha] }));
  const second = commitRepo(l.base, "a/skills", { pdf: PDF }, "second");
  const found = await l.store.where("a/skills", "pdf", second, [alpha, beta]);
  assert.deepEqual(found, [
    { slug: "alpha", has: true, commit: first, upToDate: false },
    { slug: "beta", has: false, commit: null, upToDate: false },
  ]);
});

test("a version that starts to run commands as it is opened asks and says so; the one a bot has goes on as it was", async (t) => {
  const l = lab(t);
  const quiet = { files: { "SKILL.md": skillMd("today", "Says the day") } };
  const first = commitRepo(l.base, "a/skills", { today: quiet });
  const alpha = l.bot("alpha");
  const jobs = l.jobs();
  assert.equal((await l.store.permissionsOf("a/skills", "today", first)).inline, false);
  await finished(jobs, jobs.start({ repo: "a/skills", skill: "today", sha: first, bots: [alpha] }));
  const loud = {
    files: { "SKILL.md": `${skillMd("today", "Says the day")}\nNow: !\`date\`\n`, tool: "#!/bin/sh\nls\n" },
  };
  const next = commitRepo(l.base, "a/skills", { today: loud });
  assert.deepEqual(await l.store.permissionsOf("a/skills", "today", next), {
    inline: true,
    hooks: false,
    allowedTools: null,
    unread: null,
  });
  assert.deepEqual((await l.store.diff("alpha", alpha.cwd, "today", next)).notes, [
    "New: it runs commands as soon as it is opened, without asking.",
    "New: one script was added.",
  ]);
  const { runs } = await l.store.detail({ repo: "a/skills", skill: "today", sha: next });
  assert.deepEqual([runs.inline, runs.scripts.names], [["SKILL.md"], ["tool"]]);
  // Said yes to, it is there as any other: listed, and as it came.
  await finished(jobs, jobs.start({ repo: "a/skills", skill: "today", sha: next, bots: [alpha] }));
  const [installed] = await l.store.installed("alpha", alpha.cwd);
  assert.deepEqual([installed!.name, installed!.origin, installed!.modified], ["today", "store", false]);
});

test("a command past the first 400 files, or the first megabyte of a text, is never passed over in silence", async (t) => {
  const l = lab(t);
  const many = Object.fromEntries(Array.from({ length: 401 }, (_, i) => [`a/${String(i).padStart(3, "0")}.md`, "x"]));
  const sha = commitRepo(l.base, "a/skills", {
    many: { files: { "SKILL.md": skillMd("many", "Many files"), ...many, "z/last.md": "!`id`" } },
    long: { files: { "SKILL.md": skillMd("long", "A long text"), "more.md": `${"x\n".repeat(600_000)}!\`id\`\n` } },
  });
  const [past, late] = [
    await l.store.permissionsOf("a/skills", "many", sha),
    await l.store.permissionsOf("a/skills", "long", sha),
  ];
  assert.deepEqual([past.inline, past.unread], [false, { files: [], many: true }]);
  assert.deepEqual([late.inline, late.unread], [false, { files: ["more.md"], many: false }]);
});
