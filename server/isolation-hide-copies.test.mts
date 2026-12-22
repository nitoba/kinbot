// (#306) What a bot shouldn't read that isn't Kinbot's live data: `.botapp` in a session of a bot made from a project (only the shared
// memory is there, as in a bot's own), and the import's backups of the old data folder at the top of the home folder (a tar of it, its
// database and T3's state). With real bubblewrap: both read empty in a bot's session and in a project's, and the owner's session keeps them.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { macProfile } from "./isolation-macos.mts";
import { bwrapStatus, installWrapper, isolationPlan, renderWrapper, type IsolationPaths } from "./isolation.mts";
import { needsSandboxHost } from "./test-platform.mts";

const bwrap = bwrapStatus();
const needsBwrap = { skip: !bwrap.ok && (bwrap.ok ? "" : bwrap.reason) };

const BACKUP = "kinbot-import-backup-2026-12-09";

/** A temp HOME with a bot `alpha`, a project a bot was made from, the import's backup and a folder of the owner's. */
function install(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "hide-copies-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const kinbotHome = path.join(home, ".kinbot");
  const botsRoot = path.join(kinbotHome, "bots");
  const project = path.join(home, "project");
  const paths: IsolationPaths = {
    home,
    kinbotHome,
    botsRoot,
    vaultFile: path.join(kinbotHome, "vault.enc"),
    vaultKeyFile: path.join(kinbotHome, ".vault-key"),
    t3Userdata: path.join(home, ".t3", "userdata"),
    runtimeDir: path.join(root, "run"),
    adoptedProjects: [project],
  };
  const plan = isolationPlan(paths);
  for (const dir of plan.required) mkdirSync(dir, { recursive: true });
  const app = path.join(botsRoot, ".botapp");
  const files: Record<string, string> = {
    [path.join(botsRoot, "alpha", "notes.md")]: "alpha-notes",
    [path.join(project, "README.md")]: "project",
    [path.join(home, "mine", "notes.md")]: "owner",
    [path.join(app, "shared-memory.md")]: "shared-facts",
    [path.join(app, "projects.json")]: "PROJECTS-BOARD",
    [path.join(app, "routine-history.json")]: "ROUTINE-RESULTS",
    [path.join(app, "usage", "ledger.json")]: "SPEND-LEDGER",
    [path.join(app, "kinbot.db.rolled-back-2026-12-01")]: "ROLLED-BACK-ROOMS",
    [path.join(home, BACKUP, "threebot-home.tar")]: "OLD-HOME-TAR",
    [path.join(home, BACKUP, "files", "statev2.sqlite")]: "OLD-T3-THREADS",
    [path.join(kinbotHome, ".vault-key")]: "vault-key",
    [path.join(home, ".t3", "userdata", ".keep")]: "",
  };
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  return { root, home, botsRoot, kinbotHome, project, plan, app, alpha: path.join(botsRoot, "alpha") };
}

/** Runs `script` (sh) in a session the wrapper starts in `cwd`; the lines `key=value` it prints come back as an object. */
function session(l: ReturnType<typeof install>, cwd: string, script: string) {
  const fake = path.join(l.root, "fake-claude");
  writeFileSync(
    fake,
    `#!/bin/sh
r() { printf '%s=%s\\n' "$1" "$2"; }
APP=${JSON.stringify(l.app)}
OLD=${JSON.stringify(path.join(l.home, BACKUP))}
${script}
`,
  );
  chmodSync(fake, 0o755);
  const wrapper = installWrapper({
    binDir: path.join(l.kinbotHome, "bin"),
    script: renderWrapper({ bwrap: (bwrap as { bwrap: string }).bwrap, claude: fake, plan: l.plan }),
  });
  const result = spawnSync(wrapper, [], { cwd, env: { PATH: process.env.PATH!, HOME: l.home }, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  return Object.fromEntries(
    result.stdout
      .split("\n")
      .filter((line) => line.includes("="))
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
  );
}

const PROBES = `
r app-list "$(ls -A "$APP" 2>&1 | tr '\\n' ' ')"
r shared "$(cat "$APP/shared-memory.md" 2>&1)"
r projects "$(cat "$APP/projects.json" 2>&1)"
r routines "$(cat "$APP/routine-history.json" 2>&1)"
r spend "$(cat "$APP/usage/ledger.json" 2>&1)"
r rolled-back "$(cat "$APP/kinbot.db.rolled-back-2026-12-01" 2>&1)"
( echo x >> "$APP/shared-memory.md" ) 2>/dev/null && r app-write ok || r app-write denied
( echo x > "$APP/planted.json" ) 2>/dev/null && r app-create ok || r app-create denied
r old-list "$(ls -A "$OLD" 2>&1 | tr '\\n' ' ')"
r old-tar "$(cat "$OLD/threebot-home.tar" 2>&1)"
r old-t3 "$(cat "$OLD/files/statev2.sqlite" 2>&1)"
( mv "$OLD" "$OLD.moved" ) 2>/dev/null && r old-move ok || r old-move denied
`;

const LEAKS = [
  "PROJECTS-BOARD",
  "ROUTINE-RESULTS",
  "SPEND-LEDGER",
  "ROLLED-BACK-ROOMS",
  "OLD-HOME-TAR",
  "OLD-T3-THREADS",
];

test(
  "a bot's session and a project's see of `.botapp` only the shared memory, read-only, and the import's backups empty",
  needsBwrap,
  (t) => {
    const l = install(t);
    for (const cwd of [l.alpha, l.project, path.join(l.project, "src")]) {
      mkdirSync(cwd, { recursive: true });
      const seen = session(l, cwd, PROBES);
      for (const [key, value] of Object.entries(seen))
        for (const leak of LEAKS) assert.ok(!value.includes(leak), `${key} leaked ${leak} (${cwd}): ${value}`);
      assert.equal(seen.shared, "shared-facts", cwd);
      for (const key of ["projects", "routines", "spend", "rolled-back"])
        assert.match(seen[key]!, /No such file/, `${key} (${cwd})`);
      assert.equal(seen["app-list"], "shared-memory.md ", cwd);
      for (const key of ["app-write", "app-create"]) assert.equal(seen[key], "denied", `${key} (${cwd})`);
      assert.equal(seen["old-list"], "", cwd);
      assert.equal(seen["old-move"], "denied", cwd);
    }
    // On the host, nothing moved and nothing was made.
    assert.equal(readFileSync(path.join(l.home, BACKUP, "threebot-home.tar"), "utf8"), "OLD-HOME-TAR");
    assert.equal(readFileSync(path.join(l.app, "shared-memory.md"), "utf8"), "shared-facts");
  },
);

test("the owner's own session keeps `.botapp` and the import's backups", needsBwrap, (t) => {
  const l = install(t);
  const seen = session(l, path.join(l.home, "mine"), PROBES);
  assert.equal(seen.projects, "PROJECTS-BOARD");
  assert.equal(seen["old-tar"], "OLD-HOME-TAR");
  assert.equal(seen["old-t3"], "OLD-T3-THREADS");
});

test("a link named like an import's backup is left alone: a bot's session still starts", needsBwrap, (t) => {
  const l = install(t);
  // A bot could plant one pointing anywhere (`/`, its own folder): hiding where it leads would hide that, or stop every session.
  symlinkSync("/", path.join(l.home, "kinbot-import-backup-planted"));
  symlinkSync(l.alpha, path.join(l.home, "kinbot-import-backup-own"));
  for (const cwd of [l.alpha, l.project]) {
    const seen = session(l, cwd, `${PROBES}\nr own "$(cat ${JSON.stringify(path.join(l.alpha, "notes.md"))} 2>&1)"\n`);
    assert.equal(seen["old-list"], "", cwd);
    if (cwd === l.alpha) assert.equal(seen.own, "alpha-notes");
  }
});

test(
  "the macOS profile gives a project's session only the shared memory of `.botapp`, read-only",
  needsSandboxHost,
  () => {
    const plan = isolationPlan({
      home: "/Users/me",
      kinbotHome: "/Users/me/.kinbot",
      botsRoot: "/Users/me/.kinbot/bots",
      vaultFile: "/Users/me/.kinbot/vault.enc",
      vaultKeyFile: "/Users/me/.kinbot/.vault-key",
      adoptedProjects: ["/Users/me/project"],
    });
    const profile = macProfile(plan);
    const at = profile.indexOf(`(if (kind? "project") (begin`);
    assert.ok(at > 0, "a project block");
    const project = profile.slice(at, profile.indexOf("\n))", at));
    assert.ok(project.includes(`(deny file-read* file-write*\n  (subpath "${plan.appDir}"))`), project);
    assert.ok(project.includes(`(allow file-read-metadata\n  (literal "${plan.appDir}"))`), project);
    for (const file of plan.botAppFiles) assert.ok(project.includes(`(literal "${file}")`), file);
    assert.ok(!/allow file-write/.test(project));
  },
);
