import { fmt, getLocale, t } from "./i18n.ts";
import type { MessageKey } from "../../../shared/i18n/index.mts";
import { environmentT3, uuid } from "./t3";
import { tagTask } from "./remoteTasks";
import { pinRoutineModel } from "./kinbot/routineModels";
import { useApp } from "../store";
import type { Bot, ModelSelection, ProjectShell, ScheduledTask, ThreadShell } from "./types";
import {
  RUN_STATES,
  type AwakeWhy,
  type DotState,
  type RunMeta,
} from "../../../shared/routine-run-state.mts"; // The five states
const STATES = new Set<string>([...RUN_STATES, "running", "skipped"]);

export type WorkspaceStrategy =
  | { type: "root"; branch?: string }
  | { type: "existing_worktree"; worktreePath: string; branch?: string }
  | { type: "worktree"; baseRef: string; branch?: string; startFromOrigin?: boolean };
export type WebhookFilter =
  | { path: string; op: "exists" }
  | { path: string; op: "equals" | "notEquals" | "startsWith"; value: string }
  | { path: string; op: "in"; value: string[] };
export type WebhookSchedule = {
  type: "webhook";
  signature: { header: string; encoding: "hex" | "base64"; prefix: string; secret?: string } | null;
  maxDeliveryAgeMinutes?: number | null;
  dedupe?: { replayKey?: string; coalesceKey?: string; coalesceWindowSeconds?: number };
  filters?: WebhookFilter[];
};
export type RoutineSchedule = Exclude<ScheduledTask["schedule"], { type: "webhook" }> | WebhookSchedule;
export type RoutineActor = "user" | "agent" | "system";
export type RoutineCreationSource = "web" | "mobile" | "mcp" | "provider" | "server";
export type RoutineTask = Omit<ScheduledTask, "schedule"> & {
  schedule: RoutineSchedule;
  workspaceStrategy: WorkspaceStrategy;
  modelSelection: ModelSelection;
  runtimeMode: "approval-required" | "auto-accept-edits" | "full-access" | "auto";
  interactionMode: "default" | "plan";
  createdBy?: RoutineActor;
  creationSource?: RoutineCreationSource;
  lastRunError?: string | null;
  webhook?: { path: string; url: string | null; hasSecret: boolean };
};
export type RoutineInput = Pick<
  RoutineTask,
  | "title"
  | "prompt"
  | "enabled"
  | "schedule"
  | "projectId"
  | "threadId"
  | "workspaceStrategy"
  | "modelSelection"
  | "runtimeMode"
  | "interactionMode"
> & {
  threadMode?: ThreadMode;
  id?: string;
  requireExisting?: boolean;
  commandId: string;
  createdBy: RoutineActor;
  creationSource: RoutineCreationSource;
};
export type ThreadMode = NonNullable<ScheduledTask["threadMode"]>;
/** The id prefix of a conversation Kinbot started for a routine of its own. */
export const ROUTINE_THREAD_PREFIX = "kinbot-routine:";
/** Where T3 will run it: the Bot's chat, a conversation of its own, or one it creates on the first (or every) run. */
export type RoutineDestination = "chat" | "own" | "own-pending" | "new-thread";
/** As T3 reads it: servers before thread modes omit it, and their bound tasks continue the conversation. */
export function threadMode(task: Pick<ScheduledTask, "threadId" | "threadMode">): ThreadMode {
  return task.threadMode ?? (task.threadId === null ? "new_thread" : "continue");
}
const record = (v: unknown): Record<string, unknown> => {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error(t("rd.incomplete"));
  return Object.fromEntries(Object.entries(v));
};
const string = (v: unknown): string => {
  if (typeof v !== "string") throw new Error(t("rd.invalidField"));
  return v;
};
const nonempty = (v: unknown): string => {
  const s = string(v).trim();
  if (!s) throw new Error(t("rd.required"));
  return s;
};
function integer(v: unknown, min: number, max = Number.MAX_SAFE_INTEGER) {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < min || v > max)
    throw new Error(t("rd.wholeNumber", { min, max }));
  return v;
}
function optionalString(v: unknown) {
  return v === undefined ? undefined : string(v);
}
function parseWorkspace(v: unknown): WorkspaceStrategy {
  const s = record(v);
  const branch = optionalString(s.branch);
  if (s.type === "root") return { type: "root", ...(branch === undefined ? {} : { branch }) };
  if (s.type === "existing_worktree")
    return { type: s.type, worktreePath: nonempty(s.worktreePath), ...(branch === undefined ? {} : { branch }) };
  if (s.type === "worktree") {
    if (s.startFromOrigin !== undefined && typeof s.startFromOrigin !== "boolean")
      throw new Error(t("rd.invalidWorkspace"));
    return {
      type: s.type,
      baseRef: nonempty(s.baseRef),
      ...(branch === undefined ? {} : { branch }),
      ...(s.startFromOrigin === undefined ? {} : { startFromOrigin: s.startFromOrigin }),
    };
  }
  throw new Error(t("rd.unsupportedWorkspace"));
}
export function parseFilters(value: unknown): WebhookFilter[] {
  if (!Array.isArray(value) || value.length > 16) throw new Error(t("rd.filtersMax"));
  return value.map((v) => {
    const f = record(v);
    const path = nonempty(f.path);
    if (!/^(body|headers|query)(\.|$)/.test(path)) throw new Error(t("rd.filterPath"));
    if (f.op === "exists") return { path, op: f.op };
    if (f.op === "equals" || f.op === "notEquals" || f.op === "startsWith")
      return { path, op: f.op, value: string(f.value) };
    if (f.op === "in" && Array.isArray(f.value) && f.value.length)
      return {
        path,
        op: f.op,
        value: f.value.map((x) => {
          const s = nonempty(x);
          if (s !== x || s.includes(",")) throw new Error(t("rd.filterList"));
          return s;
        }),
      };
    throw new Error(t("rd.filterUnsupported"));
  });
}
function template(v: unknown) {
  const s = string(v);
  const remainder = s.replace(/\{\{\s*(?:(?:body|headers|query)(?:\.[^{}.\s]+)*|request)\s*\}\}/g, "");
  if (s === remainder || /\{\{|\}\}/.test(remainder))
    throw new Error(t("rd.dedupe", { templates: "{{body.path}}, {{headers.name}}, {{query.name}}, {{request}}" }));
  return s;
}
export function parseSchedule(value: unknown, editing = false): RoutineSchedule {
  const s = record(value);
  if (s.type === "interval") return { type: s.type, everyMs: integer(s.everyMs, editing ? 1 : 60_000) };
  if (s.type === "fixed_time") {
    const timeOfDay = string(s.timeOfDay);
    if (!/^([01]?\d|2[0-3]):[0-5]\d$/.test(timeOfDay)) throw new Error(t("rd.validTime"));
    if (s.weekdays !== undefined && !Array.isArray(s.weekdays)) throw new Error(t("rd.validWeekdays"));
    return {
      type: s.type,
      timeOfDay,
      ...(Array.isArray(s.weekdays) ? { weekdays: [...new Set(s.weekdays.map((d) => integer(d, 0, 6)))].sort() } : {}),
    };
  }
  if (s.type === "once") {
    const runAt = nonempty(s.runAt);
    if (!/(Z|[+-]\d{2}:\d{2})$/.test(runAt) || Number.isNaN(Date.parse(runAt))) throw new Error(t("rd.validDateTime"));
    return { type: s.type, runAt };
  }
  if (s.type !== "webhook") throw new Error(t("rd.unsupportedTrigger"));
  let signature: WebhookSchedule["signature"] = null;
  if (s.signature != null) {
    const sig = record(s.signature);
    if (sig.encoding !== "hex" && sig.encoding !== "base64") throw new Error(t("rd.signatureEncoding"));
    signature = {
      header: nonempty(sig.header),
      encoding: sig.encoding,
      prefix: string(sig.prefix),
      ...(sig.secret === undefined ? {} : { secret: nonempty(sig.secret) }),
    };
  }
  let dedupe: WebhookSchedule["dedupe"];
  if (s.dedupe !== undefined) {
    const d = record(s.dedupe);
    dedupe = {
      ...(d.replayKey === undefined ? {} : { replayKey: template(d.replayKey) }),
      ...(d.coalesceKey === undefined ? {} : { coalesceKey: template(d.coalesceKey) }),
      ...(d.coalesceWindowSeconds === undefined
        ? {}
        : { coalesceWindowSeconds: integer(d.coalesceWindowSeconds, 10, 3600) }),
    };
  }
  return {
    type: s.type,
    signature,
    ...(s.maxDeliveryAgeMinutes === undefined
      ? {}
      : { maxDeliveryAgeMinutes: s.maxDeliveryAgeMinutes === null ? null : integer(s.maxDeliveryAgeMinutes, 1, 1440) }),
    ...(dedupe === undefined ? {} : { dedupe }),
    ...(s.filters === undefined ? {} : { filters: parseFilters(s.filters) }),
  };
}
export function parseRoutineTask(value: unknown): RoutineTask {
  const task = record(value);
  const m = record(task.modelSelection);
  if (typeof task.enabled !== "boolean" || !(task.threadId === null || typeof task.threadId === "string"))
    throw new Error(t("rd.incompleteShort"));
  if (
    task.runtimeMode !== "approval-required" &&
    task.runtimeMode !== "auto-accept-edits" &&
    task.runtimeMode !== "full-access" &&
    task.runtimeMode !== "auto"
  )
    throw new Error(t("rd.runtimeMode"));
  if (task.interactionMode !== "default" && task.interactionMode !== "plan") throw new Error(t("rd.interactionMode"));
  const options =
    m.options === undefined
      ? undefined
      : Array.isArray(m.options)
        ? m.options.map((v) => {
            const o = record(v);
            if (typeof o.value !== "string" && typeof o.value !== "boolean") throw new Error(t("rd.modelOption"));
            return { id: nonempty(o.id), value: o.value };
          })
        : (() => {
            throw new Error(t("rd.modelOptions"));
          })();
  let webhook: RoutineTask["webhook"];
  if (task.webhook !== undefined) {
    const w = record(task.webhook);
    if (typeof w.hasSecret !== "boolean" || !(w.url === null || typeof w.url === "string"))
      throw new Error(t("rd.webhookEndpoint"));
    webhook = { path: string(w.path), url: w.url, hasSecret: w.hasSecret };
  }
  if (
    task.threadMode !== undefined &&
    task.threadMode !== "new_thread" &&
    task.threadMode !== "continue" &&
    task.threadMode !== "fresh_session"
  )
    throw new Error(t("rd.destination"));
  return {
    id: nonempty(task.id),
    title: nonempty(task.title),
    prompt: nonempty(task.prompt),
    enabled: task.enabled,
    schedule: parseSchedule(task.schedule, true),
    projectId: nonempty(task.projectId),
    threadId: task.threadId,
    ...(task.threadMode === undefined ? {} : { threadMode: task.threadMode }),
    workspaceStrategy: parseWorkspace(task.workspaceStrategy),
    modelSelection: { instanceId: nonempty(m.instanceId), model: nonempty(m.model), ...(options ? { options } : {}) },
    runtimeMode: task.runtimeMode,
    interactionMode: task.interactionMode,
    ...(webhook ? { webhook } : {}),
    nextRunAt: task.nextRunAt == null ? null : string(task.nextRunAt),
    lastRunAt: task.lastRunAt == null ? null : string(task.lastRunAt),
    lastRunStatus: task.lastRunStatus == null ? null : string(task.lastRunStatus),
    lastRunError: task.lastRunError == null ? null : string(task.lastRunError),
    runCount: integer(task.runCount, 0),
    ...(typeof task.blockedByPolicy === "string" && task.blockedByPolicy
      ? { blockedByPolicy: task.blockedByPolicy }
      : {}),
    ...(task.createdBy === "user" || task.createdBy === "agent" || task.createdBy === "system"
      ? { createdBy: task.createdBy }
      : {}),
    ...(task.creationSource === "web" ||
    task.creationSource === "mobile" ||
    task.creationSource === "mcp" ||
    task.creationSource === "provider" ||
    task.creationSource === "server"
      ? { creationSource: task.creationSource }
      : {}),
  };
}
export function routineInput({
  task,
  bot,
  title,
  prompt,
  schedule,
  commandId,
}: {
  task?: ScheduledTask;
  bot: Bot;
  title: string;
  prompt: string;
  schedule: RoutineSchedule;
  commandId: string;
}): RoutineInput {
  const existing = task ? parseRoutineTask(task) : null;
  const thread = bot.mainThreadId ? useApp.getState().threads[bot.mainThreadId] : undefined;
  const modelSelection = existing?.modelSelection ?? thread?.modelSelection ?? bot.model;
  if (!modelSelection || !bot.projectId) throw new Error(t("rd.needsProjectModel"));
  const parsedSchedule = parseSchedule(schedule, !!existing); // An existing routine keeps a stored interval under a minute
  if (
    parsedSchedule.type === "webhook" &&
    parsedSchedule.signature &&
    !parsedSchedule.signature.secret &&
    !(existing?.schedule.type === "webhook" && existing.webhook?.hasSecret)
  )
    throw new Error(t("rd.signingSecret"));
  return {
    ...(existing ? { id: existing.id, requireExisting: true } : {}),
    commandId,
    title: nonempty(title),
    prompt: nonempty(prompt),
    enabled: existing?.enabled ?? false,
    schedule: parsedSchedule,
    projectId: existing?.projectId ?? bot.projectId,
    threadId: existing ? existing.threadId : bot.mainThreadId,
    workspaceStrategy: existing?.workspaceStrategy ?? { type: "root" },
    modelSelection,
    runtimeMode: existing?.runtimeMode ?? "approval-required",
    interactionMode: existing?.interactionMode ?? "default",
    createdBy: existing?.createdBy ?? "user",
    creationSource: existing?.creationSource ?? "web",
  };
}
export function routineDestination(
  task: Pick<ScheduledTask, "threadId" | "threadMode">,
  bot: Pick<Bot, "mainThreadId">,
): RoutineDestination {
  if (threadMode(task) === "new_thread") return "new-thread";
  if (task.threadId === null) return "own-pending";
  return task.threadId === bot.mainThreadId ? "chat" : "own";
}
function sameModel(left: ModelSelection, right: ModelSelection | null | undefined) {
  if (!right || left.instanceId !== right.instanceId || left.model !== right.model) return false;
  const normalize = (options: ModelSelection["options"]) =>
    (options ?? [])
      .map((o) => `${o.id}:${String(o.value)}`)
      .sort()
      .join("|");
  return normalize(left.options) === normalize(right.options);
}
/** A save that changes one thing and keeps everything else T3 stored, including who created the routine. */
export function routineSaveInput(
  task: RoutineTask,
  patch: {
    modelSelection?: ModelSelection;
    threadId?: string;
    threadMode?: ThreadMode;
    workspaceStrategy?: WorkspaceStrategy;
  } = {},
): RoutineInput {
  return {
    id: task.id,
    requireExisting: true,
    commandId: uuid(),
    title: task.title,
    prompt: task.prompt,
    enabled: task.enabled,
    schedule: task.schedule,
    projectId: task.projectId,
    threadId: patch.threadId ?? task.threadId,
    ...((patch.threadMode ?? task.threadMode) ? { threadMode: patch.threadMode ?? task.threadMode } : {}),
    workspaceStrategy: patch.workspaceStrategy ?? task.workspaceStrategy,
    modelSelection: patch.modelSelection ?? task.modelSelection,
    runtimeMode: task.runtimeMode,
    interactionMode: task.interactionMode,
    createdBy: task.createdBy ?? "user",
    creationSource: task.creationSource ?? "web",
  };
}
/** The model a Bot's chat runs on, wherever the block shows it. */
export function chatModelFrom(
  bot: Bot,
  thread: ThreadShell | undefined,
  project: ProjectShell | undefined,
): ModelSelection | null {
  return thread?.modelSelection ?? project?.defaultModelSelection ?? bot.model ?? null;
}
export function chatModelSelection(bot: Bot): ModelSelection | null {
  const state = useApp.getState();
  return chatModelFrom(
    bot,
    bot.mainThreadId ? state.threads[bot.mainThreadId] : undefined,
    bot.projectId ? state.projects[bot.projectId] : undefined,
  );
}
/**
 * Sets the model this routine runs on. T3 models belong to threads, so picking a model for a routine
 * that shares the Bot's chat moves it to a conversation of its own, created with that model; one that
 * already has its own conversation changes that thread's model. A task T3 will start a thread for
 * only needs its stored selection. Returns null when the pick matches the chat and nothing moved.
 */
export async function setRoutineModel(
  task: ScheduledTask,
  bot: Bot,
  selection: ModelSelection,
): Promise<RoutineTask | null> {
  const saved = await applyRoutineModel(task, bot, selection);
  await pinRoutineModel(task.id, selection); // (#71) T3 keeps a routine's own model only for a new-thread routine; the gateway keeps the rest
  return saved;
}
async function applyRoutineModel(
  task: ScheduledTask,
  bot: Bot,
  selection: ModelSelection,
): Promise<RoutineTask | null> {
  const existing = parseRoutineTask(task);
  // The routine's conversation lives on the machine whose T3 owns the routine.
  const client = environmentT3(task.environmentId);
  const destination = routineDestination(existing, bot);
  if (destination === "chat") {
    const chatModel = chatModelSelection(bot);
    if (sameModel(selection, chatModel)) return null;
    if (!bot.projectId) throw new Error(t("rd.needsT3Project"));
    // Keep what the routine could do yesterday: a bound run uses the chat's modes, not the task's snapshot.
    const chat = bot.mainThreadId ? useApp.getState().threads[bot.mainThreadId] : undefined;
    const runtimeMode = (chat?.runtimeMode as RoutineTask["runtimeMode"] | undefined) ?? existing.runtimeMode;
    const interactionMode =
      (chat?.interactionMode as RoutineTask["interactionMode"] | undefined) ?? existing.interactionMode;
    // The id marks it as the routine's own conversation, so the chat knows whose runs to report.
    const launched = record(
      await client.call<unknown>("orchestration.launchThread", {
        commandId: uuid(),
        threadId: `${ROUTINE_THREAD_PREFIX}${uuid()}`,
        projectId: bot.projectId,
        title: existing.title,
        modelSelection: selection,
        runtimeMode,
        interactionMode,
        workspaceStrategy: { type: "root" },
      }),
    );
    const threadId = nonempty(launched.threadId);
    try {
      return await saveRoutine(
        routineSaveInput(existing, {
          threadId,
          threadMode: threadMode(existing),
          workspaceStrategy: { type: "root" },
          modelSelection: selection,
        }),
      );
    } catch (cause) {
      // The routine stayed in the chat; keep the thread this attempt created out of the way.
      await client.dispatch({ type: "thread.archive", threadId }).catch(() => {});
      throw cause;
    }
  }
  if (destination === "own") {
    if (!existing.threadId) throw new Error(t("rd.noConversation"));
    await client.dispatch({
      type: "thread.model-selection.set",
      threadId: existing.threadId,
      modelSelection: selection,
    });
  }
  return saveRoutine(routineSaveInput(existing, { modelSelection: selection }));
}
/** Moves a routine back into the Bot's chat; its old conversation stays in T3. */
export async function moveRoutineToChat(task: ScheduledTask, bot: Bot): Promise<RoutineTask> {
  const existing = parseRoutineTask(task);
  if (routineDestination(existing, bot) !== "own") throw new Error(t("rd.alreadyChat"));
  if (!bot.mainThreadId) throw new Error(t("rd.botNoConversation"));
  return saveRoutine(
    routineSaveInput(existing, {
      threadId: bot.mainThreadId,
      threadMode: threadMode(existing),
      workspaceStrategy: { type: "root" },
    }),
  );
}
/** The machine whose T3 owns a routine already in the list; undefined for this machine's, and for one not saved yet. */
const machineOf = (id: string | undefined) =>
  id ? useApp.getState().tasks.find((t) => t.id === id)?.environmentId : undefined;
/** T3's answer goes back into the list with the machine it came from, which T3 itself does not name. */
function reconcile(parsed: RoutineTask, environmentId?: string) {
  const task = tagTask(parsed, environmentId);
  useApp.setState((s) => ({
    tasks: s.tasks.some((t) => t.id === task.id)
      ? s.tasks.map((t) => (t.id === task.id ? task : t))
      : [...s.tasks, task],
  }));
  return task;
}
export async function saveRoutine(input: RoutineInput) {
  const environmentId = machineOf(input.id);
  const result = record(await environmentT3(environmentId).call<unknown>("scheduledTasks.upsert", input));
  return reconcile(parseRoutineTask(result.task), environmentId);
}
/** Runs keep posting in the same thread; a fresh session drops the earlier conversation from the model's context. Needs T3's `scheduledTaskThreadModes`. */
export async function changeRoutineFreshSession(task: ScheduledTask, bot: Bot, fresh: boolean) {
  const existing = parseRoutineTask(task);
  if (threadMode(existing) === "new_thread") throw new Error(t("rd.startsNew"));
  return saveRoutine({
    ...routineInput({
      task: existing,
      bot,
      title: existing.title,
      prompt: existing.prompt,
      schedule: existing.schedule,
      commandId: uuid(),
    }),
    threadMode: fresh ? "fresh_session" : "continue",
  });
}
export async function changeRoutineEnabled(task: ScheduledTask, enabled: boolean) {
  const result = record(
    await environmentT3(task.environmentId).call<unknown>("scheduledTasks.setEnabled", { id: task.id, enabled }),
  );
  return reconcile(parseRoutineTask(result.task), task.environmentId);
}
export async function testRoutine(task: ScheduledTask) {
  if (task.schedule.type === "webhook") throw new Error(t("rd.webhookNoTest"));
  const result = record(
    await environmentT3(task.environmentId).call<unknown>("scheduledTasks.runNow", { id: task.id }),
  );
  return reconcile(parseRoutineTask(result.task), task.environmentId);
}
export async function removeRoutine(task: ScheduledTask) {
  const result = record(
    await environmentT3(task.environmentId).call<unknown>("scheduledTasks.delete", { id: task.id }),
  );
  if (result.id !== task.id) throw new Error(t("rd.deleteUnconfirmed"));
  useApp.setState((s) => ({ tasks: s.tasks.filter((t) => t.id !== task.id) }));
}
export function scheduleText(task: Pick<ScheduledTask, "schedule">, zone = "auto") {
  const s = task.schedule;
  if (s.type === "once")
    return Number.isNaN(Date.parse(s.runAt))
      ? t("routines.once")
      : t("rd.onceAt", { when: fmt.date(new Date(s.runAt), "dateTime", displayTimezone(zone)) });
  if (s.type === "interval") {
    for (const [ms, unit] of [
      [86400000, "day"],
      [3600000, "hour"],
      [60000, "minute"],
    ] as const)
      if (s.everyMs % ms === 0) return t(`routines.every.${unit}` as MessageKey, { count: s.everyMs / ms });
    if (s.everyMs % 1000 === 0) return t("rd.everySecond", { count: s.everyMs / 1000 });
    return t("routines.every.ms", { n: s.everyMs });
  }
  if (s.type === "fixed_time") {
    const [h, m] = s.timeOfDay.split(":").map(Number);
    const time = fmt.date(new Date(2000, 0, 1, h, m), "time");
    const days = s.weekdays ?? [];
    const words =
      !days.length || days.length === 7
        ? t("routines.days.every")
        : days.length === 5 && [1, 2, 3, 4, 5].every((d) => days.includes(d))
          ? t("routines.days.weekdays")
          : days.map((d) => t(`routines.weekday.${d}` as MessageKey)).join(", ");
    return t("rd.fixedAt", { days: words, time });
  }
  return t("rd.webhookCalled");
}
export function displayTimezone(value: string) {
  const zone = value === "auto" || value === "" ? Intl.DateTimeFormat().resolvedOptions().timeZone : value;
  try {
    new Intl.DateTimeFormat(getLocale(), { timeZone: zone });
    return zone;
  } catch {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  }
}
export function routineDate(at: string, zone: string) {
  return new Date(at).toLocaleString(getLocale(), { timeZone: displayTimezone(zone), timeZoneName: "short" });
}
export function dispatchStatus(status?: string | null) {
  return status === "succeeded"
    ? t("rd.dispatched")
    : status === "failed"
      ? t("rd.dispatchFailed")
      : status === "running"
        ? t("rd.dispatching")
        : t("rd.noDispatch");
}
/** `state` is which of the five the gateway says the run was (null for a run that is no result, such as one the person cancelled); `reconcile` rows are the slots T3 never ran. */
export type RoutineHistoryRow = {
  id: string;
  taskId: string;
  at: string;
  status: string;
  trigger: string;
  threadId: string | null;
  runId: string | null;
  source: "execution" | "dispatch" | "delivery" | "reconcile" | "check";
  state: DotState | null;
  /** (#296, #299) What the gateway adds: the check's line, why a run was missed or late, and when it was dispatched. */
  meta?: RunMeta;
};
const WHY_KINDS = new Set(["off", "stopped", "asleep", "t3", "offline"]);
function parseWhy(value: unknown): AwakeWhy | undefined {
  if (!value || typeof value !== "object") return undefined;
  const v = value as Record<string, unknown>;
  return typeof v.kind === "string" && WHY_KINDS.has(v.kind) && typeof v.from === "string" && typeof v.to === "string"
    ? { kind: v.kind as AwakeWhy["kind"], from: v.from, to: v.to }
    : undefined;
}
/** The parts of a row's meta the page reads; anything else is left out. */
export function parseRunMeta(value: unknown): RunMeta | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const v = value as Record<string, unknown>;
  const meta: RunMeta = {};
  if (typeof v.dispatchedAt === "string") meta.dispatchedAt = v.dispatchedAt;
  if (typeof v.count === "number") meta.count = v.count;
  if (typeof v.summary === "string") meta.summary = v.summary;
  const check = v.check as Record<string, unknown> | undefined;
  if (check && (check.outcome === "new" || check.outcome === "failed"))
    meta.check = { outcome: check.outcome, ...(typeof check.summary === "string" ? { summary: check.summary } : {}) };
  const why = parseWhy(v.why);
  if (why) meta.why = why;
  const late = v.late as Record<string, unknown> | undefined;
  const lateWhy = parseWhy(late?.why);
  if (late && typeof late.slot === "string" && lateWhy) meta.late = { slot: late.slot, why: lateWhy };
  return Object.keys(meta).length ? meta : undefined;
}
export async function routineHistory(
  id: string,
  signal: AbortSignal,
): Promise<{ rows: RoutineHistoryRow[]; observingSince: string; incomplete: boolean; observing: boolean }> {
  const response = await fetch(`/api/routine-history?task=${encodeURIComponent(id)}`, { signal, cache: "no-store" });
  if (!response.ok)
    throw new Error(response.status === 404 ? t("routines.history.unsupported") : t("routines.history.error"));
  const r = record(await response.json());
  if (!Array.isArray(r.rows) || typeof r.incomplete !== "boolean") throw new Error(t("rd.invalidHistory"));
  return {
    observingSince: string(r.observingSince),
    incomplete: r.incomplete,
    observing: r.observing === true,
    rows: r.rows.map((v) => {
      const row = record(v);
      if (
        row.source !== "execution" &&
        row.source !== "dispatch" &&
        row.source !== "delivery" &&
        row.source !== "reconcile" &&
        row.source !== "check"
      )
        throw new Error(t("rd.invalidSource"));
      return {
        id: nonempty(row.id),
        taskId: nonempty(row.taskId),
        at: string(row.at),
        status: string(row.status),
        trigger: string(row.trigger),
        threadId: row.threadId === null ? null : string(row.threadId),
        runId: row.runId === null ? null : string(row.runId),
        source: row.source,
        state: typeof row.state === "string" && STATES.has(row.state) ? (row.state as DotState) : null,
        ...(parseRunMeta(row.meta) ? { meta: parseRunMeta(row.meta) } : {}),
      };
    }),
  };
}
export async function webhookDeliveries(id: string) {
  const result = record(
    await environmentT3(machineOf(id)).call<unknown>("scheduledTasks.listWebhookDeliveries", {
      id,
      acceptAnyOutcome: true,
    }),
  );
  if (!Array.isArray(result.deliveries)) throw new Error(t("rd.webhookDiagnostics"));
  // Deliberately exclude bodies, query strings, headers, rendered prompts and errors.
  return result.deliveries.map((v) => {
    const d = record(v);
    return {
      id: nonempty(d.id),
      at: string(d.receivedAt),
      outcome: string(d.outcome),
      verified: d.signatureVerified === true,
    };
  });
}
export async function copyWebhookUrl(task: ScheduledTask) {
  const endpoint = parseRoutineTask(task).webhook;
  if (!endpoint?.url) throw new Error(t("rd.noWebhookUrl"));
  await navigator.clipboard.writeText(endpoint.url);
}
export async function rotateWebhookToken(task: ScheduledTask) {
  const result = record(
    await environmentT3(task.environmentId).call<unknown>("scheduledTasks.rotateWebhookToken", { id: task.id }),
  );
  return reconcile(parseRoutineTask(result.task), task.environmentId);
}
