// (#71) The model a routine, a chat or a delegate runs on is Kinbot's to keep where T3 doesn't. Read from T3's
// installed server bundle (nightly 0.1.16, nothing was run against it), T3 does these three things:
//  - a run of a routine bound to a thread (`continue` and `fresh_session`, the bot's chat included) sends its message
//    without a model, so it runs on the thread's model at that moment; the task's own `modelSelection` is used only by a
//    routine that starts a new thread each run (T3 #16833). `schedule_task` has no model field either: a routine a bot
//    makes with it gets the model of the thread that called it.
//  - a chat made from the app has no model of its own to keep: Kinbot sent the main thread's current model (T3 #6508).
//  - `delegate_task` accepts any model the provider advertises, hidden or not; the hidden list only trims T3's pickers
//    and `orchestrator_capabilities` (T3 #15992).
// So Kinbot keeps three records of its own and acts on them where it can:
//  - `routine-models.json` (`<appDir>`): the model and effort a routine was given, per task id. A routine nobody pinned
//    (a bot made it with `schedule_task`) is pinned to what T3 stored when it first showed up.
//  - the pin is applied where T3 uses it: a routine with a conversation of its own (`kinbot-routine:` thread) has that
//    thread's model put back when it drifts, a routine that starts a new thread each run has its task's model put back.
//    A routine that shares the bot's chat can't be held, since the chat's model is the chat's: its drift is reported.
//  - every run of a pinned routine is read back (`status`): the model T3 recorded on the run against the pin.
// And a thread of a bot's project (a delegate's, a chat, a routine's) on a model the bot may not use (provider off,
// unknown, or hidden in T3) is put on the bot's default model, in the shell stream, as the access mode is. A delegate
// that already started its first turn on that model keeps that turn: only what comes next is corrected.
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import {
  modelVerdict,
  parseModelSelection,
  sameModel,
  type ModelPreferences,
  type ModelSelection,
  type ModelVerdict,
  type ProviderLike,
} from "../shared/model.mts";
import { replaceFile } from "./safe-write.mts";

/** The id prefix of a conversation made for one routine (web `lib/routines.ts`). */
export const ROUTINE_THREAD_PREFIX = "kinbot-routine:";
export const MAX_PINS = 5_000;
const MAX_CORRECTIONS = 4;
const OWNER_MS = 5_000;
const ID = /^[\w:%.-]{1,300}$/;

export type Pin = { modelSelection: ModelSelection; pinnedAt: string; by: "app" | "adopted" };
export type Pins = Readonly<Record<string, Pin>>;

/** The pins in a parsed file: only well-formed ones, at most MAX_PINS. */
export function parsePins(raw: unknown): Pins {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, Pin> = {};
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    const { modelSelection, pinnedAt, by } = (value ?? {}) as Record<string, unknown>;
    const selection = parseModelSelection(modelSelection);
    if (!ID.test(id) || !selection || typeof pinnedAt !== "string") continue;
    out[id] = { modelSelection: selection, pinnedAt, by: by === "adopted" ? "adopted" : "app" };
  }
  return Object.fromEntries(Object.entries(out).slice(-MAX_PINS));
}

/** One small JSON file, written whole by one writer at a time, like the chat links. */
export function createPinStore({
  file,
  now = () => new Date().toISOString(),
  onChange = () => {},
}: {
  file: string;
  now?: () => string;
  onChange?: (pins: Pins) => void;
}) {
  let state: Pins | null = null;
  let chain: Promise<unknown> = Promise.resolve();
  const read = async (): Promise<Pins> => {
    if (state) return state;
    try {
      state = parsePins(JSON.parse(await fs.readFile(file, "utf8")));
    } catch {
      state = {}; // a file that can't be read pins nothing: the guard then adopts what T3 holds
    }
    return state;
  };
  const queued = <T,>(job: () => Promise<T>): Promise<T> => {
    const next = chain.then(job);
    chain = next.catch(() => {});
    return next;
  };
  const write = async (next: Pins) => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await replaceFile(file, JSON.stringify(next, null, 2) + "\n");
    state = next;
    onChange(next);
    return next;
  };
  return {
    get: () => queued(read),
    /** The person's choice: it replaces any pin. */
    set: (taskId: string, modelSelection: ModelSelection) =>
      queued(async () => {
        const before = await read();
        const { [taskId]: _old, ...rest } = before;
        return write(parsePins({ ...rest, [taskId]: { modelSelection, pinnedAt: now(), by: "app" } }));
      }),
    /**
     * What T3 holds for a routine nobody pinned. An adopted pin follows the task's stored model (a save made in T3 Code
     * is not Kinbot's to undo); only a pin the person made in the app replaces it.
     */
    adopt: (taskId: string, modelSelection: ModelSelection) =>
      queued(async () => {
        const before = await read();
        const held = before[taskId];
        if (held && (held.by === "app" || sameModel(held.modelSelection, modelSelection))) return before;
        const { [taskId]: _old, ...rest } = before;
        return write(parsePins({ ...rest, [taskId]: { modelSelection, pinnedAt: now(), by: "adopted" } }));
      }),
    remove: (taskId: string) =>
      queued(async () => {
        const before = await read();
        if (!before[taskId]) return before;
        const { [taskId]: _gone, ...rest } = before;
        return write(rest);
      }),
  };
}

type TaskRef = {
  id: string;
  projectId?: string | null;
  threadId?: string | null;
  threadMode?: string | null;
  modelSelection?: unknown;
  lastRunAt?: string | null;
  [key: string]: unknown;
};
type ThreadRef = {
  id: string;
  projectId?: string | null;
  modelSelection?: unknown;
  archivedAt?: string | null;
  updatedAt?: string | null;
  tags?: readonly string[] | null;
  activeRunId?: string | null;
};
/** A bot a project belongs to. An adopted bot's project also holds the person's own T3 conversations, which are never touched. */
export type ProjectOwner = { slug: string; adopted?: boolean; mainThreadId?: string | null };
type ProjectRef = { id: string; defaultModelSelection?: unknown };
type ShellEvent = {
  kind: string;
  snapshot?: { threads?: ThreadRef[]; projects?: ProjectRef[] } | null;
  thread?: ThreadRef | null;
  project?: ProjectRef | null;
  threadId?: string;
};
type RunRef = { id?: string; userMessageId?: string; requestedAt?: string; modelSelection?: unknown };
export type Catalog = { providers: readonly ProviderLike[]; preferences: ModelPreferences };
/** What the last run of a pinned routine ran on, read back from T3's own record of the run. */
export type RunCheck = { at: string; ranOn: ModelSelection | null; pinned: ModelSelection; matches: boolean };

export function createModelGuard({
  pins,
  ownsProject: ownerOf,
  catalog,
  dispatch,
  upsert,
  projection,
  newId = randomUUID,
  log = () => {},
  now = Date.now,
  cooldownMs = 60_000,
  catalogMs = 30_000,
  orgInstances,
}: {
  pins: ReturnType<typeof createPinStore>;
  /** The bot a T3 project belongs to, or null for a project that is not a bot's. */
  ownsProject: (projectId: string) => Promise<ProjectOwner | null>;
  catalog: () => Promise<Catalog>;
  dispatch: (command: object) => Promise<unknown>;
  /** `scheduledTasks.upsert` with the whole task. */
  upsert: (input: object) => Promise<unknown>;
  newId?: () => string;
  projection: (threadId: string) => Promise<{ runs?: RunRef[] | null } | null>;
  log?: (line: string) => void;
  now?: () => number;
  cooldownMs?: number;
  catalogMs?: number;
  /**
   * (#306) The provider instances a bot's organization may run on, of the ones T3 has; null when nothing is limited (one
   * organization). A bot of one organization never runs on another's account.
   */
  orgInstances?: (slug: string, instances: readonly string[]) => ReadonlySet<string> | null;
}) {
  const threads = new Map<string, ThreadRef>();
  const projects = new Map<string, ProjectRef>();
  const tasks = new Map<string, TaskRef>();
  const lastRun = new Map<string, string | null>();
  const corrections = new Map<string, number[]>();
  const checks = new Map<string, RunCheck>();
  const listeners = new Set<() => void>();
  let cached: { at: number; value: Catalog } | null = null;

  // Every task snapshot asks who owns each project: one answer per project is good for a few seconds.
  const owners = new Map<string, { at: number; owner: ProjectOwner | null }>();
  const ownsProject = async (projectId: string): Promise<ProjectOwner | null> => {
    const known = owners.get(projectId);
    if (known && now() - known.at < OWNER_MS) return known.owner;
    const owner = await ownerOf(projectId);
    owners.set(projectId, { at: now(), owner });
    return owner;
  };
  const catalogNow = async (): Promise<Catalog> => {
    if (cached && now() - cached.at < catalogMs) return cached.value;
    const value = await catalog();
    cached = { at: now(), value };
    return value;
  };
  const allowed = async (selection: ModelSelection) => {
    const { providers, preferences } = await catalogNow();
    return modelVerdict(selection, providers, preferences);
  };
  /** The instances the bot's organization may use; null: no limit. */
  const limitOf = async (owner: ProjectOwner | null) => {
    if (!owner || !orgInstances) return null;
    const { providers } = await catalogNow();
    return orgInstances(
      owner.slug,
      providers.map((provider) => provider.instanceId),
    );
  };
  /** `allowed`, and on one of the instances of the bot's organization. */
  const allowedFor = async (owner: ProjectOwner | null, selection: ModelSelection): Promise<ModelVerdict> => {
    const verdict = await allowed(selection);
    if (!verdict.ok) return verdict;
    const limit = await limitOf(owner);
    return limit && !limit.has(selection.instanceId) ? { ok: false, reason: "provider-other-org" } : verdict;
  };
  /** A model of the organization's own accounts, for a thread whose model and default are both someone else's. */
  const orgModel = async (owner: ProjectOwner): Promise<ModelSelection | null> => {
    const limit = await limitOf(owner);
    if (!limit) return null;
    const { providers, preferences } = await catalogNow();
    for (const provider of providers) {
      if (!limit.has(provider.instanceId) || provider.enabled === false) continue;
      const models = (provider.models ?? []).toSorted((a, b) => Number(!!b.isDefault) - Number(!!a.isDefault));
      const pick = models.find(
        (model) => modelVerdict({ instanceId: provider.instanceId, model: model.slug }, providers, preferences).ok,
      );
      if (pick) return { instanceId: provider.instanceId, model: pick.slug };
    }
    return null;
  };
  const defaultOf = (projectId: string | null | undefined) =>
    parseModelSelection(projects.get(projectId ?? "")?.defaultModelSelection);
  const changed = () => listeners.forEach((listener) => listener());

  /**
   * Sets a thread's model. A thread that keeps coming back to another model (something else is writing it) is corrected
   * at most `MAX_CORRECTIONS` times inside the window, so the two never fight in a loop.
   */
  async function correct(thread: ThreadRef, to: ModelSelection, why: string) {
    const recent = (corrections.get(thread.id) ?? []).filter((at) => now() - at < cooldownMs);
    if (recent.length >= MAX_CORRECTIONS) return void corrections.set(thread.id, recent);
    corrections.set(thread.id, [...recent, now()]);
    log(`model: ${thread.id} put on ${to.instanceId}/${to.model} (${why})`);
    await dispatch({ type: "thread.model-selection.set", threadId: thread.id, modelSelection: to });
  }

  async function checkThread(thread: ThreadRef) {
    if (!thread.id || !thread.projectId || thread.archivedAt) return;
    const current = parseModelSelection(thread.modelSelection);
    const owner = current ? await ownsProject(thread.projectId) : null;
    if (!current || !owner) return;
    const routineThread = thread.id.startsWith(ROUTINE_THREAD_PREFIX);
    const ours =
      !owner.adopted || routineThread || thread.id === owner.mainThreadId || !!thread.tags?.includes("kinbot:chat");
    if (!ours) return;
    // A routine's own conversation (anything but the bot's main chat) runs on its model: the routine's pin is that model.
    const task =
      thread.id === owner.mainThreadId
        ? undefined
        : [...tasks.values()].find((candidate) => candidate.threadId === thread.id);
    const pin = task ? (await pins.get())[task.id] : undefined;
    if (pin?.by === "app" && (await allowedFor(owner, pin.modelSelection)).ok) {
      if (!sameModel(current, pin.modelSelection)) await correct(thread, pin.modelSelection, "its routine's pin");
      return;
    }
    const verdict = await allowedFor(owner, current);
    if (verdict.ok) return;
    const projectDefault = defaultOf(thread.projectId);
    const fallback =
      projectDefault && (await allowedFor(owner, projectDefault)).ok
        ? projectDefault
        : verdict.reason === "provider-other-org"
          ? await orgModel(owner)
          : null;
    if (!fallback) {
      log(
        `model: ${thread.id} runs on ${current.model}, which the bot may not use (${verdict.reason}), and has no default to move to`,
      );
      // (#306) Another organization's account is never used: with nothing of its own to move to, the run stops.
      if (verdict.reason === "provider-other-org" && thread.activeRunId)
        await dispatch({ type: "run.interrupt", threadId: thread.id, runId: thread.activeRunId });
      return;
    }
    await correct(thread, fallback, verdict.reason);
  }

  /** The model T3 recorded on the routine's newest run, found by the id T3 gives a routine's message. */
  async function readRun(task: TaskRef): Promise<RunRef | null> {
    const candidates = task.threadId
      ? [task.threadId]
      : [...threads.values()]
          .filter((thread) => thread.projectId === task.projectId)
          .toSorted((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""))
          .slice(0, 5)
          .map((thread) => thread.id);
    const prefix = `scheduled-task-message:${task.id}:`;
    let found: RunRef | null = null;
    for (const id of candidates) {
      const runs = ((await projection(id).catch(() => null))?.runs ?? []).filter((run) =>
        run.userMessageId?.startsWith(prefix),
      );
      const newest = runs.toSorted((a, b) => (a.requestedAt ?? "").localeCompare(b.requestedAt ?? "")).at(-1);
      if (newest && (!found || (newest.requestedAt ?? "") > (found.requestedAt ?? ""))) found = newest;
      if (found && task.threadId) break;
    }
    return found;
  }

  async function verifyRun(task: TaskRef, pin: Pin) {
    const run = await readRun(task);
    if (!run) return;
    const ranOn = parseModelSelection(run.modelSelection);
    const matches = !!ranOn && sameModel(ranOn, pin.modelSelection);
    checks.set(task.id, {
      at: run.requestedAt ?? new Date(now()).toISOString(),
      ranOn,
      pinned: pin.modelSelection,
      matches,
    });
    if (!matches)
      log(
        `model: routine ${task.id} ran on ${ranOn ? `${ranOn.instanceId}/${ranOn.model}` : "an unknown model"}, pinned ${pin.modelSelection.model}`,
      );
    changed();
  }

  async function checkTask(task: TaskRef) {
    const owner = task.projectId ? await ownsProject(task.projectId) : null;
    if (!task.projectId || !owner) return;
    const stored = parseModelSelection(task.modelSelection);
    let pin = (await pins.get())[task.id];
    if (stored && (!pin || pin.by === "adopted")) pin = (await pins.adopt(task.id, stored))[task.id];
    if (!pin) return;
    // A new-thread routine launches on its task's model: keep that on the pin. A bound one ignores it, so only its thread matters.
    if (
      pin.by === "app" &&
      !task.threadId &&
      !sameModel(stored, pin.modelSelection) &&
      (await allowedFor(owner, pin.modelSelection)).ok
    ) {
      log(`model: routine ${task.id} put on ${pin.modelSelection.instanceId}/${pin.modelSelection.model}`);
      // The fields the app's own save sends, nothing T3 only reads (its run times, counts and webhook URL).
      await upsert({
        id: task.id,
        requireExisting: true,
        commandId: newId(),
        title: task.title,
        prompt: task.prompt,
        enabled: task.enabled,
        schedule: task.schedule,
        projectId: task.projectId,
        threadId: task.threadId,
        ...(task.threadMode ? { threadMode: task.threadMode } : {}),
        workspaceStrategy: task.workspaceStrategy,
        modelSelection: pin.modelSelection,
        runtimeMode: task.runtimeMode,
        interactionMode: task.interactionMode,
        createdBy: task.createdBy,
        creationSource: task.creationSource,
      });
    }
    const own = task.threadId && task.threadId !== owner.mainThreadId ? threads.get(task.threadId) : undefined;
    if (own) await checkThread(own);
    const before = lastRun.get(task.id);
    lastRun.set(task.id, task.lastRunAt ?? null);
    if (before !== undefined && task.lastRunAt && task.lastRunAt !== before) await verifyRun(task, pin);
  }

  const ownerOfProject = async (projectId: string | null | undefined) =>
    projectId ? await ownsProject(projectId).catch(() => null) : null;
  const defaultModel = async (projectId: string | null | undefined): Promise<ModelSelection | null> => {
    const model = defaultOf(projectId);
    if (!model) return null;
    const owner = await ownerOfProject(projectId);
    return (await allowedFor(owner, model).catch(() => ({ ok: true as const }))).ok ? model : null;
  };
  const swallow = (what: string) => (error: unknown) =>
    log(`model: ${what} failed: ${(error as Error)?.message ?? error}`);
  return {
    /** A snapshot of T3's scheduled tasks (`scheduledTasks.subscribe`). */
    async noticeTasks(snapshot: readonly TaskRef[]) {
      const live = new Set(snapshot.map((task) => task.id));
      for (const id of tasks.keys()) if (!live.has(id)) tasks.delete(id);
      for (const task of snapshot) tasks.set(task.id, task);
      for (const task of snapshot) await checkTask(task).catch(swallow(`routine ${task.id}`));
    },
    /** Every event of T3's shell stream (`orchestration.subscribeShell`): threads, and the projects' default models. */
    noticeShell(event: ShellEvent) {
      if (event.kind === "thread.removed" && event.threadId) return void threads.delete(event.threadId);
      if (event.kind === "snapshot") {
        projects.clear();
        for (const project of event.snapshot?.projects ?? []) projects.set(project.id, project);
      } else if (event.project?.id)
        projects.set(event.project.id, { ...projects.get(event.project.id), ...event.project });
      const updated = event.kind === "snapshot" ? (event.snapshot?.threads ?? []) : event.thread ? [event.thread] : [];
      for (const thread of updated) {
        const before = threads.get(thread.id);
        threads.set(thread.id, thread);
        // A snapshot is every thread there is: only a change, or one never seen, is looked at.
        if (before && JSON.stringify(before.modelSelection) === JSON.stringify(thread.modelSelection)) continue;
        void checkThread(thread).catch(swallow(`thread ${thread.id}`));
      }
    },
    /** The bot's default model, only when the bot may use it. */
    defaultModel,
    /**
     * The model a new chat of the bot starts on: the bot's default, with its effort. A model the caller asks for is
     * used only when the bot has no default and the model is one it may use; anything else is left to T3's project default.
     */
    async chatModel(projectId: string | null | undefined, requested: unknown): Promise<ModelSelection | null> {
      const fallback = await defaultModel(projectId);
      if (fallback) return fallback;
      const asked = parseModelSelection(requested);
      const owner = await ownerOfProject(projectId);
      if (asked && (await allowedFor(owner, asked).catch(() => ({ ok: true as const }))).ok) return asked;
      // (#306) Left to T3's project default only when that can't be another organization's account.
      return owner && (await limitOf(owner).catch(() => null)) ? await orgModel(owner).catch(() => null) : null;
    },
    verdict: allowed,
    /** (#306) `verdict`, for a routine: also on its bot's organization's accounts. A routine not seen yet is checked as `verdict`. */
    async routineVerdict(taskId: string, selection: ModelSelection): Promise<ModelVerdict> {
      const projectId = tasks.get(taskId)?.projectId;
      return allowedFor(await ownerOfProject(projectId), selection);
    },
    /** What each pinned routine's last run ran on. */
    status: (): Readonly<Record<string, RunCheck>> => Object.fromEntries(checks),
    /** Checks one routine again (its pin just changed). */
    async recheck(taskId: string) {
      const task = tasks.get(taskId);
      if (task) await checkTask(task).catch(swallow(`routine ${taskId}`));
    },
    onChange: (listener: () => void) => (listeners.add(listener), () => listeners.delete(listener)),
    forgetRun: (taskId: string) => void (checks.delete(taskId), lastRun.delete(taskId)),
  };
}
export type ModelGuard = ReturnType<typeof createModelGuard>;

const ROUTE = /^\/api\/routine-models(?:\/([^/]+))?$/;

export function createRoutineModelRoutes({
  pins,
  guard,
  send,
  readBody,
  requireJson,
  checkOrigin,
}: {
  pins: ReturnType<typeof createPinStore>;
  guard: ModelGuard;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
}) {
  const noStore = { "cache-control": "no-store" };
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      const match = ROUTE.exec(url.pathname);
      if (!match) return false;
      if (req.method === "GET" && !match[1]) {
        const all = await pins.get();
        const body = {
          pins: Object.fromEntries(Object.entries(all).map(([id, pin]) => [id, pin.modelSelection])),
          runs: guard.status(),
        };
        return (send(res, 200, body, noStore), true);
      }
      if ((req.method !== "PUT" && req.method !== "DELETE") || !match[1]) return false;
      if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
      const taskId = decodeURIComponent(match[1]);
      if (!ID.test(taskId))
        return (send(res, 400, { error: "task must be a routine id", code: "bad-routine-model" }, noStore), true);
      if (req.method === "DELETE") {
        guard.forgetRun(taskId);
        await pins.remove(taskId);
        return (send(res, 200, { ok: true }, noStore), true);
      }
      requireJson(req);
      const selection = parseModelSelection((await readBody(req, 4 << 10))?.modelSelection);
      if (!selection)
        return (
          send(res, 400, { error: "modelSelection needs a provider and a model", code: "bad-routine-model" }, noStore),
          true
        );
      const verdict = await guard.routineVerdict(taskId, selection).catch(() => ({ ok: true as const }));
      if (!verdict.ok) {
        return (
          send(
            res,
            422,
            { error: "That model isn't one this bot may use.", code: "model-not-allowed", reason: verdict.reason },
            noStore,
          ),
          true
        );
      }
      await pins.set(taskId, selection);
      void guard.recheck(taskId);
      return (send(res, 200, { ok: true, modelSelection: selection }, noStore), true);
    },
  };
}
