// fork: the MCP servers already set up in the user's other AI apps (issue #82, part 2; "Import" in the add dialog). Kinbot reads
// the config files of Claude Code, Claude Desktop, Cursor and Codex on this machine, read-only (it never writes any of them, and
// never opens one for writing), and shows what each server runs. What a server's secrets are never leaves this file in a list:
// the app sees the names of the variables, which look like credentials, and a mask. A secret is read again, from the file, at
// the moment the person agrees to copy it (`importServers`), so the browser never holds one.
//
// Where each file is, and its shape, checked against the tools' own docs on 2026-12-08:
//   Claude Code     ~/.claude.json  `mcpServers` (user scope) and `projects.<path>.mcpServers` (local scope, the default of
//                   `claude mcp add`): code.claude.com/docs/en/mcp. A project's own `.mcp.json` isn't scanned: Kinbot doesn't
//                   know the project folders.
//   Claude Desktop  macOS ~/Library/Application Support/Claude/claude_desktop_config.json, Windows %APPDATA%\Claude\…, Linux
//                   ~/.config/Claude/…, `mcpServers`: modelcontextprotocol.io/docs/develop/connect-local-servers. Remote servers
//                   added in its Connectors screen aren't in this file.
//   Cursor          ~/.cursor/mcp.json, `mcpServers` with `command`/`args`/`env` or `url`/`headers`: cursor.com/docs/context/mcp
//   Codex           ~/.codex/config.toml, `[mcp_servers.<name>]` with `command`/`args`/`env`/`env_vars` or `url`/
//                   `bearer_token_env_var`/`http_headers`/`env_http_headers`, `enabled`: developers.openai.com/codex/mcp
import { createHash } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  SERVER_NAME,
  freeName,
  isForbidden,
  leftOut,
  maskedSummary,
  normalizeMap,
  own,
  risksOf,
  scanArgs,
  toInput,
  type ImportedServer,
  type Skipped,
} from "../shared/fork-mcp-import.mts";
import { parseToml } from "./fork-toml-lite.mts";

export type SourceId = "claude-code" | "codex" | "claude-desktop" | "cursor";
const ORDER: SourceId[] = ["claude-code", "codex", "claude-desktop", "cursor"];
const LABEL: Record<SourceId, string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  "claude-desktop": "Claude Desktop",
  cursor: "Cursor",
};
// `~/.claude.json` keeps a person's whole history, so a heavy user's is large; every other file is small.
const MAX_BYTES: Record<SourceId, number> = {
  "claude-code": 64 * 1024 * 1024,
  codex: 4 * 1024 * 1024,
  "claude-desktop": 4 * 1024 * 1024,
  cursor: 4 * 1024 * 1024,
};
export const MASK = "••••••••";

export type SourceContext = { home: string; platform?: NodeJS.Platform; env?: Record<string, string | undefined> };

/** Where a tool keeps its servers, as a path on this machine and as the person would write it. */
export function sourceFile(id: SourceId, { home, platform = process.platform, env = process.env }: SourceContext) {
  const file = (...parts: string[]) => path.join(home, ...parts);
  switch (id) {
    case "claude-code":
      return { file: file(".claude.json"), shown: "~/.claude.json" };
    case "codex":
      return { file: file(".codex", "config.toml"), shown: "~/.codex/config.toml" };
    case "cursor":
      return { file: file(".cursor", "mcp.json"), shown: "~/.cursor/mcp.json" };
    case "claude-desktop":
      return platform === "darwin"
        ? {
            file: file("Library", "Application Support", "Claude", "claude_desktop_config.json"),
            shown: "claude_desktop_config.json",
          }
        : platform === "win32"
          ? {
              file: path.join(env.APPDATA || file("AppData", "Roaming"), "Claude", "claude_desktop_config.json"),
              shown: "claude_desktop_config.json",
            }
          : { file: file(".config", "Claude", "claude_desktop_config.json"), shown: "claude_desktop_config.json" };
  }
}

/** A server as a source holds it, with where in the source it was. */
export type SourceServer = ImportedServer & { key: string; scope?: string };

export type SourceRead = {
  id: SourceId;
  label: string;
  shown: string;
  /** The file exists. */
  found: boolean;
  /** Why it couldn't be read, in words, when it exists but isn't usable. */
  error?: string;
  servers: SourceServer[];
  skipped: Skipped[];
};

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The file's text, or null when it isn't there. Opens it for reading only, and refuses anything that isn't a plain file. */
async function readText(
  file: string,
  limit: number,
): Promise<{ text: string } | { missing: true } | { error: string }> {
  let handle: FileHandle | undefined;
  try {
    // O_RDONLY: this module never opens a file for writing. O_NONBLOCK: opening a named pipe someone put there returns at once (and
    // is then refused below) instead of waiting for a writer that never comes.
    handle = await fs.open(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    const stat = await handle.stat();
    if (!stat.isFile()) return { error: "It isn't a file." };
    if (stat.size > limit) return { error: "It is too big to read." };
    return { text: await handle.readFile("utf8") };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return { missing: true };
    return {
      error: code === "EACCES" || code === "EPERM" ? "Kinbot isn't allowed to read it." : "Kinbot couldn't read it.",
    };
  } finally {
    await handle?.close();
  }
}

/** Codex's table for one server as the JSON shape every other tool uses, so one reader understands both. */
function codexEntry(table: Record<string, unknown>): { entry: Record<string, unknown>; notes: string[] } {
  const notes: string[] = [];
  const entry: Record<string, unknown> = {};
  if (typeof table.command === "string") {
    entry.command = table.command;
    if (Array.isArray(table.args)) entry.args = table.args;
    if (record(table.env)) entry.env = table.env;
    if (Array.isArray(table.env_vars) && table.env_vars.length)
      notes.push(
        `It takes ${table.env_vars
          .map((item) => (typeof item === "string" ? item : (item as { name?: string })?.name))
          .filter(Boolean)
          .join(", ")} from Codex's own environment: set them where Kinbot runs.`,
      );
  } else if (typeof table.url === "string") {
    entry.url = table.url;
    const headers: Record<string, unknown> = record(table.http_headers) ? { ...table.http_headers } : {};
    if (typeof table.bearer_token_env_var === "string")
      headers.Authorization = `Bearer \${${table.bearer_token_env_var}}`;
    if (record(table.env_http_headers))
      for (const [header, variable] of Object.entries(table.env_http_headers))
        headers[header] = `\${${String(variable)}}`;
    if (Object.keys(headers).length) entry.headers = headers;
  }
  if (table.enabled === false) entry.disabled = true;
  return { entry, notes };
}

function fromCodex(text: string): { servers: SourceServer[]; skipped: Skipped[] } {
  const config = parseToml(text);
  const tables = record(config.mcp_servers) ? config.mcp_servers : {};
  const map: Record<string, unknown> = Object.create(null);
  const notes = new Map<string, string[]>();
  for (const [name, table] of Object.entries(tables)) {
    if (!record(table)) continue;
    const { entry, notes: lines } = codexEntry(table);
    map[name] = entry;
    notes.set(name, lines);
  }
  const { servers, skipped } = normalizeMap(map);
  return {
    servers: servers.map((server) => ({
      ...server,
      warnings: [...server.warnings, ...(notes.get(server.original) ?? [])],
      key: `codex|${server.original}`,
    })),
    skipped,
  };
}

function fromClaudeCode(json: Record<string, unknown>): { servers: SourceServer[]; skipped: Skipped[] } {
  const servers: SourceServer[] = [];
  const skipped: Skipped[] = [];
  const seen = new Map<string, SourceServer>();
  const more = new Map<SourceServer, number>();
  const taken = new Set<string>();
  const add = (map: unknown, scope: string | undefined) => {
    const read = normalizeMap(map);
    skipped.push(...read.skipped);
    for (const server of read.servers) {
      // The same server set up in several projects is one row, with the first project named.
      const signature = JSON.stringify([
        server.original,
        server.command,
        server.args,
        server.url,
        server.variables.map((v) => [v.name, v.value]),
      ]);
      const again = seen.get(signature);
      if (again) {
        more.set(again, (more.get(again) ?? 0) + 1);
        continue;
      }
      // A name two different servers share (the same name in two projects) gets a number, so a row is one server.
      const name = freeName(server.name, taken);
      taken.add(name);
      const entry: SourceServer = {
        ...server,
        name,
        key: `claude-code|${scope ?? ""}|${server.original}`,
        ...(scope ? { scope } : {}),
      };
      seen.set(signature, entry);
      servers.push(entry);
    }
  };
  add(json.mcpServers, undefined);
  if (record(json.projects))
    for (const [project, value] of Object.entries(json.projects))
      if (record(value) && !isForbidden(project)) add(value.mcpServers, project);
  for (const [server, count] of more) if (server.scope) server.scope = `${server.scope} +${count}`;
  return { servers, skipped };
}

function fromJsonMap(id: SourceId, json: Record<string, unknown>): { servers: SourceServer[]; skipped: Skipped[] } {
  const read = normalizeMap(json.mcpServers);
  return {
    servers: read.servers.map((server) => ({ ...server, key: `${id}||${server.original}` })),
    skipped: read.skipped,
  };
}

/** One source: the file read, and every server in it. A file that can't be read says why; a missing one is just not found. */
export async function readSource(id: SourceId, context: SourceContext): Promise<SourceRead> {
  const { file, shown } = sourceFile(id, context);
  const base = { id, label: LABEL[id], shown, servers: [], skipped: [] };
  const read = await readText(file, MAX_BYTES[id]);
  if ("missing" in read) return { ...base, found: false };
  if ("error" in read) return { ...base, found: true, error: read.error };
  try {
    if (id === "codex") return { ...base, found: true, ...fromCodex(read.text) };
    const json: unknown = JSON.parse(read.text);
    if (!record(json)) return { ...base, found: true, error: "It isn't a JSON object." };
    return { ...base, found: true, ...(id === "claude-code" ? fromClaudeCode(json) : fromJsonMap(id, json)) };
  } catch {
    return {
      ...base,
      found: true,
      error: id === "codex" ? "Kinbot couldn't read this TOML file." : "It isn't valid JSON.",
    };
  }
}

export const readSources = (context: SourceContext) => Promise.all(ORDER.map((id) => readSource(id, context)));

// ---------- what the app is shown ----------

export type ExistingServer = { command?: string; args?: string[]; url?: string };

export type ServerView = {
  key: string;
  name: string;
  original: string;
  transport: "stdio" | "http";
  /** The command line or the address. */
  summary: string;
  scope?: string;
  disabled: boolean;
  warnings: string[];
  /** Its variables: plain ones with their value, credentials only with a mask. */
  variables: { name: string; secret: boolean; reference: boolean; missing: boolean; value: string | null }[];
  /** Credentials inside its command line or address, named. They are never copied, and not in `summary`. */
  argSecrets: string[];
  /** What changes how it runs beyond the command, in words. */
  risks: string[];
  /** Of what is shown: the import is refused if the file no longer says this. */
  fingerprint: string;
  /** The same server is already added (same command or address), or the name is taken by another. */
  existing: "same" | "name" | null;
};

export type SourceView = Omit<SourceRead, "servers"> & { servers: ServerView[] };

/**
 * A digest of what the person is shown for a server: what it runs, the visible values, which variables are credentials. Sent back with
 * the import, so a file changed in between (a tool, a program, a bot) is refused instead of imported as something else.
 */
export function fingerprintOf(server: ImportedServer): string {
  const shown = {
    transport: server.transport,
    summary: maskedSummary(server),
    disabled: server.disabled,
    // The hash of a credential would let it be guessed, so only that it is one, and its name, is in it.
    variables: server.variables.map((variable) => [
      variable.name,
      variable.secret,
      variable.secret ? null : variable.value,
    ]),
    argSecrets: server.argSecrets,
  };
  return createHash("sha256").update(JSON.stringify(shown)).digest("hex").slice(0, 32);
}

function existingOf(server: ImportedServer, existing: Record<string, ExistingServer>): "same" | "name" | null {
  // Compared as it would be saved: without a key in the arguments, which is never saved.
  const sameKind = (other: ExistingServer) =>
    server.transport === "stdio"
      ? other.command === server.command &&
        JSON.stringify(other.args ?? []) === JSON.stringify(scanArgs(server.args ?? []).stripped)
      : other.url !== undefined && toInput(server).url === other.url;
  if (Object.values(existing).some(sameKind)) return "same";
  return own(existing, server.name) ? "name" : null;
}

/** The sources as the app is shown them: no secret value in any of it. */
export function viewSources(sources: SourceRead[], existing: Record<string, ExistingServer>): SourceView[] {
  return sources.map((source) => ({
    ...source,
    servers: source.servers.map((server) => ({
      key: server.key,
      name: server.name,
      original: server.original,
      transport: server.transport,
      summary: maskedSummary(server),
      ...(server.scope ? { scope: server.scope } : {}),
      disabled: server.disabled,
      warnings: server.warnings,
      variables: server.variables.map((variable) => ({
        name: variable.name,
        secret: variable.secret,
        reference: variable.reference,
        missing: variable.missing,
        value: variable.secret ? null : variable.value,
      })),
      argSecrets: server.argSecrets,
      risks: risksOf(server),
      fingerprint: fingerprintOf(server),
      existing: existingOf(server, existing),
    })),
  }));
}

// ---------- importing ----------

export type ImportItem = { key: string; name?: string; copySecrets?: boolean; fingerprint?: string };
export type ImportResult =
  | { key: string; ok: true; name: string; leftOut: string[]; enabled: boolean }
  | { key: string; ok: false; error: string };

/**
 * Saves the chosen servers. The files are read again here (the app only names a server by its `key`), and a secret goes along
 * only for an item whose `copySecrets` is true: otherwise the server is saved without it and `leftOut` names what it lacks.
 * `save` is the gateway's own save, which checks the name and the body and keeps secrets out of its errors.
 */
export async function importServers(
  items: ImportItem[],
  context: SourceContext,
  {
    existing,
    save,
  }: {
    existing: Record<string, ExistingServer>;
    save: (name: string, input: Record<string, unknown>) => Promise<unknown>;
  },
): Promise<ImportResult[]> {
  const sources = await readSources(context);
  const byKey = new Map(sources.flatMap((source) => source.servers.map((server) => [server.key, server] as const)));
  const taken = new Set(Object.keys(existing));
  const results: ImportResult[] = [];
  for (const item of items) {
    const server = byKey.get(item.key);
    if (!server) {
      results.push({ key: item.key, ok: false, error: "That server isn't in its file any more. Scan again." });
      continue;
    }
    // What the person saw must be what is imported: a server that changed since the list was drawn is not.
    if (item.fingerprint !== fingerprintOf(server)) {
      results.push({ key: item.key, ok: false, error: "That server changed since you looked. Review it again." });
      continue;
    }
    const wanted = typeof item.name === "string" && item.name ? item.name : server.name;
    if (!SERVER_NAME.test(wanted)) {
      results.push({
        key: item.key,
        ok: false,
        error: "Names use lowercase letters, digits, - and _, and start with a letter.",
      });
      continue;
    }
    const name = freeName(wanted, taken);
    const secrets = item.copySecrets === true ? "copy" : "omit";
    try {
      await save(name, toInput(server, { secrets }));
      taken.add(name);
      results.push({ key: item.key, ok: true, name, leftOut: leftOut(server, secrets), enabled: !server.disabled });
    } catch (error) {
      // The gateway's save words its own errors and never repeats a secret; nothing else is passed on.
      results.push({
        key: item.key,
        ok: false,
        error: error instanceof Error && error.message ? error.message : "Couldn't save it.",
      });
    }
  }
  return results;
}

export const homeOf = () => os.homedir();
