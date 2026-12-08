// fork (#116): the owner's ai-memory server stays out of a bot on OpenCode or Kiro too (#111 did Claude and Codex). Both read the
// owner's user-level config and merge the folder's own over it by server name, so a bot's folder gets one entry by that name,
// switched off. What each one needs, measured or read:
//   - OpenCode 2.4.6 (checked with the real binary, `opencode run` against a local server that counts requests): the entry replaces
//     the owner's whole, whatever the owner's kind (a `local` command server is never spawned), but only when it is valid alone,
//     so it carries a transport (`{ type: "remote", url, disabled: true }`; `{ disabled: true }` alone is ignored). OpenCode 2
//     keeps servers under `mcp.servers`, as the owner's own file does; the older flat `mcp.<name>` form with `enabled: false` is
//     written when the owner's file is in that form. A bot's `opencode.json` is the one where OpenCode starts.
//   - Kiro (`kiro-cli` 2.34): `<folder>/.kiro/settings/mcp.json` is merged over `~/.kiro/settings/mcp.json`, same name wins, and
//     `disabled: true` keeps a server from loading (`kiro-cli mcp add --disabled`). Kiro asks for a login before any command,
//     even `mcp list`, so this part is not measured with the binary: the test checks the file's shape only.
import path from "node:path";
import { OWNER_MEMORY_SERVERS } from "./fork-owner-memory.mts";

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A server nothing answers at, valid as a remote one. It is never contacted: the entry is off. */
const OFF_URL = "http://127.0.0.1:9/off";

/** The owner's OpenCode config files (`$XDG_CONFIG_HOME/opencode`, else `~/.config/opencode`), in the order OpenCode reads them. */
export function openCodeUserConfigs(home: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const xdg = env.XDG_CONFIG_HOME;
  const dir = path.join(xdg && path.isAbsolute(xdg) ? xdg : path.join(home, ".config"), "opencode");
  return [path.join(dir, "opencode.json"), path.join(dir, "opencode.jsonc")];
}

/** The owner's Kiro MCP file (`$KIRO_HOME`, else `~/.kiro`, then `settings/mcp.json`). */
export function kiroUserConfig(home: string, env: NodeJS.ProcessEnv = process.env): string {
  const dir = env.KIRO_HOME?.trim();
  return path.join(dir && path.isAbsolute(dir) ? dir : path.join(home, ".kiro"), "settings", "mcp.json");
}

/** Where OpenCode keeps its servers: `mcp.servers.<name>` (OpenCode 2, and the default) or the older `mcp.<name>`. */
export type OpenCodeForm = "servers" | "flat";

/**
 * The form the owner's OpenCode config is written in. The files may be JSONC, so this reads the text and not the JSON: `servers`
 * as the first key under `mcp` means 2; otherwise a server named like the owner's memory one directly under `mcp` means the
 * older flat form. With no sign of either, 2: what a current OpenCode writes, and the one this machine's install reads.
 */
export function openCodeForm(texts: (string | null)[]): OpenCodeForm {
  const text = texts.filter((value): value is string => typeof value === "string").join("\n");
  if (/"mcp"\s*:\s*\{\s*(?:\/\/[^\n]*\n\s*)*"servers"\s*:/.test(text)) return "servers";
  const names = OWNER_MEMORY_SERVERS.join("|");
  return new RegExp(String.raw`"mcp"\s*:\s*\{[^]*?"(?:${names})"\s*:`).test(text) ? "flat" : "servers";
}

/**
 * A bot's `opencode.json` with the owner's memory servers switched off, keeping every other key it has. `existing` is the file's
 * text (null: none yet). Returns the new text, or null when `existing` isn't a JSON object (a file with comments: never
 * rewritten, the caller says so). The same text comes back when nothing needs to change.
 */
export function openCodeConfigWithMemoryOff(existing: string | null, form: OpenCodeForm): string | null {
  let config: unknown = {};
  if (existing !== null && existing.trim() !== "") {
    try {
      config = JSON.parse(existing);
    } catch {
      return null;
    }
  }
  if (!isRecord(config)) return null;
  const mcp: Json = isRecord(config.mcp) ? { ...config.mcp } : {};
  const servers: Json = form === "servers" ? (isRecord(mcp.servers) ? { ...mcp.servers } : {}) : mcp;
  for (const name of OWNER_MEMORY_SERVERS)
    servers[name] =
      form === "servers"
        ? { type: "remote", url: OFF_URL, disabled: true }
        : { type: "remote", url: OFF_URL, enabled: false };
  if (form === "servers") mcp.servers = servers;
  const next = JSON.stringify({ ...config, mcp }, null, 2) + "\n";
  return existing !== null && sameJson(existing, next) ? existing : next;
}

/** The transport the owner's Kiro file gives a memory server (`command` or `url`); `url` when it isn't there or can't be read. */
export function kiroTransport(userConfig: string | null): "url" | "command" {
  if (!userConfig) return "url";
  try {
    const servers = (JSON.parse(userConfig) as Json).mcpServers;
    const table = isRecord(servers) ? servers[OWNER_MEMORY_SERVERS[0]] : undefined;
    return isRecord(table) && "command" in table ? "command" : "url";
  } catch {
    return "url";
  }
}

/** A bot's `.kiro/settings/mcp.json` with the owner's memory servers switched off, as `openCodeConfigWithMemoryOff` does. */
export function kiroConfigWithMemoryOff(existing: string | null, transport: "url" | "command"): string | null {
  let config: unknown = {};
  if (existing !== null && existing.trim() !== "") {
    try {
      config = JSON.parse(existing);
    } catch {
      return null;
    }
  }
  if (!isRecord(config)) return null;
  const servers: Json = isRecord(config.mcpServers) ? { ...config.mcpServers } : {};
  for (const name of OWNER_MEMORY_SERVERS)
    servers[name] = { ...(transport === "command" ? { command: "/bin/false" } : { url: OFF_URL }), disabled: true };
  const next = JSON.stringify({ ...config, mcpServers: servers }, null, 2) + "\n";
  return existing !== null && sameJson(existing, next) ? existing : next;
}

const sameJson = (a: string, b: string) => {
  try {
    return JSON.stringify(JSON.parse(a)) === JSON.stringify(JSON.parse(b));
  } catch {
    return false;
  }
};
