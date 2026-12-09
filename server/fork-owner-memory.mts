// fork (#111): the owner's own coding memory (ai-memory) stays out of every bot. The owner's Claude Code and Codex config is
// global, so a bot session inherits it: the ai-memory hooks in `~/.claude/settings.json` captured bot conversations into the
// owner's store, and the `ai-memory` MCP server in `~/.claude.json` and `~/.codex/config.toml` reached the whole store.
// What each piece does about it:
//   - Claude, every bot in the bots' folder: `.claude/settings.local.json` denies the server (`syncClaudeHardening`), and turns
//     every file hook off while isolation is off (the wrapper takes the owner's settings away while it is on).
//   - Codex, every bot in the bots' folder: `.codex/config.toml` switches the owner's server off (`codexServersToTurnOff`).
//   - The isolation wrapper hides the store and its master token in a bot's session (`ownerMemoryDirs`), a git worktree of the
//     bot's repository included (#116).
//   - A bot's versioned `.claude/settings.json` holds the same deny, so a worktree (no `settings.local.json`) keeps it too (#116).
//   - OpenCode and Kiro bots: `opencode.json` and `.kiro/settings/mcp.json` switch the owner's server off
//     (`server/fork-owner-memory-tools.mts`, #116).
// ai-memory is named here, not every personal server: bots rely on others the owner set up (`browse` for a sign-in flow).
import path from "node:path";
import { parseToml } from "./fork-toml-lite.mts";

/** The MCP server names ai-memory's installer registers (`ai-memory install-mcp`). */
export const OWNER_MEMORY_SERVERS = ["ai-memory"] as const;

/**
 * Where ai-memory keeps the owner's store and its master token (`auth-token`): `dirs::data_local_dir()` + `ai-memory`, which
 * is `$XDG_DATA_HOME` or `~/.local/share` on Linux and `~/Library/Application Support` on macOS, or `AI_MEMORY_DATA_DIR`.
 */
export function ownerMemoryDirs(home: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const dirs = [
    path.join(home, ".local", "share", "ai-memory"),
    path.join(home, "Library", "Application Support", "ai-memory"),
  ];
  const xdg = env.XDG_DATA_HOME;
  if (xdg && path.isAbsolute(xdg)) dirs.push(path.join(xdg, "ai-memory"));
  const own = env.AI_MEMORY_DATA_DIR;
  if (own && path.isAbsolute(own)) dirs.push(own);
  return [...new Set(dirs.map((dir) => path.resolve(dir)))];
}

/** Codex's own config file, as T3's default Codex instance reads it (`$CODEX_HOME`, else `~/.codex`). */
export function codexUserConfig(home: string, env: NodeJS.ProcessEnv = process.env): string {
  const codexHome = env.CODEX_HOME?.trim();
  return path.join(codexHome && path.isAbsolute(codexHome) ? codexHome : path.join(home, ".codex"), "config.toml");
}

/** A memory server a bot's Codex config switches off, with the transport its table must have (`url` or `command`). */
export type CodexTurnOff = { name: string; transport: "url" | "command" };

/**
 * The tables a bot's `.codex/config.toml` writes to switch the owner's memory servers off (`enabled = false`): one for every
 * name, whether the owner's Codex has it or not. Codex merges the project file over the owner's, and each table must be valid
 * both alone and merged (measured, codex 0.174.0): a table with no transport, or with a transport other than the owner's
 * (`url` over a `command` or the other way), stops Codex from starting. So the table takes the owner's transport, and `url`
 * when the owner has none (valid alone, and over an http server the owner adds later). The gateway rewrites the bots' files
 * when this answer changes (`server/gateway.mts`). A file the TOML reader can't read is searched for the table instead.
 */
export function codexServersToTurnOff(userConfig: string | null): CodexTurnOff[] {
  return OWNER_MEMORY_SERVERS.map((name) => ({ name, transport: ownerTransport(userConfig, name) }));
}

function ownerTransport(userConfig: string | null, name: string): CodexTurnOff["transport"] {
  if (!userConfig) return "url";
  try {
    const servers = parseToml(userConfig).mcp_servers;
    const table =
      typeof servers === "object" && servers !== null ? (servers as Record<string, unknown>)[name] : undefined;
    return typeof table === "object" && table !== null && "command" in table ? "command" : "url";
  } catch {
    const header = new RegExp(String.raw`^\s*\[\s*mcp_servers\s*\.\s*(?:${name}|"${name}"|'${name}')\s*\]\s*$`, "m");
    const at = userConfig.search(header);
    if (at < 0) return "url";
    const body = userConfig.slice(at).split("\n").slice(1);
    const end = body.findIndex((line) => /^\s*\[/.test(line));
    return (end < 0 ? body : body.slice(0, end)).some((line) => /^\s*command\s*=/.test(line)) ? "command" : "url";
  }
}

/**
 * What a kind of bot file was written with (`wrote`), so the gateway's look at the owner's file every so often (`changed`)
 * rewrites the bots' files only when what they need is no longer what they hold. Compared with what was written, not with the
 * owner's file at an earlier look: the gateway writes the bots' files at start, before its first look. Every value written since
 * the last change is kept, not only the last one: each bot's write reads the owner's file itself, so a pass the owner's edit lands
 * in writes the old value for some bots and the new one for the rest, and the last write alone would hide the stale ones (#150).
 */
export function changeTracker<T>() {
  const written = new Set<string>();
  return {
    wrote(value: T) {
      written.add(JSON.stringify(value));
    },
    /** True once per change, and never before a first write (nothing to rewrite yet). */
    changed(value: T) {
      const now = JSON.stringify(value);
      if (written.size === 0 || (written.size === 1 && written.has(now))) return false;
      written.clear();
      written.add(now);
      return true;
    },
  };
}
/** The Codex tables the bots' files hold (`codexServersToTurnOff`). */
export const codexTurnOffTracker = () => changeTracker<CodexTurnOff[]>();
export const codexTurnOffs = codexTurnOffTracker();
/** The OpenCode form and Kiro transport the bots' files hold (`server/fork-owner-memory-tools.mts`). */
export const ownerToolShapes = changeTracker<string[]>();

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * fork (#116): the deny that goes in a bot's versioned `.claude/settings.json`, so a git worktree of the bot's repository (T3 puts
 * those under `~/.t3/worktrees`, where `.claude/settings.local.json` isn't) still keeps the owner's ai-memory server out. Adds what
 * is missing and keeps everything else; true when it changed the settings. `settings.local.json` keeps its own copy, recorded
 * and taken out with the hardening (`syncClaudeHardening`); this one is never taken out, since a bot never gets the server.
 */
export function denyOwnerMemoryInSettings(settings: Json): boolean {
  const denied = Array.isArray(settings.deniedMcpServers) ? (settings.deniedMcpServers as unknown[]) : [];
  const permissions: Json = isRecord(settings.permissions) ? settings.permissions : {};
  const deny = Array.isArray(permissions.deny) ? (permissions.deny as unknown[]) : [];
  const before = denied.length + deny.length;
  for (const name of OWNER_MEMORY_SERVERS) {
    if (!denied.some((entry) => isRecord(entry) && entry.serverName === name)) denied.push({ serverName: name });
    if (!deny.includes(`mcp__${name}`)) deny.push(`mcp__${name}`);
  }
  if (denied.length + deny.length === before) return false;
  settings.deniedMcpServers = denied;
  settings.permissions = { ...permissions, deny };
  return true;
}

/**
 * fork (#116 review): `disableAllHooks` in a bot's versioned `.claude/settings.json` while isolation is off (`off`), so a git
 * worktree of the bot's repository, which has no `settings.local.json`, runs none of the owner's hooks either (with isolation on
 * the wrapper takes the owner's settings away instead, and this setting would also switch off the T3 tool guard, a hook in
 * `settings.local.json`: so it comes out). True when it changed the settings.
 */
export function hooksOffInSettings(settings: Json, off: boolean): boolean {
  if (off) {
    if (settings.disableAllHooks === true) return false;
    settings.disableAllHooks = true;
    return true;
  }
  if (!("disableAllHooks" in settings)) return false;
  delete settings.disableAllHooks;
  return true;
}
