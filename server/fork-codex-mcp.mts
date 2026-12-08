// fork: MCP servers that run a command (stdio) for Codex bots (issue #82, part 2). Until now the gateway wrote only URL servers into
// a bot's `.codex/config.toml` (its own `bot` and `executor`). Now it also writes the user's stdio servers that are on for that
// bot, as Codex reads them (developers.openai.com/codex/mcp, checked 2026-12-08):
//   [mcp_servers.<name>]   command (required), args, env_vars (names forwarded from Codex's own environment), cwd
//   [mcp_servers.<name>.env]   NAME = "value"
// Which servers, and whether each is on for the bot, is T3's list (the global ones, and the bot's project overrides), the same list
// the Connectors page edits, so "Only some bots" means the same thing for Codex as for Claude.
//
// A command is written as the absolute path the gateway finds for it, so it doesn't depend on the PATH Codex starts with (nor on a
// folder a bot could put first on it). A command the gateway can't find is not written, and is named in `unresolved` so the page
// can say "Not in Codex: command not found" instead of a server that silently never starts.
// What a bot's file may hold: a plain value, never a credential. A secret T3 holds (`{ stored }`) is never read back, and a value T3
// doesn't mark but that is called a credential (a *_TOKEN, a password) or looks like one is treated the same: its name goes in
// `env_vars`, which makes Codex pass on the variable from its own environment (T3 gives its own sessions the stored value itself).
// A server with a key inside its arguments is not written at all: there is no safe place for it in the file.
// A running Codex session keeps the config it started with: a change shows in a session that starts after it.
import { accessSync, constants, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { isForbidden, looksCredential, own, scanArgs } from "../shared/fork-mcp-import.mts";
import { OWNER_MEMORY_SERVERS, type CodexTurnOff } from "./fork-owner-memory.mts";
import { parseToml } from "./fork-toml-lite.mts";

type View = {
  enabled: boolean;
  command?: string;
  args?: string[];
  env?: Record<string, string | { stored: boolean }>;
  url?: string;
};
export type ListView = { servers: Record<string, View>; projects: Record<string, Record<string, View>> };

export type CodexStdio = {
  name: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  envVars: string[];
  /** A credential sits in its arguments: it is never written to a bot's file, so the server isn't either. */
  keyInArgs?: boolean;
};

const RESERVED = new Set(["bot", "executor"]);

/** The command servers that are on for one project: a project's own definition replaces the global one of that name, and `{ enabled }` alone switches it. */
export function effectiveStdio(list: ListView, projectId: string | null | undefined): CodexStdio[] {
  const project = (projectId && !isForbidden(projectId) && own(list.projects, projectId)) || {};
  const names = [...new Set([...Object.keys(list.servers), ...Object.keys(project)])].toSorted();
  const out: CodexStdio[] = [];
  for (const name of names) {
    if (RESERVED.has(name) || isForbidden(name)) continue;
    const local = own(project, name);
    const global = own(list.servers, name);
    const definition = local?.command !== undefined || local?.url !== undefined ? local : global;
    if (!definition || definition.command === undefined) continue;
    const enabled = (local ?? global)?.enabled ?? false;
    if (!enabled) continue;
    const env: Record<string, string> = {};
    const envVars: string[] = [];
    for (const [key, value] of Object.entries(definition.env ?? {})) {
      if (isForbidden(key)) continue;
      if (typeof value !== "string" || looksCredential(key, value)) envVars.push(key);
      else env[key] = value;
    }
    const args = [...(definition.args ?? [])];
    out.push({
      name,
      command: definition.command,
      args,
      env,
      envVars,
      ...(scanArgs(args).secrets.length ? { keyInArgs: true } : {}),
    });
  }
  return out;
}

type Lookup = { path?: string; home?: string; platform?: NodeJS.Platform; exists?: (file: string) => boolean };

const runnable = (file: string, platform: NodeJS.Platform) => {
  try {
    if (!statSync(file).isFile()) return false;
    if (platform !== "win32") accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/** The absolute path of a command, or null. A bare name is looked for in the gateway's PATH and the usual places tools install to. */
export function resolveCommand(
  command: string,
  { path: searchPath = process.env.PATH ?? "", home = os.homedir(), platform = process.platform, exists }: Lookup = {},
): string | null {
  const ok = exists ?? ((file: string) => runnable(file, platform));
  if (path.isAbsolute(command)) return ok(command) ? command : null;
  // A relative path (./server.sh) depends on where Codex starts; a name with a slash isn't a name to look up.
  if (/[\\/]/.test(command)) return null;
  const usual = [".local/bin", ".bun/bin", ".cargo/bin", ".volta/bin", ".deno/bin", ".npm-global/bin"].map((dir) =>
    path.join(home, dir),
  );
  const dirs = [
    ...searchPath.split(path.delimiter),
    ...usual,
    "/usr/local/bin",
    "/opt/homebrew/bin",
    "/usr/bin",
    "/bin",
  ].filter(Boolean);
  const names =
    platform === "win32"
      ? [command, ...(process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").map((ext) => command + ext.toLowerCase())]
      : [command];
  for (const dir of dirs) for (const name of names) if (ok(path.join(dir, name))) return path.join(dir, name);
  return null;
}

export type Unresolved = { name: string; command: string; reason: "command" | "key-in-args" };
export type CodexPlan = { stdio: CodexStdio[]; unresolved: Unresolved[] };

/** The servers whose command was found, with the command made absolute, and the ones that can't go: no command found, or a key in the arguments. */
export function planStdio(servers: CodexStdio[], lookup: Lookup = {}): CodexPlan {
  const plan: CodexPlan = { stdio: [], unresolved: [] };
  for (const server of servers) {
    if (server.keyInArgs) {
      plan.unresolved.push({ name: server.name, command: server.command, reason: "key-in-args" });
      continue;
    }
    const command = resolveCommand(server.command, lookup);
    if (command) plan.stdio.push({ ...server, command });
    else plan.unresolved.push({ name: server.name, command: server.command, reason: "command" });
  }
  return plan;
}

/** A TOML basic string: JSON's escapes, plus U+007F (which TOML forbids raw), and never a lone surrogate (which TOML can't hold). */
export function tomlString(value: string): string {
  if (/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(value))
    throw new Error("A lone surrogate can't be written in TOML.");
  return JSON.stringify(value).replaceAll("\u007f", "\\u007f");
}

const bareKey = (key: string) => (/^[A-Za-z0-9_-]+$/.test(key) ? key : tomlString(key));

/**
 * A bot's `.codex/config.toml`: the gateway's URL servers (as before), then the stdio ones, then the owner's servers to switch
 * off (`turnOff`, #111: `codexServersToTurnOff`). A server that can't be written in TOML is left out, and so is one by the name
 * of the owner's memory server.
 */
export function renderCodexToml(
  urlServers: Record<string, { url?: string; headers: Record<string, string> }>,
  stdio: CodexStdio[],
  turnOff: CodexTurnOff[] = [],
): string {
  let toml =
    "# Written by the Bot gateway. bot = the Vault and other Bot tools; executor = connected apps; the rest are your command servers.\n";
  for (const [name, server] of Object.entries(urlServers)) {
    const headers = Object.entries(server.headers)
      .map(([key, value]) => `${tomlString(key)} = ${tomlString(value)}`)
      .join(", ");
    toml += `[mcp_servers.${bareKey(name)}]\nurl = ${tomlString(server.url ?? "")}\nhttp_headers = { ${headers} }\n`;
  }
  for (const server of stdio) {
    if (
      RESERVED.has(server.name) ||
      isForbidden(server.name) ||
      Object.hasOwn(urlServers, server.name) ||
      (OWNER_MEMORY_SERVERS as readonly string[]).includes(server.name)
    )
      continue;
    let block: string;
    try {
      const table = `mcp_servers.${bareKey(server.name)}`;
      block = `[${table}]\ncommand = ${tomlString(server.command)}\nargs = [${server.args.map(tomlString).join(", ")}]\n`;
      if (server.envVars.length) block += `env_vars = [${server.envVars.map(tomlString).join(", ")}]\n`;
      const env = Object.entries(server.env).filter(([key]) => !isForbidden(key));
      if (env.length)
        block += `[${table}.env]\n${env.map(([key, value]) => `${bareKey(key)} = ${tomlString(value)}`).join("\n")}\n`;
    } catch {
      continue;
    }
    toml += block;
  }
  for (const { name, transport } of turnOff) {
    if (Object.hasOwn(urlServers, name) || isForbidden(name)) continue;
    // Never started: the transport only keeps the table valid alone and over the owner's (`codexServersToTurnOff`).
    const stand = transport === "command" ? 'command = "/bin/false"' : 'url = "http://127.0.0.1:9/off"';
    toml += `[mcp_servers.${bareKey(name)}]\n${stand}\nenabled = false\n`;
  }
  return toml;
}

/** The command servers a bot's existing `.codex/config.toml` holds (not the gateway's own), kept when T3 can't say what they should be. */
export function stdioInToml(text: string): CodexStdio[] {
  let tables: Record<string, unknown>;
  try {
    const config = parseToml(text);
    tables = (
      typeof config.mcp_servers === "object" && config.mcp_servers !== null ? config.mcp_servers : {}
    ) as Record<string, unknown>;
  } catch {
    return [];
  }
  const out: CodexStdio[] = [];
  for (const [name, table] of Object.entries(tables)) {
    if (RESERVED.has(name) || typeof table !== "object" || table === null) continue;
    const entry = table as { command?: unknown; args?: unknown; env?: unknown; env_vars?: unknown };
    if (typeof entry.command !== "string") continue;
    out.push({
      name,
      command: entry.command,
      args: Array.isArray(entry.args) ? entry.args.filter((arg): arg is string => typeof arg === "string") : [],
      env: Object.fromEntries(
        Object.entries((entry.env ?? {}) as Record<string, unknown>).filter(
          (pair): pair is [string, string] => typeof pair[1] === "string",
        ),
      ),
      envVars: Array.isArray(entry.env_vars)
        ? entry.env_vars.filter((item): item is string => typeof item === "string")
        : [],
    });
  }
  return out;
}

// ---------- where a bot's servers come from ----------

/**
 * What the gateway asks T3 for: once for a burst of bot rewrites (a refresh writes every bot), and what it does when T3 doesn't say.
 * `for` answers with the servers that are on for a project, or null when T3 can't say and has never said for it: the caller then
 * keeps what the bot's file already holds, instead of writing no servers. A later answer replaces the last one.
 * `changed` is true when T3's list is not what it was at the last look: the gateway polls it, because a change made in T3 itself
 * (or by another tool) doesn't pass through the gateway's routes; the first answer after T3 was silent counts as a change too.
 */
export function createStdioSource({
  list,
  ttlMs = 3_000,
  now = Date.now,
}: {
  list: () => Promise<ListView | null>;
  ttlMs?: number;
  now?: () => number;
}) {
  let read: { at: number; value: Promise<ListView | null> } | null = null;
  const last = new Map<string, CodexStdio[]>();
  let digest: string | null = null;
  // T3 failed to answer since the files were last written from a real answer: the first answer after it is a change to act on, even
  // when the gateway has not seen T3's list before (it started while T3 was silent) and so has nothing to compare it with.
  let stale = false;
  const look = () => {
    if (!read || now() - read.at > ttlMs) read = { at: now(), value: list().catch(() => null) };
    return read.value;
  };
  return {
    forget() {
      read = null;
    },
    async for(projectId: string | null | undefined): Promise<CodexStdio[] | null> {
      if (!projectId) return [];
      const value = await look();
      if (!value) {
        stale = true;
        return last.get(projectId) ?? null;
      }
      const servers = effectiveStdio(value, projectId);
      last.set(projectId, servers);
      return servers;
    },
    /** Whether T3's servers differ from the last look. The first look only remembers. */
    async changed(): Promise<boolean> {
      read = null;
      const value = await look();
      if (!value) {
        stale = true;
        return false;
      }
      const next = JSON.stringify([value.servers, value.projects]);
      const was = digest;
      digest = next;
      const recovered = stale;
      stale = false;
      return recovered || (was !== null && was !== next);
    },
  };
}
