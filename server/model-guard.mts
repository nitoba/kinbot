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
import { tr } from "./owner-language.mts";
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
    /**
     * (#423) The pin while a reserve model stands in: an adopted one (or none) becomes the owner's, so the model it left is
     * what every later version puts back too. True when `release` has to give it back.
     */
    hold: (taskId: string, modelSelection: ModelSelection) =>
      queued(async () => {
        const before = await read();
        if (before[taskId]?.by === "app") return false;
        await write(parsePins({ ...before, [taskId]: { modelSelection, pinnedAt: now(), by: "app" } }));
        return true;
      }),
    /** Undoes `hold`, unless the person gave the routine another model meanwhile. */
    release: (taskId: string, modelSelection: ModelSelection) =>
      queued(async () => {
        const before = await read();
        const held = before[taskId];
        if (!held || !sameModel(held.modelSelection, modelSelection)) return before;
        return write(parsePins({ ...before, [taskId]: { ...held, by: "adopted" } }));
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
/** (#423) The reserve model something is on for now, and the model it left. */
export type StandIn = { on: ModelSelection; from: ModelSelection };
/** What the last run of a pinned routine ran on, read back from T3's own record of the run. */
export type RunCheck = { at: string; ranOn: ModelSelection | null; pinned: ModelSelection; matches: boolean };

/** (#306) The refusal for a bot whose organization has no AI account it may run on. */
const noAccount = () =>
  Object.assign(new Error(tr("org.ai.none")), {
    status: 409,
    code: "org-no-account",
  });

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
  orgsLimited = () => false,
  standIn = async () => null,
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
  /** (#306) Whether there are two organizations or more, so a bot's accounts are limited (no catalog needed to say so). */
  orgsLimited?: () => boolean;
  /** (#423) The reserve model a conversation or a routine is on for now (reserve.mts): it isn't drift while the bot may use it. */
  standIn?: (id: { threadId: string } | { taskId: string }) => Promise<StandIn | null>;
}) {
  const threads = new Map<string, ThreadRef>();
  const projects = new Map<string, ProjectRef>();
  const tasks = new Map<string, TaskRef>();
  const lastRun = new Map<string, string | null>();
  const corrections = new Map<string, number[]>();
  /** The correction of a thread T3 hasn't answered yet. */
  const correcting = new Map<string, { to: ModelSelection; done: Promise<void> }>();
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
  /** Whether the bot's accounts are limited to its organization's: with one organization, never. */
  const limited = (owner: ProjectOwner | null) => !!owner && !!orgInstances && orgsLimited();
  /** The instances the bot's organization may use; null: no limit. Rejects when limited and T3's catalog can't be read. */
  const limitOf = async (owner: ProjectOwner | null) => {
    if (!owner || !orgInstances) return null;
    if (!orgsLimited()) return null;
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
    // T3's tasks and threads come on two streams, and each asks for the same correction before T3 has answered the first. Sent
    // again they would use up the cap, and the next real change would stay.
    const sending = correcting.get(thread.id);
    if (sending && sameModel(sending.to, to)) return sending.done;
    const recent = (corrections.get(thread.id) ?? []).filter((at) => now() - at < cooldownMs);
    // (#306) Another organization's account is corrected every time: the cap only keeps two settings from fighting.
    if (recent.length >= MAX_CORRECTIONS && why !== "provider-other-org")
      return void corrections.set(thread.id, recent);
    corrections.set(thread.id, [...recent, now()]);
    log(`model: ${thread.id} put on ${to.instanceId}/${to.model} (${why})`);
    const done = dispatch({ type: "thread.model-selection.set", threadId: thread.id, modelSelection: to }).then(() => {
      // What T3 took is what the thread is on, also before its event comes: a change back is a change then, even when T3 tells
      // the two as one.
      const known = threads.get(thread.id);
      if (known === thread) threads.set(thread.id, { ...known, modelSelection: to });
    });
    const mine = { to, done };
    correcting.set(thread.id, mine);
    try {
      await done;
    } finally {
      if (correcting.get(thread.id) === mine) correcting.delete(thread.id);
    }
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
    const reserve = await standIn({ threadId: thread.id });
    const away = reserve && sameModel(current, reserve.on) ? reserve : null;
    if (away && (await allowedFor(owner, current)).ok) return;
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
      away && (await allowedFor(owner, away.from)).ok
        ? away.from // (#423) its reserve isn't one it may use any more: the model it left, not the bot's usual one
        : projectDefault && (await allowedFor(owner, projectDefault)).ok
          ? projectDefault
          : verdict.reason === "provider-other-org"
            ? await orgModel(owner)
            : null;
    // (#306) Another organization's account is never used: a turn already running on it stops, whether or not there is
    // an account of the bot's own to move the thread to (T3's per-project switch refuses the next one before it starts).
    if (verdict.reason === "provider-other-org" && thread.activeRunId) {
      log(`model: ${thread.id} ran on ${current.instanceId}, another organization's account: its turn is stopped`);
      await dispatch({ type: "run.interrupt", threadId: thread.id, runId: thread.activeRunId });
    }
    if (!fallback) {
      log(
        `model: ${thread.id} runs on ${current.model}, which the bot may not use (${verdict.reason}), and has no default to move to`,
      );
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
    const reserve = await standIn(task.threadId ? { threadId: task.threadId } : { taskId: task.id });
    const matches = !!ranOn && (sameModel(ranOn, pin.modelSelection) || sameModel(ranOn, reserve?.on ?? null));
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

  /** Saves a routine with another model: the fields the app's own save sends, nothing T3 only reads (its run times, counts and webhook URL). */
  const storeModel = (task: TaskRef, modelSelection: ModelSelection) =>
    upsert({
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
      modelSelection,
      runtimeMode: task.runtimeMode,
      interactionMode: task.interactionMode,
      createdBy: task.createdBy,
      creationSource: task.creationSource,
    });

  async function checkTask(task: TaskRef) {
    const owner = task.projectId ? await ownsProject(task.projectId) : null;
    if (!task.projectId || !owner) return;
    const stored = parseModelSelection(task.modelSelection);
    let pin = (await pins.get())[task.id];
    if (stored && (!pin || pin.by === "adopted")) pin = (await pins.adopt(task.id, stored))[task.id];
    if (!pin) return;
    // (#306) A task stored on another organization's account is put on one of the bot's own (its pin when that is one),
    // so a routine that starts a new thread each run never launches there; with none, T3's per-project switch refuses it.
    const onReserve = !!stored && sameModel(stored, (await standIn({ taskId: task.id }))?.on ?? null);
    let target: ModelSelection | null =
      pin.by === "app" && !task.threadId && !onReserve && !sameModel(stored, pin.modelSelection)
        ? pin.modelSelection
        : null;
    const storedVerdict = stored && limited(owner) ? await allowedFor(owner, stored) : null;
    if (stored && storedVerdict && !storedVerdict.ok && storedVerdict.reason === "provider-other-org") {
      target = (await allowedFor(owner, pin.modelSelection)).ok ? pin.modelSelection : await orgModel(owner);
      if (!target)
        log(`model: routine ${task.id} is on another organization's account and its bot has none of its own`);
    }
    // A new-thread routine launches on its task's model: keep that on the pin. A bound one ignores it, so only its thread matters.
    if (target && !sameModel(stored, target) && (await allowedFor(owner, target)).ok) {
      log(`model: routine ${task.id} put on ${target.instanceId}/${target.model}`);
      await storeModel(task, target);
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
    // (#306) A catalog that can't be read lets the default through only where nothing is limited.
    const unread = { ok: !limited(owner) };
    return (await allowedFor(owner, model).catch(() => unread)).ok ? model : null;
  };
  /**
   * (#306) The model a launch for the bot (its first conversation, a routine, a failover) uses: `proposed` when the bot
   * may run on it, else a model of its organization's accounts. Throws `org-no-account` when it has none, or when T3's
   * catalog can't be read while accounts are limited. With one organization, always `proposed`.
   */
  const launchFor = async (owner: ProjectOwner, proposed: unknown): Promise<unknown> => {
    if (!limited(owner)) return proposed;
    const asked = parseModelSelection(proposed);
    let limit: ReadonlySet<string> | null;
    try {
      limit = await limitOf(owner);
    } catch {
      throw noAccount();
    }
    if (!limit) return proposed;
    if (asked && (await allowedFor(owner, asked)).ok) return proposed;
    const pick = await orgModel(owner).catch(() => null);
    if (!pick) throw noAccount();
    return pick;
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
        // A snapshot is every thread there is: only a change, or one never seen, is looked at. (#306) A turn that starts is
        // a change too: a thread kept on another organization's account must not run a turn there.
        const startedRun =
          !!orgInstances && orgsLimited() && !!thread.activeRunId && thread.activeRunId !== before?.activeRunId;
        if (before && !startedRun && JSON.stringify(before.modelSelection) === JSON.stringify(thread.modelSelection))
          continue;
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
      if (!limited(owner)) {
        if (asked && (await allowedFor(owner, asked).catch(() => ({ ok: true as const }))).ok) return asked;
        return null;
      }
      // (#306) With accounts limited, a new chat starts on one of its organization's, or not at all: never on the model
      // the page asked for, or T3's project default, when either is another organization's (or can't be checked).
      return (await launchFor(owner!, asked)) as ModelSelection;
    },
    /** (#306) `launchFor` the bot that owns `projectId`; `proposed` as is for a project that is no bot's. */
    async launchModel(projectId: string | null | undefined, proposed: unknown): Promise<unknown> {
      const owner = await ownerOfProject(projectId);
      return owner ? launchFor(owner, proposed) : proposed;
    },
    /** (#306) `launchFor` a bot by its slug, for a launch before its project exists or is known here. */
    launchModelOf: (slug: string, proposed: unknown) => launchFor({ slug }, proposed),
    /**
     * (#306) Every thread and routine seen is checked again: what an organization may use, or which organization a bot is
     * in, changed. A thread is moved off (and its running turn stopped) as when it changes.
     */
    async recheckAll() {
      owners.clear();
      for (const task of tasks.values()) await checkTask(task).catch(swallow(`routine ${task.id}`));
      for (const thread of threads.values()) await checkThread(thread).catch(swallow(`thread ${thread.id}`));
    },
    verdict: allowed,
    /** `verdict` for one bot: also on its organization's accounts. */
    verdictFor: (slug: string, selection: ModelSelection) => allowedFor({ slug }, selection),
    /** (#423) Stores a model on a routine. Fails when T3 has no such routine. */
    async setTaskModel(taskId: string, modelSelection: ModelSelection) {
      const task = tasks.get(taskId);
      if (!task) throw new Error("no such routine");
      await storeModel(task, modelSelection);
    },
    /** (#306) `verdict`, for a routine: also on its bot's organization's accounts. A routine not seen yet is checked as `verdict`. */
    async routineVerdict(taskId: string, selection: ModelSelection): Promise<ModelVerdict> {
      const projectId = tasks.get(taskId)?.projectId;
      // (#306) A routine not seen yet has no known bot: with accounts limited it is refused, never let through.
      if (!projectId && orgInstances && orgsLimited()) return { ok: false, reason: "provider-other-org" };
      const owner = await ownerOfProject(projectId);
      if (!limited(owner)) return allowedFor(owner, selection);
      return allowedFor(owner, selection).catch((): ModelVerdict => ({ ok: false, reason: "provider-other-org" }));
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
