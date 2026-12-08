// fork (#111): the owner's own coding memory (ai-memory) stays out of every bot. The owner's Claude Code and Codex config is
// global, so a bot session inherits it: the ai-memory hooks in `~/.claude/settings.json` captured bot conversations into the
// owner's store, and the `ai-memory` MCP server in `~/.claude.json` and `~/.codex/config.toml` reached the whole store.
// What each piece does about it:
//   - Claude, every bot in the bots' folder: `.claude/settings.local.json` denies the server (`syncClaudeHardening`), and turns
//     every file hook off while isolation is off (the wrapper takes the owner's settings away while it is on).
//   - Codex, every bot in the bots' folder: `.codex/config.toml` switches the owner's server off (`codexServersToTurnOff`).
//   - The isolation wrapper hides the store and its master token in a bot's session (`ownerMemoryDirs`).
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

/**
 * The owner's memory servers that a bot's `.codex/config.toml` must switch off (`enabled = false`). Codex merges the project
 * file over the owner's, so the switch alone turns the owner's server off; but a table with no transport of its own is an
 * error that stops Codex from starting, so a server is named only when the owner's file has it. A file the TOML reader can't
 * read is searched for the table's header instead, so a file Codex reads and this reader doesn't still counts.
 */
export function codexServersToTurnOff(userConfig: string | null): string[] {
  if (!userConfig) return [];
  try {
    const servers = parseToml(userConfig).mcp_servers;
    if (typeof servers !== "object" || servers === null || Array.isArray(servers)) return [];
    return OWNER_MEMORY_SERVERS.filter((name) => {
      const table = (servers as Record<string, unknown>)[name];
      return typeof table === "object" && table !== null && !Array.isArray(table);
    });
  } catch {
    return OWNER_MEMORY_SERVERS.filter((name) =>
      new RegExp(String.raw`^\s*\[\s*mcp_servers\s*\.\s*(?:${name}|"${name}"|'${name}')\s*[\].]`, "m").test(userConfig),
    );
  }
}
