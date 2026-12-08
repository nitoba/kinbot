// fork: reading an MCP server the way other tools write it (issue #82, part 2). The same code runs in the gateway (which reads
// Claude Code's, Claude Desktop's, Cursor's and Codex's own config files) and in the app (which reads a snippet pasted from a
// README), so a server means one thing wherever it came from. Nothing here reads a file or calls a server.
//   - `normalizeEntry` takes one server as JSON (`{ command, args, env }` or `{ url, headers }`) and says what it is;
//   - `normalizeMap` takes a whole `mcpServers` object;
//   - `parsePaste` takes pasted text, which may be JSON with comments, a bare map or one server, and says what it understood;
//   - `toInput` makes the body the gateway's `/api/mcp/servers/:name` takes, with secrets only when the caller says so.

/** A name T3 accepts for a server (`settings.mcpServers` keys). */
export const SERVER_NAME = /^[a-z][a-z0-9_-]{0,47}$/;
const RESERVED = new Set(["t3-code", "t3-code-direct"]);

/** Names that mean "a credential": the same rule the editor uses to tick "Secret" for a variable. */
const CREDENTIAL = /auth|token|key|secret|passw|cookie|bearer/i;
/** A value that holds a credential whatever its name: a password in a URL, a token's well-known prefix, a long random string. */
const SECRET_VALUE =
  /:\/\/[^/\s:@]+:[^/\s@]+@|^(sk-|ghp_|gho_|ghu_|github_pat_|xox[abprs]-|AKIA|AIza|ya29\.|BSA|glpat-|pat-)/;
const looksRandom = (value: string) =>
  value.length >= 24 && /^[A-Za-z0-9_\-+/=.]+$/.test(value) && /[A-Za-z]/.test(value) && /\d/.test(value);
/** `${VAR}`, `${env:VAR}`, `$VAR`: the value is where to find it, not the value. */
const REFERENCE = /\$\{[^}]+\}|^\$[A-Za-z_][A-Za-z0-9_]*$/;
/** What a README puts where the person's own value goes. */
const PLACEHOLDER = /^(<[^>]+>|your[-_ ].*|.*[-_ ]here|x{3,}|\*{3,}|todo|changeme|replace[-_ ].*)$/i;

export type ImportedVariable = {
  name: string;
  value: string;
  /** Looks like a credential: it goes to T3's secret store, only when the person agrees. */
  secret: boolean;
  /** The value names an environment variable (`${VAR}`) instead of holding the value. */
  reference: boolean;
  /** The value is empty or a README's placeholder: the person has to give one. */
  missing: boolean;
};

export type ImportedServer = {
  /** A name T3 accepts, made from `original`. */
  name: string;
  original: string;
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  url?: string;
  /** Environment variables (stdio) or headers (http). */
  variables: ImportedVariable[];
  /** The tool turned it off in its own config. */
  disabled: boolean;
  warnings: string[];
};

export type Skipped = { name: string; reason: string };
export type Normalized = { servers: ImportedServer[]; skipped: Skipped[] };

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/** A T3 name from whatever the tool called the server ("Brave Search" → "brave-search"). */
export function nameFor(original: string): string {
  let name = original
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 48)
    .replace(/[-_]+$/, "");
  if (!name) name = "server";
  if (!/^[a-z]/.test(name)) name = `mcp-${name}`.slice(0, 48);
  return RESERVED.has(name) ? `${name}-2` : name;
}

/** `base`, or `base-2`, `base-3`… for the first name that is free. */
export function freeName(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;
  for (let n = 2; n < 1000; n++) {
    const candidate = `${base.slice(0, 44)}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base.slice(0, 40)}-${Date.now() % 100000}`;
}

function variable(name: string, raw: unknown): ImportedVariable {
  const value = typeof raw === "string" ? raw : typeof raw === "number" || typeof raw === "boolean" ? String(raw) : "";
  const reference = REFERENCE.test(value);
  const missing = !reference && (value.trim() === "" || PLACEHOLDER.test(value.trim()));
  // A header such as `Authorization: Bearer ${TOKEN}` names a credential but holds none.
  const secret = !reference && !missing && (CREDENTIAL.test(name) || SECRET_VALUE.test(value) || looksRandom(value));
  return { name, value, secret: secret || (!reference && CREDENTIAL.test(name)), reference, missing };
}

function variablesOf(source: unknown, what: string, warnings: string[]): ImportedVariable[] {
  if (source === undefined || source === null) return [];
  if (!record(source)) {
    warnings.push(`${what} should be name and value pairs; ignored.`);
    return [];
  }
  return Object.entries(source)
    .filter(([name]) => name.trim() !== "")
    .map(([name, value]) => variable(name.trim(), value));
}

/** The command line split on spaces, for a README that wrote `"command": "npx -y pkg"`. Quotes keep words together. */
function splitCommand(line: string): string[] {
  const words: string[] = [];
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (let found = pattern.exec(line); found; found = pattern.exec(line)) words.push(found[1] ?? found[2] ?? found[3]!);
  return words;
}

/** One server as JSON, in any of the shapes the tools use; a skipped one says why in plain words. */
export function normalizeEntry(original: string, entry: unknown): ImportedServer | Skipped {
  const name = nameFor(original);
  if (!record(entry))
    return { name: original, reason: "It isn't a server: expected an object with a command or a URL." };
  const type = text(entry.type).toLowerCase();
  if (["sdk", "ws", "websocket"].includes(type))
    return {
      name: original,
      reason: `${type === "sdk" ? "An in-app (SDK) server" : "A WebSocket server"} can't run from Kinbot.`,
    };
  const warnings: string[] = [];
  const command = text(entry.command);
  const url = text(entry.url) || text(entry.httpUrl) || text(entry.serverUrl);
  const disabled = entry.disabled === true || entry.enabled === false;
  if (command && url) return { name: original, reason: "It has both a command and a URL: pick one." };
  if (command) {
    let program = command;
    let args: string[] = [];
    if (Array.isArray(entry.args)) {
      if (entry.args.some((arg) => typeof arg !== "string" && typeof arg !== "number"))
        return { name: original, reason: "Its arguments should be a list of text." };
      args = entry.args.map(String);
    }
    // OpenCode writes the whole command line as one array; other tools sometimes as one string.
    if (!entry.args && /\s/.test(command)) {
      const words = splitCommand(command);
      program = words[0] ?? command;
      args = words.slice(1);
      warnings.push("The command had spaces: Kinbot split it into a program and its arguments.");
    }
    return {
      name,
      original,
      transport: "stdio",
      command: program,
      args,
      variables: variablesOf(entry.env ?? entry.environment, "Its environment", warnings),
      disabled,
      warnings,
    };
  }
  if (url) {
    if (!/^https?:\/\/\S+$/i.test(url))
      return { name: original, reason: "Its URL must start with http:// or https://." };
    if (type === "sse")
      warnings.push(
        "It is an SSE server. Kinbot saves it as a URL server; if it doesn't connect, look for its /mcp address.",
      );
    return {
      name,
      original,
      transport: "http",
      url,
      variables: variablesOf(entry.headers, "Its headers", warnings),
      disabled,
      warnings,
    };
  }
  return { name: original, reason: "It has neither a command nor a URL." };
}

const isServer = (value: ImportedServer | Skipped): value is ImportedServer => "transport" in value;

/** A whole `mcpServers` object. Two entries that come to the same name get `-2`, `-3`. */
export function normalizeMap(map: unknown): Normalized {
  const servers: ImportedServer[] = [];
  const skipped: Skipped[] = [];
  const taken = new Set<string>();
  if (!record(map)) return { servers, skipped };
  for (const [original, entry] of Object.entries(map)) {
    const result = normalizeEntry(original, entry);
    if (!isServer(result)) {
      skipped.push(result);
      continue;
    }
    const name = freeName(result.name, taken);
    taken.add(name);
    servers.push(
      name === result.name
        ? result
        : { ...result, name, warnings: [...result.warnings, `Renamed to ${name}: that name was taken.`] },
    );
  }
  return { servers, skipped };
}

// ---------- pasted text ----------

/** JSON with comments and trailing commas (what READMEs and config files hold) as plain JSON, leaving strings alone. */
export function stripJsonc(source: string): string {
  let out = "";
  let inString = false;
  for (let i = 0; i < source.length; i++) {
    const char = source[i]!;
    if (inString) {
      out += char;
      if (char === "\\") out += source[++i] ?? "";
      else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
      out += char;
    } else if (char === "/" && source[i + 1] === "/") {
      while (i < source.length && source[i] !== "\n") i++;
      out += "\n";
    } else if (char === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      i = end < 0 ? source.length : end + 1;
    } else out += char;
  }
  return out.replace(/,(\s*[}\]])/g, "$1");
}

export type ParsedPaste =
  ({ ok: true; shape: "mcpServers" | "servers" | "map" | "single" } & Normalized) | { ok: false; error: string };

function lineOf(source: string, error: unknown): number | null {
  const found = /position (\d+)/.exec(String((error as Error)?.message ?? ""));
  return found ? source.slice(0, Number(found[1])).split("\n").length : null;
}

/**
 * What a person pasted: a Claude Desktop style `{ "mcpServers": {…} }`, VS Code's `{ "servers": {…} }`, a bare map of servers, one
 * server, or the fragment a README shows without the outer braces. Errors say what to look at, never a parser's own words.
 */
export function parsePaste(input: string): ParsedPaste {
  const source = input.trim();
  if (!source) return { ok: false, error: "Paste the snippet first." };
  let value: unknown;
  const attempts = [source, `{${source}}`];
  let failure: unknown;
  for (const attempt of attempts) {
    try {
      value = JSON.parse(stripJsonc(attempt));
      break;
    } catch (error) {
      failure ??= error;
    }
  }
  if (value === undefined) {
    const line = lineOf(stripJsonc(source), failure);
    return {
      ok: false,
      error: `That isn't valid JSON${line ? ` (around line ${line})` : ""}. Check for a missing comma, quote or bracket.`,
    };
  }
  if (!record(value)) return { ok: false, error: "Expected a JSON object with an mcpServers list." };
  const inner = record(value.mcp) && record(value.mcp.servers) ? value.mcp.servers : undefined;
  for (const [shape, map] of [
    ["mcpServers", value.mcpServers],
    ["servers", value.servers ?? inner],
  ] as const) {
    if (record(map)) return finish(shape, normalizeMap(map));
    if (map !== undefined) return { ok: false, error: `"${shape}" should be an object of servers, one per name.` };
  }
  if (value.command !== undefined || value.url !== undefined || value.httpUrl !== undefined) {
    const single = normalizeEntry(text(value.name) || "server", value);
    if (!isServer(single)) return { ok: false, error: single.reason };
    return {
      ok: true,
      shape: "single",
      servers: [{ ...single, warnings: [...single.warnings, "No name in it: pick one."] }],
      skipped: [],
    };
  }
  const entries = Object.values(value);
  if (
    entries.length > 0 &&
    entries.every(
      (entry) =>
        record(entry) && (entry.command !== undefined || entry.url !== undefined || entry.httpUrl !== undefined),
    )
  )
    return finish("map", normalizeMap(value));
  return {
    ok: false,
    error: 'No servers in it. Paste the part with "mcpServers", or a server with a command or a URL.',
  };
}

function finish(shape: "mcpServers" | "servers" | "map", result: Normalized): ParsedPaste {
  if (result.servers.length === 0)
    return {
      ok: false,
      error: result.skipped[0] ? `${result.skipped[0].name}: ${result.skipped[0].reason}` : "The list is empty.",
    };
  return { ok: true, shape, ...result };
}

// ---------- what the gateway saves ----------

export type SecretMode = "copy" | "omit";

/**
 * The body `PUT /api/mcp/servers/:name` takes. A secret goes only with `secrets: "copy"` (the person agreed, one server at a
 * time); otherwise its variable is left out, so the server is saved without it and says so. A placeholder or an empty value is
 * always left out. `overrides` are values the person typed for a missing one.
 */
export function toInput(
  server: ImportedServer,
  {
    secrets = "omit",
    overrides = {},
    enabled,
  }: { secrets?: SecretMode; overrides?: Record<string, string>; enabled?: boolean } = {},
) {
  const values: Record<string, string | { secret: string }> = {};
  for (const entry of server.variables) {
    const typed = overrides[entry.name];
    const value = typed !== undefined ? typed : entry.value;
    const secret = typed !== undefined ? CREDENTIAL.test(entry.name) && !REFERENCE.test(typed) : entry.secret;
    if (value.trim() === "" || (typed === undefined && entry.missing)) continue;
    if (secret) {
      if (secrets === "copy" || typed !== undefined) values[entry.name] = { secret: value };
    } else values[entry.name] = value;
  }
  const on = enabled ?? !server.disabled;
  return server.transport === "stdio"
    ? { enabled: on, command: server.command!, args: server.args ?? [], env: values }
    : { enabled: on, url: server.url!, headers: values };
}

/** The variables a server would be saved without: secrets the person didn't copy, and values a README left as a placeholder. */
export function leftOut(server: ImportedServer, secrets: SecretMode, overrides: Record<string, string> = {}): string[] {
  return server.variables
    .filter(
      (entry) =>
        overrides[entry.name] === undefined &&
        (entry.missing || (entry.secret && secrets === "omit" && entry.value.trim() !== "")),
    )
    .map((entry) => entry.name);
}
