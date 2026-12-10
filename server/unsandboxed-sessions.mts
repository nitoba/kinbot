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

/** Programs a person types in: an agent under one was started by hand (a terminal, T3's own included), or by another agent's command. */
const SHELLS = /^(ba|z|fi|da|k|tc|c)?sh$|^(nu|tmux.*|screen|xonsh|elvish|pwsh)$/;
const THREAD_VARIABLE = "T3CODE_THREAD_ID";

/** (#160) An agent session T3 Code started, and what the kernel says of how. */
export type T3Session = {
  pid: number;
  program: string;
  cwd: string;
  /**
   * The T3 thread it answers, from the environment T3 gave it. Null when T3 gave none (a program that answers several threads).
   * In the sandbox it is bubblewrap's, like the folder: what runs inside is the bot's, which could name another bot's thread.
   */
  threadId: string | null;
  /** What Kinbot's wrapper said it started with (`SETUP_MARK`); "" for a wrapper from before that; null outside the sandbox. */
  setup: string | null;
};

/**
 * (#160) The mark on Kinbot's bubblewrap, or null when this process isn't it. Only the one outside every namespace counts: the
 * process bubblewrap leaves inside is in the bot's reach, and so is anything a sandboxed bot starts.
 */
async function wrapperMark(
  procRoot: string,
  pid: number,
  proc: Proc,
  bwrap: string[],
  mark: string,
): Promise<string | null> {
  if (proc.name !== "bwrap" || (bwrap.length && !bwrap.includes(proc.exe))) return null;
  const status = await fs.readFile(path.join(procRoot, String(pid), "status"), "utf8").catch(() => "");
  if ((/^NSpid:\s*(.*)$/m.exec(status)?.[1]?.trim().split(/\s+/).length ?? 1) > 1) return null;
  const argv = (await fs.readFile(path.join(procRoot, String(pid), "cmdline"), "utf8").catch(() => "")).split("\0");
  let isolated = false;
  let setup = "";
  for (let at = 1; at < argv.length && argv[at] !== "--"; at++) {
    if (argv[at] !== "--setenv") continue;
    if (argv[at + 1] === "KINBOT_ISOLATED") isolated = true;
    if (argv[at + 1] === mark) setup = argv[at + 2] ?? "";
    at += 2;
  }
  return isolated ? setup : null;
}

/**
 * (#160) Every agent session T3 Code has running. Throws when the process table can't be read, or shows no T3 Code (one on another
 * computer, in a container, under another user): none seen is then not none running.
 */
export async function t3Sessions({
  procRoot = "/proc",
  uid = process.getuid?.(),
  known = {},
  bwrap = [],
  mark,
  t3 = /^t3(code)?$/i,
}: {
  procRoot?: string;
  uid?: number;
  known?: Record<string, string>;
  bwrap?: string[];
  /** The variable the wrapper's mark is in. */
  mark: string;
  t3?: RegExp;
}): Promise<T3Session[]> {
  const cache = new Map<number, Proc | null>();
  const read = (pid: number, file: string) =>
    fs.readFile(path.join(procRoot, String(pid), file), "utf8").catch(() => "");
  const agentOf = async (pid: number, proc: Proc) =>
    maybeAgent(proc.name) ? programOf({ exe: proc.exe, argv: (await read(pid, "cmdline")).split("\0"), known }) : null;
  const threadOf = async (pid: number) =>
    (await read(pid, "environ"))
      .split("\0")
      .find((pair) => pair.startsWith(`${THREAD_VARIABLE}=`))
      ?.slice(THREAD_VARIABLE.length + 1) || null;
  const isT3 = async (pid: number, proc: Proc) =>
    t3.test(proc.name) ||
    t3.test(path.basename(proc.exe)) ||
    (await read(pid, "cmdline"))
      .split("\0")
      .slice(0, 2)
      .some((arg) => /(?:^|\/)t3(?:code)?(?:\/|$)/i.test(arg)); // `node .../node_modules/t3/dist/bin.mjs`
  const found: T3Session[] = [];
  let sawT3 = false;
  for (const entry of await fs.readdir(procRoot)) {
    if (!/^\d+$/.test(entry)) continue;
    const pid = Number(entry);
    const proc = await procOf(procRoot, pid, cache);
    if (!proc || (uid !== undefined && proc.uid !== uid)) continue;
    sawT3 ||= await isT3(pid, proc);
    const program = await agentOf(pid, proc);
    if (!program) continue;
    let setup: string | null = null;
    let by = pid; // Whose word the thread and the folder are: Kinbot's bubblewrap's when it is in the sandbox
    let started = false;
    let byHand = false;
    // To the very top, also past T3: one found under Kinbot's bubblewrap is a program a bot gave that name, and the real one is above.
    for (let at = proc.ppid; at > 1;) {
      const above = await procOf(procRoot, at, cache);
      if (!above) {
        started = false; // it ended while the table was read: what is above it can't be told
        break;
      }
      const wrapper: string | null = setup === null ? await wrapperMark(procRoot, at, above, bwrap, mark) : null;
      if (wrapper !== null) {
        setup = wrapper;
        by = at;
        started = false;
      } else if (await isT3(at, above)) started ||= !byHand;
      // One a person or another agent started: what it runs under is not T3's session.
      else if (!started && (SHELLS.test(above.name) || (await agentOf(at, above)))) byHand = true;
      at = above.ppid;
    }
    if (!started) continue;
    const cwd = await fs.readlink(path.join(procRoot, String(by), "cwd")).catch(() => "");
    found.push({ pid, program, cwd, threadId: await threadOf(by), setup });
  }
  if (!sawT3) throw new Error("no T3 Code process in the process table");
  return found;
}
