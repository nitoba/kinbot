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
// A secret T3 holds (`{ stored }`) is never read back, so it is not written: its name goes in `env_vars`, which makes Codex pass on
// the variable from its own environment (T3 gives its own sessions the stored value itself).
import { accessSync, constants, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";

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
};

const RESERVED = new Set(["bot", "executor"]);

/** The command servers that are on for one project: a project's own definition replaces the global one of that name, and `{ enabled }` alone switches it. */
export function effectiveStdio(list: ListView, projectId: string | null | undefined): CodexStdio[] {
  const own = (projectId && list.projects[projectId]) || {};
  const names = [...new Set([...Object.keys(list.servers), ...Object.keys(own)])].toSorted();
  const out: CodexStdio[] = [];
  for (const name of names) {
    if (RESERVED.has(name)) continue;
    const local = own[name];
    const global = list.servers[name];
    const definition = local?.command !== undefined || local?.url !== undefined ? local : global;
    if (!definition || definition.command === undefined) continue;
    const enabled = (local ?? global)?.enabled ?? false;
    if (!enabled) continue;
    const env: Record<string, string> = {};
    const envVars: string[] = [];
    for (const [key, value] of Object.entries(definition.env ?? {})) {
      if (typeof value === "string") env[key] = value;
      else envVars.push(key);
    }
    out.push({ name, command: definition.command, args: [...(definition.args ?? [])], env, envVars });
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

export type CodexPlan = { stdio: CodexStdio[]; unresolved: { name: string; command: string }[] };

/** The servers whose command was found, with the command made absolute, and the ones whose command was not. */
export function planStdio(servers: CodexStdio[], lookup: Lookup = {}): CodexPlan {
  const plan: CodexPlan = { stdio: [], unresolved: [] };
  for (const server of servers) {
    const command = resolveCommand(server.command, lookup);
    if (command) plan.stdio.push({ ...server, command });
    else plan.unresolved.push({ name: server.name, command: server.command });
  }
  return plan;
}

const bareKey = (key: string) => (/^[A-Za-z0-9_-]+$/.test(key) ? key : JSON.stringify(key));
const quoted = (value: string) => JSON.stringify(value);

/** A bot's `.codex/config.toml`: the gateway's URL servers (as before), then the stdio ones. */
export function renderCodexToml(
  urlServers: Record<string, { url?: string; headers: Record<string, string> }>,
  stdio: CodexStdio[],
): string {
  let toml =
    "# Written by the Bot gateway. bot = the Vault and other Bot tools; executor = connected apps; the rest are your command servers.\n";
  for (const [name, server] of Object.entries(urlServers)) {
    const headers = Object.entries(server.headers)
      .map(([key, value]) => `${quoted(key)} = ${quoted(value)}`)
      .join(", ");
    toml += `[mcp_servers.${name}]\nurl = ${quoted(server.url ?? "")}\nhttp_headers = { ${headers} }\n`;
  }
  for (const server of stdio) {
    if (RESERVED.has(server.name) || urlServers[server.name]) continue;
    toml += `[mcp_servers.${server.name}]\ncommand = ${quoted(server.command)}\nargs = [${server.args.map(quoted).join(", ")}]\n`;
    if (server.envVars.length) toml += `env_vars = [${server.envVars.map(quoted).join(", ")}]\n`;
    const env = Object.entries(server.env);
    if (env.length)
      toml += `[mcp_servers.${server.name}.env]\n${env.map(([key, value]) => `${bareKey(key)} = ${quoted(value)}`).join("\n")}\n`;
  }
  return toml;
}
