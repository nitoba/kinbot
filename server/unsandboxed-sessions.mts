// (#165) which bots have an agent session (Claude Code, Codex, OpenCode, Kiro ...) running OUTSIDE the isolation sandbox, read from
// the process table. A session that started while isolation was off (or before the wrapper was updated) keeps running as the
// user with the files open: it can read the new vault key and tokens the moment "Replace the keys a bot could have copied"
// writes them. A session the wrapper started has the wrapper's own `bwrap` as an ancestor. Only Linux has `/proc`; elsewhere
// nothing is listed, and isolation isn't available there either. Nothing is stopped: a thread that is working right now
// finishes its turn.
//
// What is read, in this order, so a table of hundreds of processes costs a few small reads: the process's `comm` (its name);
// only for a name an agent can have, its `status`, then `exe`, `cmdline` and `cwd`.
import { promises as fs } from "node:fs";
import path from "node:path";

/** A bot's folder, or one of its git worktrees (several rows can name one bot). */
export type BotRoot = { slug: string; name: string; root: string };

export type AgentSession = {
  slug: string;
  name: string;
  /** "claude", "codex", ... */
  program: string;
  pid: number;
  cwd: string;
  /**
   * Started by the owner, not by T3 Code: no T3 process above it (a terminal, say). Closing it is the owner's; a bot's chat
   * thread restarts nothing here.
   */
  own: boolean;
};

/** The agent programs a bot can run on, by the name they go by. Provider drivers: claudeAgent, codex, cursor, opencode, kiro, antigravity. */
export const AGENT_PROGRAMS = ["claude", "codex", "opencode", "kiro", "cursor-agent", "antigravity"] as const;
const ALIASES: Record<string, string> = {
  "claude-code": "claude",
  "opencode-ai": "opencode",
  "kiro-cli": "kiro",
  "codex-cli": "codex",
};
const normal = (name: string) => ALIASES[name] ?? name;
const KNOWN = new Set<string>([...AGENT_PROGRAMS, ...Object.keys(ALIASES)]);
/** A name that can be an agent: its own, an interpreter running it, or a versioned binary (`2.1.3`, which is what a release is called). */
const maybeAgent = (comm: string) => KNOWN.has(comm) || /^(node|bun|deno|python3?|\d+\.\d+(\.\d+)?)$/.test(comm);

const MAX_DEPTH = 16;
/** The wrapper's bwrap and the process it makes for the namespace are the two above a session; a few more, never the whole chain. */
const SANDBOX_DEPTH = 4;

const ARG_PROGRAM =
  /(?:^|\/)(?:@anthropic-ai\/)?(claude-code|claude|@openai\/codex|codex|opencode-ai|opencode|kiro-cli|kiro|cursor-agent|antigravity)(?:\/|\.m?js$|$)/;

type Proc = { uid: number; ppid: number; name: string; exe: string };

const unDeleted = (file: string) => file.replace(/ \(deleted\)$/, "");

async function procOf(procRoot: string, pid: number, cache: Map<number, Proc | null>): Promise<Proc | null> {
  if (cache.has(pid)) return cache.get(pid)!;
  let proc: Proc | null = null;
  try {
    const status = await fs.readFile(path.join(procRoot, String(pid), "status"), "utf8");
    const field = (key: string) => new RegExp(`^${key}:\\s*(.*)$`, "m").exec(status)?.[1]?.trim() ?? "";
    const exe = unDeleted(await fs.readlink(path.join(procRoot, String(pid), "exe")).catch(() => ""));
    proc = { uid: Number(field("Uid").split(/\s+/)[0]), ppid: Number(field("PPid")), name: field("Name"), exe };
  } catch {
    proc = null; // it ended while the table was read
  }
  cache.set(pid, proc);
  return proc;
}

const inside = (root: string, file: string) => {
  const relative = path.relative(root, file);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
};

/** Which agent a process is, from what it runs (`exe`), how it was started (`argv`), and the install paths we know. */
export function programOf({
  exe,
  argv,
  known,
}: {
  exe: string;
  argv: string[];
  known: Record<string, string>;
}): string | null {
  const real = unDeleted(exe);
  for (const [program, installed] of Object.entries(known)) if (installed && real === installed) return normal(program);
  const named = (value: string) => {
    const base = path.basename(value);
    return KNOWN.has(base) ? normal(base) : null;
  };
  const byExe = named(real);
  if (byExe) return byExe;
  // A versioned release (`.../claude/versions/2.1.3`) is named by its folder, not by the file.
  const folder =
    /(?:^|\/)(claude|codex|opencode|kiro|kiro-cli|cursor-agent|antigravity)\/(?:versions|releases|bin)\//.exec(
      real,
    )?.[1];
  if (folder) return normal(folder);
  const byArgv0 = named(argv[0] ?? "");
  if (byArgv0) return byArgv0;
  // An interpreter running the agent's script: node .../@anthropic-ai/claude-code/cli.js
  if (/^(node|bun|deno|python3?)$/.test(path.basename(argv[0] ?? "")) || /(?:^|\/)(node|bun|deno)$/.test(real)) {
    for (const arg of argv.slice(1, 4)) {
      const found = ARG_PROGRAM.exec(arg)?.[1];
      if (found) return normal(found.replace(/^@openai\//, ""));
    }
  }
  return null;
}

export async function unsandboxedSessions({
  procRoot = "/proc",
  uid = process.getuid?.(),
  known = {},
  bwrap = [],
  t3 = /^t3(code)?$/i,
  bots,
}: {
  procRoot?: string;
  /** The user's id: only their processes count. */
  uid?: number;
  /** The programs the wrappers run and the installs configured, by program name: `{ claude: "/home/me/.local/share/claude/versions/2.1.3" }`. */
  known?: Record<string, string>;
  /** The bwrap the wrapper runs (from the wrapper itself), resolved. A parent called `bwrap` that is another program (Flatpak's) doesn't count. */
  bwrap?: string[];
  /** What T3 Code's processes are called. */
  t3?: RegExp;
  bots: BotRoot[];
}): Promise<AgentSession[]> {
  const entries = await fs.readdir(procRoot).catch(() => [] as string[]);
  const cache = new Map<number, Proc | null>();
  const found: AgentSession[] = [];
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    const pid = Number(entry);
    const comm = (await fs.readFile(path.join(procRoot, entry, "comm"), "utf8").catch(() => "")).trim();
    if (!comm || !maybeAgent(comm)) continue;
    const proc = await procOf(procRoot, pid, cache);
    if (!proc || (uid !== undefined && proc.uid !== uid)) continue;
    const argv = (await fs.readFile(path.join(procRoot, entry, "cmdline"), "utf8").catch(() => "")).split("\0");
    const program = programOf({ exe: proc.exe, argv, known });
    if (!program) continue;
    const cwd = await fs.readlink(path.join(procRoot, entry, "cwd")).catch(() => "");
    const bot = bots.find((candidate) => cwd && inside(candidate.root, cwd));
    if (!bot) continue; // the user's own agent somewhere else, not a bot's session
    let sandboxed = false;
    let viaT3 = false;
    let at = proc.ppid;
    for (let depth = 0; at > 1 && depth < MAX_DEPTH; depth++) {
      const parent = await procOf(procRoot, at, cache);
      if (!parent) break;
      if (
        depth < SANDBOX_DEPTH &&
        parent.name === "bwrap" &&
        (!bwrap.length || bwrap.some((binary) => binary === parent.exe))
      )
        sandboxed = true;
      if (t3.test(parent.name) || t3.test(path.basename(parent.exe))) viaT3 = true;
      at = parent.ppid;
    }
    if (sandboxed) continue;
    found.push({ slug: bot.slug, name: bot.name, program, pid, cwd, own: !viaT3 });
  }
  return found.toSorted((a, b) => a.name.localeCompare(b.name) || a.pid - b.pid);
}
