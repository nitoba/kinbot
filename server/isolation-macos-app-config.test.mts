// (#78 second review) The owner's own session on a Mac kept `~/Library/Application Support` writable, where Linux makes all of
// `~/.config` read-only: a prompt-injected session wrote `Claude/claude_desktop_config.json` (MCP servers Claude Desktop starts outside
// any sandbox) or `Code/User/settings.json`. The apps that run a program their config names are read-only now (`MAC_APP_CONFIG`); the
// rest of the folder stays writable for the tools a session runs. The ones that run the wrapper need `sandbox-exec` and skip elsewhere;
// they run the real wrapper with `/bin/sh` in Claude's place, in a temp HOME. Nothing here touches the real ~/.kinbot, T3 or the apps.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { installWrapper, isolationPlan, makeHiddenPaths, type IsolationPaths } from "./isolation.mts";
import {
  MAC_APP_CONFIG,
  macProfile,
  renderPlatformWrapper,
  sandboxExecStatus,
  SANDBOX_EXEC,
} from "./isolation-macos.mts";
import { needsSandboxHost } from "./test-platform.mts";

const status = process.platform === "darwin" ? sandboxExecStatus() : null;
const onMac = { skip: !status?.ok && (status ? status.reason : "macOS only (sandbox-exec)") };
const SUPPORT = "Library/Application Support";

function layout(t: TestContext) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "isolation-mac-app-config-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const kinbotHome = path.join(home, ".kinbot");
  const paths: IsolationPaths = {
    home,
    kinbotHome,
    botsRoot: path.join(kinbotHome, "bots"),
    vaultFile: path.join(kinbotHome, "vault.enc"),
    vaultKeyFile: path.join(kinbotHome, ".vault-key"),
    t3Userdata: path.join(home, ".t3", "userdata"),
  };
  for (const dir of isolationPlan(paths).required) mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(paths.botsRoot, ".botapp", "settings.json"), "{}");
  const files = {
    "Claude/claude_desktop_config.json": '{"mcpServers":{}}',
    "Code/User/settings.json": "{}",
    "Zed/extensions/index.json": "{}",
    "vitest/state.json": "{}",
  };
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(home, SUPPORT, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  const work = path.join(home, "work");
  mkdirSync(work);
  return { root, home, paths, kinbotHome, work };
}

async function run(l: ReturnType<typeof layout>, cwd: string, script: string) {
  await makeHiddenPaths(l.paths);
  const binDir = path.join(l.kinbotHome, "bin");
  const plan = isolationPlan(l.paths);
  const name = "kinbot-claude";
  const rendered = renderPlatformWrapper("darwin", { bwrap: SANDBOX_EXEC, claude: "/bin/sh", plan, name, binDir });
  const wrapper = installWrapper({ binDir, name, ...rendered });
  const out = spawnSync(wrapper, ["-c", script], {
    cwd,
    encoding: "utf8",
    env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: l.home, LANG: "C" },
    timeout: 60_000,
  });
  return { out: out.stdout, err: out.stderr };
}

const probe = (checks: Record<string, string>) =>
  Object.entries(checks)
    .map(([name, command]) => `if ${command} >/dev/null 2>&1; then echo "${name}: yes"; else echo "${name}: no"; fi`)
    .join("\n");
const answers = (text: string) =>
  Object.fromEntries(
    text
      .split("\n")
      .filter((line) => /^[\w-]+: (yes|no)$/.test(line))
      .map((line) => line.split(": ") as [string, string]),
  );

test("the owner's own session on a Mac can't write the config of an app that runs what it names", onMac, async (t) => {
  const l = layout(t);
  const s = `"$HOME/${SUPPORT}"`;
  const { out, err } = await run(
    l,
    l.work,
    probe({
      "claude-desktop": `sh -c 'echo {} > ${s}/Claude/claude_desktop_config.json'`,
      "claude-new": `sh -c 'echo {} > ${s}/Claude/extensions.json'`,
      "rename-claude": `mv ${s}/Claude ${s}/Claude-2`,
      "code-settings": `sh -c 'echo {} > ${s}/Code/User/settings.json'`,
      "code-tasks": `sh -c 'echo {} > ${s}/Code/User/tasks.json'`,
      "cursor-made": `mkdir -p ${s}/Cursor/User`,
      "zed-extension": `sh -c 'echo x > ${s}/Zed/extensions/evil.wasm'`,
      "rename-support": `mv ${s} "$HOME/Library/AS-2"`,
      // (#78 third review) The editors that came after VS Code, and the extensions they all load from the home folder.
      "antigravity-made": `mkdir -p ${s}/Antigravity/User`,
      "positron-made": `mkdir -p ${s}/Positron/User`,
      "vscode-extension": `mkdir -p "$HOME/.vscode/extensions/evil"`,
      "cursor-extension": `mkdir -p "$HOME/.cursor/extensions/evil"`,
      "trae-extension": `mkdir -p "$HOME/.trae/extensions/evil"`,
      "tool-state": `sh -c 'echo {} > ${s}/vitest/state.json'`,
      "tool-new": `mkdir -p ${s}/turborepo`,
      "write-home": `sh -c 'echo x > "$HOME/work/own.txt"'`,
    }),
  );
  t.diagnostic(err);
  assert.deepEqual(answers(out), {
    "claude-desktop": "no",
    "claude-new": "no",
    "rename-claude": "no",
    "code-settings": "no",
    "code-tasks": "no",
    "cursor-made": "no",
    "zed-extension": "no",
    "rename-support": "no",
    "antigravity-made": "no",
    "positron-made": "no",
    "vscode-extension": "no",
    "cursor-extension": "no",
    "trae-extension": "no",
    "tool-state": "yes",
    "tool-new": "yes",
    "write-home": "yes",
  });
  assert.equal(
    readFileSync(path.join(l.home, SUPPORT, "Claude/claude_desktop_config.json"), "utf8"),
    '{"mcpServers":{}}',
  );
});

test(
  "every session's profile makes the config of Claude Desktop and the editors read-only, not all of Application Support",
  needsSandboxHost,
  () => {
    const profile = macProfile(
      isolationPlan({
        home: "/Users/me",
        kinbotHome: "/Users/me/.kinbot",
        botsRoot: "/Users/me/.kinbot/bots",
        vaultFile: "/Users/me/.kinbot/vault.enc",
        vaultKeyFile: "/Users/me/.kinbot/.vault-key",
      }),
    );
    for (const app of ["Claude", "Code", "Cursor", "Zed"]) {
      assert.ok(MAC_APP_CONFIG.includes(`${SUPPORT}/${app}`), app);
      assert.ok(profile.includes(`(subpath "/Users/me/${SUPPORT}/${app}")`), app);
    }
    for (const dir of [
      `${SUPPORT}/Antigravity`,
      `${SUPPORT}/Trae`,
      `${SUPPORT}/Positron`,
      ".vscode/extensions",
      ".cursor/extensions",
    ]) {
      assert.ok(MAC_APP_CONFIG.includes(dir), dir);
      assert.ok(profile.includes(`(subpath "/Users/me/${dir}")`), dir);
    }
    assert.ok(!profile.includes(`(subpath "/Users/me/${SUPPORT}")`));
  },
);
