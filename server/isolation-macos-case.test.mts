// (#78 second review) A Mac's disk ignores case and Unicode normalisation in names, and `readlink -f` there gives each name as it is on
// disk. The wrapper wrote a project a bot was made from as Kinbot had it (`/Users/me/Code/App`, or `café` composed), compared it with
// `readlink -f` and took the difference for a link: the session stopped with 126. The plan's paths are now resolved the way the system
// does (`realpath(3)`), when the wrapper is written; a project that becomes a link later still stops the session. The ones that run the
// wrapper need `sandbox-exec` and skip elsewhere; they run the real wrapper with `/bin/sh` in Claude's place, in a temp HOME.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { canonicalPath, installWrapper, isolationPlan, makeHiddenPaths, type IsolationPaths } from "./isolation.mts";
import { renderPlatformWrapper, sandboxExecStatus, SANDBOX_EXEC } from "./isolation-macos.mts";
import { needsSandboxHost } from "./test-platform.mts";

const status = process.platform === "darwin" ? sandboxExecStatus() : null;
const onMac = { skip: !status?.ok && (status ? status.reason : "macOS only (sandbox-exec)") };

/** `real` is the project's folder as made on disk; `named` is how Kinbot has it. */
function layout(t: TestContext, real: string, named: string) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "isolation-mac-case-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const kinbotHome = path.join(home, ".kinbot");
  const project = path.join(root, real);
  const paths: IsolationPaths = {
    home,
    kinbotHome,
    botsRoot: path.join(kinbotHome, "bots"),
    vaultFile: path.join(kinbotHome, "vault.enc"),
    vaultKeyFile: path.join(kinbotHome, ".vault-key"),
    t3Userdata: path.join(home, ".t3", "userdata"),
    adoptedProjects: [path.join(root, named)],
  };
  for (const dir of isolationPlan(paths).required) mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(paths.botsRoot, ".botapp", "settings.json"), "{}");
  writeFileSync(path.join(home, ".zshrc"), "# rc\n");
  mkdirSync(project, { recursive: true });
  return { root, home, kinbotHome, paths, project };
}

async function run(l: ReturnType<typeof layout>, cwd: string, script: string) {
  await makeHiddenPaths(l.paths);
  const binDir = path.join(l.kinbotHome, "bin");
  const plan = isolationPlan(l.paths);
  const name = "kinbot-claude";
  const rendered = renderPlatformWrapper("darwin", { bwrap: SANDBOX_EXEC, claude: "/bin/sh", plan, name, binDir });
  const wrapper = installWrapper({ binDir, name, ...rendered });
  return spawnSync(wrapper, ["-c", script], {
    cwd,
    encoding: "utf8",
    env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: l.home, LANG: "C" },
    timeout: 60_000,
  });
}

const SESSION = `echo "kind: $(printf %s "$KINBOT_SETUP" | cut -d/ -f2)"; if echo x > "$HOME/.zshrc" 2>/dev/null; then echo "zshrc: yes"; else echo "zshrc: no"; fi; if echo x > own.txt; then echo "own: yes"; fi`;

for (const [what, real, named] of [
  ["in another case", "Code/App", "code/app"],
  ["composed while the disk has it decomposed", "café", "café"],
] as const)
  test(`a project Kinbot names ${what} is still a project's session on a Mac, not a stop`, onMac, async (t) => {
    const l = layout(t, real, named);
    const out = await run(l, l.project, SESSION);
    assert.equal(out.status, 0, out.stderr);
    assert.deepEqual(out.stdout.trim().split("\n"), ["kind: project", "zshrc: no", "own: yes"]);
  });

test(
  "a project that becomes a link still stops the session on a Mac, whatever case Kinbot names it in",
  onMac,
  async (t) => {
    const l = layout(t, "Code/App", "code/app");
    await run(l, l.project, "true");
    const elsewhere = path.join(l.home, "elsewhere");
    mkdirSync(elsewhere);
    rmSync(l.project, { recursive: true });
    symlinkSync(elsewhere, l.project);
    const out = spawnSync(path.join(l.kinbotHome, "bin", "kinbot-claude"), ["-c", "echo ran"], {
      cwd: l.project,
      encoding: "utf8",
      env: { PATH: "/usr/bin:/bin", HOME: l.home, LANG: "C" },
    });
    assert.equal(out.status, 126, out.stderr);
    assert.doesNotMatch(out.stdout, /ran/);
  },
);

test(
  "canonicalPath resolves a link and leaves a path that isn't there as written below what is",
  needsSandboxHost,
  () => {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "canonical-")));
    try {
      mkdirSync(path.join(root, "real"));
      symlinkSync(path.join(root, "real"), path.join(root, "link"));
      assert.equal(canonicalPath(path.join(root, "link", "missing", "x")), path.join(root, "real", "missing", "x"));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
