// (#248) The files of KINBOT_HOME the wrapper hides by name stay hidden in a session already running when Kinbot saves them,
// and a save cut in the middle is finished at the next start.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { editProfile } from "./profiles.mts";
import {
  bwrapStatus,
  installWrapper,
  isolationPlan,
  makeHiddenPaths,
  renderWrapper,
  type IsolationPaths,
} from "./isolation.mts";
import { finishSaves, saveHidden, writeUserFile } from "./safe-write.mts";

const bwrap = bwrapStatus();

function folder(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "hidden-save-"));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const home = path.join(root, "home", ".kinbot");
  mkdirSync(path.join(home, "profiles"), { recursive: true });
  return { root, home, env: path.join(home, ".env"), saving: path.join(home, "profiles", ".saving-.env") };
}

const inode = (file: string) => statSync(file).ino;

test("with bots isolated a save writes over the file, and with the switch off it replaces it", async (t) => {
  const { home, env } = folder(t);
  writeFileSync(env, "PORT=1\nBOT_PASSWORD=a-long-old-password\n", { mode: 0o644 });
  const before = inode(env);
  await writeUserFile(env, "PORT=2\n", { isolated: true });
  assert.equal(readFileSync(env, "utf8"), "PORT=2\n");
  assert.equal(inode(env), before);
  if (process.platform !== "win32") assert.equal(statSync(env).mode & 0o777, 0o600);
  await writeUserFile(env, "PORT=3\nHOST=127.0.0.1\n", { isolated: true });
  assert.equal(readFileSync(env, "utf8"), "PORT=3\nHOST=127.0.0.1\n");
  assert.equal(inode(env), before);
  assert.deepEqual(readdirSync(path.join(home, "profiles")), []);
  await writeUserFile(env, "PORT=4\n", { isolated: false });
  assert.notEqual(inode(env), before);
  assert.equal(readFileSync(env, "utf8"), "PORT=4\n");
});

test("a file with another name, or a link, is replaced and never written through", async (t) => {
  const { root, env } = folder(t);
  const owners = path.join(root, "owners-file");
  writeFileSync(owners, "mine\n");
  linkSync(owners, env);
  await saveHidden(env, "PORT=1\n", { isolated: true });
  assert.equal(readFileSync(owners, "utf8"), "mine\n");
  assert.equal(readFileSync(env, "utf8"), "PORT=1\n");
  rmSync(env);
  symlinkSync(owners, env);
  await saveHidden(env, "PORT=2\n", { isolated: true });
  assert.equal(readFileSync(owners, "utf8"), "mine\n");
  assert.equal(readFileSync(env, "utf8"), "PORT=2\n");
});

test("a save cut in the middle is finished at the next start", async (t) => {
  const { home, env, saving } = folder(t);
  writeFileSync(env, "PORT=37"); // torn
  writeFileSync(saving, JSON.stringify({ pid: 2 ** 30, content: "PORT=3780\n" }));
  const before = inode(env);
  await finishSaves(home);
  assert.equal(readFileSync(env, "utf8"), "PORT=3780\n");
  assert.equal(inode(env), before);
  assert.equal(existsSync(saving), false);
  await finishSaves(home);
  assert.equal(readFileSync(env, "utf8"), "PORT=3780\n");
});

test("a save another process is doing right now is left to it, and one that can't be read is skipped", async (t) => {
  const { home, env, saving } = folder(t);
  writeFileSync(env, "PORT=1\n");
  writeFileSync(saving, JSON.stringify({ pid: process.ppid, content: "PORT=2\n" }));
  await finishSaves(home);
  assert.equal(readFileSync(env, "utf8"), "PORT=1\n");
  // The same process id a minute later is another program's.
  const old = new Date(Date.now() - 60_000);
  utimesSync(saving, old, old);
  await finishSaves(home);
  assert.equal(readFileSync(env, "utf8"), "PORT=2\n");
  writeFileSync(saving, "{");
  await finishSaves(home);
  assert.equal(readFileSync(env, "utf8"), "PORT=2\n");
});

test(
  "a session already running doesn't see a profile or .env Kinbot saves",
  { skip: !bwrap.ok && (bwrap.ok ? "" : bwrap.reason), timeout: 60_000 },
  async (t) => {
    const { root, home } = folder(t);
    const userHome = path.dirname(home);
    const paths: IsolationPaths = {
      home: userHome,
      kinbotHome: home,
      botsRoot: path.join(home, "bots"),
      vaultFile: path.join(home, "vault.enc"),
      vaultKeyFile: path.join(home, ".vault-key"),
      t3Userdata: path.join(userHome, ".t3", "userdata"),
      runtimeDir: path.join(root, "run"),
    };
    const plan = isolationPlan(paths);
    for (const dir of plan.required) mkdirSync(dir, { recursive: true });
    await makeHiddenPaths(paths);
    const alpha = path.join(paths.botsRoot, "alpha");
    mkdirSync(alpha, { recursive: true });
    const ready = path.join(alpha, "ready");
    const go = path.join(alpha, "go");
    const fake = path.join(root, "fake-claude");
    writeFileSync(
      fake,
      `#!/bin/sh
: > ${JSON.stringify(ready)}; n=0; while [ ! -e ${JSON.stringify(go)} ] && [ $n -lt 600 ]; do sleep 0.05; n=$((n+1)); done
cd ${JSON.stringify(home)} && cat .env profiles.json personal-profile.json profiles/.saving-* 2>/dev/null
ls -A profiles
echo end
`,
    );
    chmodSync(fake, 0o755);
    const wrapper = installWrapper({
      binDir: path.join(home, "bin"),
      script: renderWrapper({ bwrap: (bwrap as { bwrap: string }).bwrap, claude: fake, plan }),
    });
    // The switch is on for the saves (`isolationEnabled`).
    writeFileSync(path.join(home, "bin", "isolation-state.json"), '{"enabled":true}\n');
    const child = spawn(wrapper, [], { cwd: alpha, env: { PATH: process.env.PATH!, HOME: userHome } });
    let said = "";
    child.stdout.on("data", (chunk) => (said += chunk));
    child.stderr.on("data", (chunk) => (said += chunk));
    const closed = new Promise((resolve) => child.on("close", resolve));
    for (let tries = 0; !existsSync(ready) && tries < 400; tries++) await new Promise((go_) => setTimeout(go_, 25));
    assert.ok(existsSync(ready), said);
    await editProfile(home, 3780, "personal", { name: "SECRET-NAME" });
    await saveHidden(path.join(home, "profiles.json"), '[{"id":"SECRET-PROFILE"}]\n', { isolated: true });
    await writeUserFile(path.join(home, ".env"), "BOT_PASSWORD=SECRET-PASSWORD\n", { isolated: true });
    assert.match(readFileSync(path.join(home, "personal-profile.json"), "utf8"), /SECRET-NAME/);
    writeFileSync(go, "");
    await closed;
    assert.match(said, /end/);
    assert.doesNotMatch(said, /SECRET/);
  },
);
