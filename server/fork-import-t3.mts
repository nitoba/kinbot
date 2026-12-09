// What `kinbot import-threebot` does about T3 Code (fork-import-threebot.mts).
//
// T3 names every bot's project by the folder it was made in (`~/.threebot/bots/<bot>`), and its threads may name a worktree
// path and a Claude program (the isolation wrapper) the same way. When the folder is renamed to `~/.kinbot` those names would
// point at nothing, and the gateway would make a new project for every bot, leaving its chats behind. They are rewritten here,
// through T3's own API (`projects.mutate`, `orchestration.dispatchCommand`, `server.updateSettings`); T3's database is never
// opened for writing. Each change is read back; what T3 didn't take is reported as a manual step.
//
// Backup: T3 has no export command (looked for; `t3 --help` lists none), so its state database is copied with SQLite's own
// consistent copy (`VACUUM INTO`) from a read-only connection. That is safe while T3 runs and never writes to T3's files.
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, statfsSync, statSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { claudeInstances, upsert, withBinaryPath } from "./fork-isolation-control.mts";
import { isInside, movedPath } from "./fork-import-home.mts";

export type T3Project = {
  id: string;
  title?: string;
  workspaceRoot?: string;
  archivedAt?: string | null;
  deletedAt?: string | null;
};
export type T3Thread = { id: string; worktreePath?: string | null };

/** What the importer needs of T3. The real one speaks T3's websocket API; a test hands in a fake. */
export interface T3Port {
  projects(): Promise<T3Project[]>;
  threads(): Promise<T3Thread[]>;
  setProjectRoot(projectId: string, workspaceRoot: string): Promise<void>;
  setWorktreePath(threadId: string, worktreePath: string): Promise<void>;
  claudeBinaries(): Promise<{ id: string; binaryPath: string | null }[]>;
  setClaudeBinary(id: string, binaryPath: string): Promise<void>;
  close(): void;
}

export type T3Change =
  | { kind: "project"; id: string; from: string; to: string }
  | { kind: "thread"; id: string; from: string; to: string }
  | { kind: "claude"; id: string; from: string; to: string };

export type T3Manual = {
  kind: T3Change["kind"];
  id: string;
  title?: string;
  path: string;
  wanted: string;
  why: string;
};

export type Repointed = { changes: T3Change[]; manual: T3Manual[] };

type RpcClient = {
  call: (tag: string, payload: object, options?: { timeoutMs?: number }) => Promise<any>;
  stream: (
    tag: string,
    payload: unknown,
    onItem: (item: any) => void,
  ) => { done: Promise<unknown>; cancel: () => void };
  close: () => void;
};

type ShellSnapshot = { projects?: T3Project[]; threads?: T3Thread[]; archivedThreads?: T3Thread[] };

/**
 * T3's shell as it is now: the first `snapshot` item of `orchestration.subscribeShell`, then the stream is cancelled. (There is no
 * `getShellSnapshot` RPC in T3 Code: checked against the method list and schemas in the installed app.asar.) Sent with no options, the
 * snapshot is complete: it leaves out idle subagents and older settled threads only when asked to (`omitIdleSubagents`,
 * `omitOlderSettled`), and it carries the archived threads as `archivedThreads`.
 */
function liveShell(client: RpcClient, timeoutMs: number): Promise<ShellSnapshot> {
  let stream: ReturnType<RpcClient["stream"]> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return new Promise<ShellSnapshot>((resolve, reject) => {
    timer = setTimeout(() => reject(new Error("T3 Code didn't send its shell snapshot in time.")), timeoutMs);
    stream = client.stream("orchestration.subscribeShell", {}, (item) => {
      if (item?.kind === "snapshot" && item.snapshot) resolve(item.snapshot as ShellSnapshot);
    });
    stream.done.then(() => reject(new Error("T3 Code ended the shell stream before its snapshot.")), reject);
  }).finally(() => {
    clearTimeout(timer);
    try {
      stream?.cancel();
    } catch {
      /* already over */
    }
  });
}

const distinct = <T extends { id: string }>(rows: T[]): T[] => {
  const seen = new Set<string>();
  return rows.filter((row) => row?.id && !seen.has(row.id) && seen.add(row.id));
};

/** The port over a connected T3 client. */
export function t3PortFromClient(client: RpcClient, timeoutMs = 15_000): T3Port {
  const call = (tag: string, payload: object = {}) => client.call(tag, payload, { timeoutMs });
  return {
    async projects() {
      const live = (await liveShell(client, timeoutMs)).projects ?? [];
      const archived = (await call("orchestration.getArchivedShellSnapshot")).projects ?? [];
      return distinct([...live, ...archived]);
    },
    async threads() {
      const shell = await liveShell(client, timeoutMs);
      const archived = (await call("orchestration.getArchivedShellSnapshot")).threads ?? [];
      return distinct([...(shell.threads ?? []), ...(shell.archivedThreads ?? []), ...archived]);
    },
    async setProjectRoot(projectId, workspaceRoot) {
      await call("projects.mutate", { type: "project.update", commandId: randomUUID(), projectId, workspaceRoot });
    },
    async setWorktreePath(threadId, worktreePath) {
      await call("orchestration.dispatchCommand", {
        type: "thread.metadata.update",
        commandId: randomUUID(),
        threadId,
        worktreePath,
      });
    },
    async claudeBinaries() {
      const found = await claudeInstances(client, timeoutMs);
      return Object.entries(found).map(([id, instance]) => ({
        id,
        binaryPath: (instance?.config?.binaryPath as string | undefined) ?? null,
      }));
    },
    async setClaudeBinary(id, binaryPath) {
      const found = await claudeInstances(client, timeoutMs);
      await upsert(client, id, withBinaryPath(found[id], binaryPath), timeoutMs);
    },
    close: () => client.close(),
  };
}

const live = (project: T3Project) => !project.deletedAt;

/** Every path T3 stores that is inside `oldHome`, with where it goes. */
async function stale(port: T3Port, oldHome: string, newHome: string, claudeRequired: boolean) {
  const projects = (await port.projects()).filter(
    (project) => live(project) && project.workspaceRoot && isInside(oldHome, project.workspaceRoot),
  );
  const threads = (await port.threads()).filter(
    (thread) => thread.worktreePath && isInside(oldHome, thread.worktreePath),
  );
  // T3's Claude instances matter only while bots are isolated (the wrapper's path is stored there); otherwise a T3 that won't list them is not a reason to stop.
  const claude = (await claudeBinariesOf(port, claudeRequired)).filter(
    (entry) => entry.binaryPath && isInside(oldHome, entry.binaryPath),
  );
  return {
    projects: projects.map((project) => ({ project, to: movedPath(project.workspaceRoot!, oldHome, newHome) })),
    threads: threads.map((thread) => ({ thread, to: movedPath(thread.worktreePath!, oldHome, newHome) })),
    claude: claude.map((entry) => ({ entry, to: movedPath(entry.binaryPath!, oldHome, newHome) })),
  };
}

const claudeBinariesOf = async (port: T3Port, required: boolean) => {
  try {
    return await port.claudeBinaries();
  } catch (error) {
    if (required) throw error;
    return [];
  }
};

/** How many things T3 holds under `oldHome`: what the plan says it will change. */
export async function countT3(port: T3Port, oldHome: string, newHome: string, { claudeRequired = false } = {}) {
  const found = await stale(port, oldHome, newHome, claudeRequired);
  return { projects: found.projects.length, threads: found.threads.length, claude: found.claude.length };
}

/**
 * Rewrites each project's workspace root, each thread's worktree path and each Claude program path that names `oldHome` so it names
 * `newHome`, then reads T3 again: a change T3 didn't keep (it refused the field, or ignored it) is in `manual`, never reported as done.
 */
export async function repointT3(
  port: T3Port,
  oldHome: string,
  newHome: string,
  { claudeRequired = false }: { claudeRequired?: boolean } = {},
): Promise<Repointed> {
  const found = await stale(port, oldHome, newHome, claudeRequired);
  const refused = new Map<string, string>();
  const attempt = async (key: string, action: () => Promise<void>) => {
    try {
      await action();
    } catch (error) {
      refused.set(key, error instanceof Error ? error.message : String(error));
    }
  };
  for (const { project, to } of found.projects)
    await attempt(`project:${project.id}`, () => port.setProjectRoot(project.id, to));
  for (const { thread, to } of found.threads)
    await attempt(`thread:${thread.id}`, () => port.setWorktreePath(thread.id, to));
  for (const { entry, to } of found.claude)
    await attempt(`claude:${entry.id}`, () => port.setClaudeBinary(entry.id, to));

  const projectsNow = new Map((await port.projects()).map((project) => [project.id, project]));
  const threadsNow = new Map((await port.threads()).map((thread) => [thread.id, thread]));
  const claudeNow = new Map((await claudeBinariesOf(port, claudeRequired)).map((entry) => [entry.id, entry]));
  const changes: T3Change[] = [];
  const manual: T3Manual[] = [];
  const settle = (
    kind: T3Change["kind"],
    id: string,
    from: string,
    to: string,
    now: string | null | undefined,
    title?: string,
  ) => {
    if (now === to) changes.push({ kind, id, from, to });
    else
      manual.push({
        kind,
        id,
        ...(title ? { title } : {}),
        path: from,
        wanted: to,
        why: refused.get(`${kind}:${id}`) ?? "T3 accepted the request but still has the old path",
      });
  };
  for (const { project, to } of found.projects)
    settle(
      "project",
      project.id,
      project.workspaceRoot!,
      to,
      projectsNow.get(project.id)?.workspaceRoot,
      project.title,
    );
  for (const { thread, to } of found.threads)
    settle("thread", thread.id, thread.worktreePath!, to, threadsNow.get(thread.id)?.worktreePath);
  for (const { entry, to } of found.claude)
    settle("claude", entry.id, entry.binaryPath!, to, claudeNow.get(entry.id)?.binaryPath);
  return { changes, manual };
}

/**
 * The reverse of `repointT3`, for a failed import: each change put back, then read back like the forward ones. Returns what T3 wouldn't
 * take back (it refused, or accepted and kept the new path).
 */
export async function undoRepointT3(port: T3Port, changes: T3Change[]): Promise<T3Change[]> {
  const failed = new Set<T3Change>();
  for (const change of changes) {
    try {
      if (change.kind === "project") await port.setProjectRoot(change.id, change.from);
      else if (change.kind === "thread") await port.setWorktreePath(change.id, change.from);
      else await port.setClaudeBinary(change.id, change.from);
    } catch {
      failed.add(change);
    }
  }
  if (changes.length) {
    const projects = new Map((await port.projects()).map((project) => [project.id, project.workspaceRoot]));
    const threads = new Map((await port.threads()).map((thread) => [thread.id, thread.worktreePath]));
    const claude = new Map((await claudeBinariesOf(port, false)).map((entry) => [entry.id, entry.binaryPath]));
    for (const change of changes) {
      const now =
        change.kind === "project"
          ? projects.get(change.id)
          : change.kind === "thread"
            ? threads.get(change.id)
            : claude.get(change.id);
      if (now !== change.from) failed.add(change);
    }
  }
  return [...failed];
}

/** What to do by hand for what T3 didn't take. */
export function manualSteps(manual: T3Manual[], oldHome: string, newHome: string): string[] {
  if (!manual.length) return [];
  return [
    `T3 Code didn't take ${manual.length} new path(s), so those still name ${oldHome}, which no longer exists. In T3 Code, point each one at its new place:`,
    ...manual.map(
      (item) =>
        `  ${item.kind === "project" ? `project ${item.title ?? item.id}` : item.kind === "thread" ? `thread ${item.id} (worktree)` : `Claude instance ${item.id} (binary path)`}: ${item.path} -> ${item.wanted}  (${item.why})`,
    ),
    `Until then ${newHome}'s bots get a new project in T3 and their old chats stay under the old one.`,
  ];
}

// ---------- the backup ----------

/** T3's state databases in `dir`: `state*.sqlite`, the biggest the chats. */
export function t3StateFiles(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((name) => /^state.*\.sqlite$/.test(name))
      .map((name) => path.join(dir, name));
  } catch {
    return [];
  }
}

/** The free bytes on the disk that holds `dir`, or null when the system doesn't say. */
export function freeBytes(dir: string): number | null {
  try {
    let at = dir;
    while (!statSyncOrNull(at) && path.dirname(at) !== at) at = path.dirname(at);
    const info = statfsSync(at);
    return Number(info.bavail) * Number(info.bsize);
  } catch {
    return null;
  }
}
const statSyncOrNull = (file: string) => {
  try {
    return statSync(file);
  } catch {
    return null;
  }
};

/** A consistent copy of a SQLite database, written to `target` (which must not exist), from a connection that can't write. */
export function copyDatabase(file: string, target: string, { readOnly = true }: { readOnly?: boolean } = {}): void {
  mkdirSync(path.dirname(target), { recursive: true });
  const db = new DatabaseSync(file, { readOnly });
  try {
    db.exec("PRAGMA busy_timeout = 10000");
    db.prepare("VACUUM INTO ?").run(target);
  } finally {
    db.close();
  }
  const check = new DatabaseSync(target, { readOnly: true });
  try {
    const got = String((check.prepare("PRAGMA quick_check").get() as Record<string, unknown>).quick_check);
    if (got !== "ok") throw new Error(`The copy of ${file} didn't pass SQLite's check (${got}).`);
  } finally {
    check.close();
  }
}
