// Whose a T3 thread is, for the tools an isolated bot reaches through the gateway (`t3-tools-rules.mts`). Read from T3's own shell,
// which no bot writes: a bot's project is the one in its folder. Never its `bot.json`, the bot's to edit (since #241 nothing trusts it).
import path from "node:path";
import type { T3ToolContext } from "./t3-tools-rules.mts";

type Thread = {
  id: string;
  projectId?: string | null;
  lineage?: { parentThreadId?: string | null; relationshipToParent?: string | null; sideChat?: boolean } | null;
  modelSelection?: unknown;
};
type Project = {
  id: string;
  workspaceRoot?: string;
  archivedAt?: string | null;
  repositoryIdentity?: { canonicalKey?: string } | null;
};
export type ToolsBot = { slug: string; workspaceRoot: string; mainThreadId: string | null; adopted?: boolean };
type Routine = { id?: string; projectId?: string | null };
type Known = { threads: Map<string, Thread>; projects: Project[] };

/** What was read from T3 is believed this long, and something that isn't in it makes one new read at most this often. */
const FRESH_MS = 30_000;
const AGAIN_MS = 1_000;

/** A helper's thread id as T3 keeps it, when it was written without its `%3A`: T3 takes both. */
const TASK = "thread:delegated-task:";
function encodedTask(id: string): string {
  if (!id.startsWith(TASK) || id.includes("%")) return id;
  return TASK + encodeURIComponent(id.slice(TASK.length));
}

const within = (root: string, dir: string) => dir === root || dir.startsWith(root + path.sep);

export function createT3Ownership({
  bots,
  shell,
  routines,
  instances,
  resolve = (dir) => dir,
  now = Date.now,
}: {
  bots: () => Promise<ToolsBot[]>;
  /** Every project and thread T3 has, subagents too. The archived threads come apart. */
  shell: () => Promise<{ threads?: Thread[]; archivedThreads?: Thread[]; projects?: Project[] }>;
  routines: () => Promise<Routine[]>;
  /** The Claude instances in the sandbox. */
  instances: () => readonly string[];
  /** A folder with its links resolved, as the wrapper gives a session's. */
  resolve?: (dir: string) => string;
  now?: () => number;
}) {
  let known: Known = { threads: new Map(), projects: [] };
  let readAt = -Infinity;
  let reading: Promise<void> | undefined;
  const read = () =>
    (reading ??= shell()
      .then(({ threads = [], archivedThreads = [], projects = [] }) => {
        known = { threads: new Map([...archivedThreads, ...threads].map((thread) => [thread.id, thread])), projects };
        readAt = now(); // only then: after a read that failed, what isn't known isn't missing, and is asked again
      })
      .finally(() => {
        reading = undefined;
      }));
  /** `find` in what T3 has, read again when that is old or the answer isn't there. */
  async function look<T>(find: () => T | undefined): Promise<T | undefined> {
    if (reading || now() - readAt > (find() === undefined ? AGAIN_MS : FRESH_MS)) await read();
    return find();
  }
  const thread = (id: string) => look(() => known.threads.get(id) ?? known.threads.get(encodedTask(id)));
  const projectOf = async (bot: ToolsBot): Promise<Project | undefined> => {
    const folder = resolve(bot.workspaceRoot);
    return look(() =>
      known.projects.find(
        ({ workspaceRoot, archivedAt }) => workspaceRoot && !archivedAt && resolve(workspaceRoot) === folder,
      ),
    );
  };

  /** A thread and those it was started from, up to the first; empty when one of them isn't there. */
  async function chain(id: string): Promise<Thread[]> {
    const found: Thread[] = [];
    for (let next: string | null | undefined = id; next;) {
      const at: Thread | undefined = await thread(next);
      if (!at || found.includes(at)) return [];
      found.push(at);
      next = at.lineage?.parentThreadId;
    }
    return found;
  }

  async function ownsThread(projectId: string | null, id: string): Promise<boolean> {
    const seen = new Set<string>();
    if (!projectId) return false;
    for (let next: string | null | undefined = id; next && !seen.has(next);) {
      seen.add(next);
      const at: Thread | undefined = await thread(next);
      if (!at) return false;
      if (at.projectId === projectId) return true;
      next = at.lineage?.parentThreadId;
    }
    return false;
  }

  async function sendTo(bot: ToolsBot, projectId: string | null, id: string): ReturnType<T3ToolContext["sendTo"]> {
    const own = await ownsThread(projectId, id);
    const at = await thread(id);
    if (!own) {
      const others = (await bots()).filter((one) => one.slug !== bot.slug && !one.adopted && one.mainThreadId === id);
      // Which conversation is its main one is Kinbot's own record (bot-homes.mts). T3 has to agree that it is in its project.
      const theirs = await Promise.all(others.map(async (one) => at && (await projectOf(one))?.id === at.projectId));
      if (!theirs.some(Boolean))
        return {
          refused:
            "While Kinbot isolates bots, you can write only in your own threads and to another bot's main conversation.",
        };
    }
    const runs = (at?.modelSelection as { instanceId?: unknown } | null | undefined)?.instanceId;
    if (typeof runs !== "string" || !instances().includes(runs))
      return {
        refused:
          "That conversation doesn't run in Kinbot's sandbox, so you can't write to it while Kinbot isolates bots.",
      };
    return own ? "own" : "bot";
  }

  return {
    chain,
    /** The bot a session is: the one whose folder it starts in, else (a worktree) the one whose project its thread is in. */
    async botOf(cwd: string, threadId: string): Promise<ToolsBot | null> {
      const own = (await bots()).filter((bot) => !bot.adopted); // A project's sessions are the owner's too: left as they are
      const named = own.find((bot) => within(resolve(bot.workspaceRoot), cwd));
      if (named || !threadId) return named ?? null;
      const projectId = (await thread(threadId).catch(() => undefined))?.projectId;
      for (const bot of own) if (projectId && (await projectOf(bot))?.id === projectId) return bot;
      return null;
    },
    async context(bot: ToolsBot, page: T3ToolContext["page"]): Promise<T3ToolContext> {
      const project = await projectOf(bot);
      const projectId = project?.id ?? null;
      return {
        projectId,
        repository: project?.repositoryIdentity?.canonicalKey ?? null,
        ownsThread: (id) => ownsThread(projectId, id),
        sendTo: (id) => sendTo(bot, projectId, id),
        ownsRoutine: async (id) =>
          projectId !== null && (await routines()).some((one) => one.id === id && one.projectId === projectId),
        instances: instances(),
        page,
      };
    },
  };
}
export type T3Ownership = ReturnType<typeof createT3Ownership>;
