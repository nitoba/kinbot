// which bots have a Claude Code session running OUTSIDE the isolation sandbox, read from the process table.
// A session that started while isolation was off (or before the wrapper was updated) keeps running as the user with the
// files open: it can read the new vault key and tokens the moment "Replace the keys a bot could have copied" writes them.
// A session the wrapper started has `bwrap` above it. Linux only (`/proc`); elsewhere nothing is listed, and isolation isn't
// available there either. Nothing is stopped: a thread that is working right now finishes its turn.
import { promises as fs } from "node:fs";
import path from "node:path";

export type BotRoot = { slug: string; name: string; root: string };
export type UnsandboxedBot = { slug: string; name: string; pids: number[] };

const MAX_DEPTH = 16;

type Proc = { uid: number; ppid: number; name: string };

async function procOf(procRoot: string, pid: number): Promise<Proc | null> {
  try {
    const status = await fs.readFile(path.join(procRoot, String(pid), "status"), "utf8");
    const field = (key: string) => new RegExp(`^${key}:\\s*(.*)$`, "m").exec(status)?.[1]?.trim() ?? "";
    return { uid: Number(field("Uid").split(/\s+/)[0]), ppid: Number(field("PPid")), name: field("Name") };
  } catch {
    return null; // it ended while the table was read
  }
}

const inside = (root: string, file: string) => {
  const relative = path.relative(root, file);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
};

export async function unsandboxedSessions({
  procRoot = "/proc",
  uid = process.getuid?.(),
  claude,
  bots,
}: {
  procRoot?: string;
  /** The user's id: only their processes count. */
  uid?: number;
  /** The `claude` programs the wrappers run (a session may also be named just `claude`). */
  claude: string[];
  bots: BotRoot[];
}): Promise<UnsandboxedBot[]> {
  const entries = await fs.readdir(procRoot).catch(() => [] as string[]);
  const found = new Map<string, UnsandboxedBot>();
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    const pid = Number(entry);
    const proc = await procOf(procRoot, pid);
    if (!proc || (uid !== undefined && proc.uid !== uid)) continue;
    const cmdline = (await fs.readFile(path.join(procRoot, entry, "cmdline"), "utf8").catch(() => "")).split("\0");
    const exe = await fs.readlink(path.join(procRoot, entry, "exe")).catch(() => "");
    const isClaude =
      claude.includes(exe) ||
      path.basename(cmdline[0] ?? "") === "claude" ||
      (/^(node|bun)$/.test(path.basename(cmdline[0] ?? "")) && path.basename(cmdline[1] ?? "") === "claude");
    if (!isClaude) continue;
    const cwd = await fs.readlink(path.join(procRoot, entry, "cwd")).catch(() => "");
    const bot = bots.find((candidate) => cwd && inside(candidate.root, cwd));
    if (!bot) continue; // the user's own Claude Code, not a bot's session
    let sandboxed = false;
    for (let at = proc.ppid, depth = 0; at > 1 && depth < MAX_DEPTH; depth++) {
      const parent = await procOf(procRoot, at);
      if (!parent) break;
      if (parent.name === "bwrap") {
        sandboxed = true;
        break;
      }
      at = parent.ppid;
    }
    if (sandboxed) continue;
    const entryFor = found.get(bot.slug) ?? { slug: bot.slug, name: bot.name, pids: [] };
    entryFor.pids.push(pid);
    found.set(bot.slug, entryFor);
  }
  return [...found.values()].toSorted((a, b) => a.name.localeCompare(b.name));
}
