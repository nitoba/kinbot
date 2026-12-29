import { STOPPED_BY_PERSON } from "../../../shared/cut-answer.mts";
import { forgetChatAside } from "../lib/kinbot/composerField";
import { postWithProgress } from "../lib/uploadProgress";
import { api } from "../lib/api";
import { queueOutboxMessage, flushOutbox } from "../lib/outbox";
import { revokeAssetHandles } from "../lib/assetCopies";
import { isDrawingJob } from "../lib/avatarDrawing";
import { isWorkflowStep, listedThreads } from "../lib/workflowSteps";
import { botBadge, notificationContent, notificationTarget, waitingThread } from "../lib/notification";
import { chatOnScreen, threadNeedsRead } from "../lib/notificationDots";
import { MOBILE_LAYOUT_QUERY } from "../lib/layout";
import { effectiveAlerts, routineOwner, routinePlace, routineTag } from "../lib/routineAlerts";
import { canStartSideChat, isSideChat, sideChatTitle } from "../lib/sideChats";
import {
  environmentHttp,
  environmentPrefix,
  environmentT3,
  t3,
  t3http,
  threadClient,
  threadKey,
  threadTarget,
  uuid,
  type StreamHandle,
  type ThreadTarget,
} from "../lib/t3";
import { forgetRecords, readView, ROOM_VIEW_BYTES, writeView } from "../lib/threadCache";
import { agentStatus, isProjectEnrichment } from "../lib/threadFamily";
import { ReserveHold, readyForAnswer } from "../lib/kinbot/reserve";
import { AccessNotApplied, ensureAccessBeforeSend, holdBack } from "../lib/kinbot/sendAccess";
import { pageShowsLoadError } from "../lib/kinbot/loadError";
import { isTaggedBotChat } from "../../../shared/bot-chat.mts"; // a bot's own chats notify too
import { waitingBody } from "../../../shared/waiting-words.mts";
import { notifyVerdict, readNotifyRules } from "../../../shared/notify-rules.mts"; // (#289) quiet hours and the choice per kind
import { parseExpiry } from "../../../shared/approval-expiry.mts";
import { LOCALES, translate } from "../../../shared/i18n/index.mts";
import { getLocale, t } from "../lib/i18n.ts";
import type {
  Bot,
  Machine,
  ProjectShell,
  Run,
  RuntimeRequest,
  ScheduledTask,
  Subagent,
  ThreadPreview,
  ThreadShell,
  TurnItem,
} from "../lib/types";
import { factsFromProjection, factsWithEvent, parseFacts, summarizingOf } from "../lib/kinbot/contextUsage"; // The context meter's usage (#65)
import { isActiveRun } from "../lib/transcript";
import { get, set, storeShared, useApp, type Attachment, type ThreadData } from "./context";
import { reduceForModel } from "../lib/photoReduce";
import {
  botMainThreadKey,
  botReferenceKey,
  isSnoozed,
  previewForThread,
  refreshPreviews,
  schedulePreviews,
} from "./botsSlice";
import { linkedOnly } from "./authSlice";
import { select, toast } from "./uiSlice";
import { createTurnItemBatcher, roomBeat } from "./turnItemBatch";
import { withTicket } from "../lib/pageKey";

export { t3http, environmentT3, environmentHttp, threadClient, threadKey, threadTarget };

let shellSub: StreamHandle | null = null;
const remoteShellSubs = new Map<string, { handle: StreamHandle; cleanup: () => void }>();
const mainThreadIds = (s: { bots: Record<string, Bot> }) =>
  new Set(
    Object.values(s.bots).flatMap((bot) => {
      if (!bot.mainThreadId) return [];
      const env = bot.activeEnvironmentId ?? bot.environmentId;
      return env && env !== "local"
        ? [bot.mainThreadId, threadKey({ environmentId: env, threadId: bot.mainThreadId })]
        : [bot.mainThreadId];
    }),
  );

/** Maintain live shell subscriptions for every online directly paired remote T3 environment. */
export function syncRemoteShells(machines: Machine[] | null | undefined) {
  const activeDirect = new Set(
    (machines ?? [])
      .filter((m) => !m.local && m.route === "direct" && m.status === "online")
      .map((m) => m.environmentId),
  );
  // Stop streams for environments that went offline, unpaired, or disappeared.
  for (const [envId, sub] of remoteShellSubs) {
    if (!activeDirect.has(envId)) {
      sub.handle.cancel();
      sub.cleanup();
      remoteShellSubs.delete(envId);
    }
  }
  const scopeKey = (envId: string, id: string) => threadKey({ environmentId: envId, threadId: id });
  for (const envId of activeDirect) {
    if (remoteShellSubs.has(envId)) continue;
    const client = environmentT3(envId);
    const open = () => {
      const existing = remoteShellSubs.get(envId);
      existing?.handle.cancel();
      const handle = client.stream("orchestration.subscribeShell", { omitIdleSubagents: true }, (it) => {
        if (it.kind === "snapshot") {
          const snap = it.snapshot;
          const projEntries = (snap.projects as ProjectShell[]).map(
            (p) => [scopeKey(envId, p.id), { ...p, environmentId: envId }] as const,
          );
          if (isProjectEnrichment(it)) {
            set((s) => ({ projects: { ...s.projects, ...Object.fromEntries(projEntries) } }));
            return;
          }
          const threadEntries = listedThreads(snap.threads as ThreadShell[]).map(
            (t) => [scopeKey(envId, t.id), { ...t, environmentId: envId }] as const,
          );
          set((s) => ({
            projects: { ...s.projects, ...Object.fromEntries(projEntries) },
            threads: { ...s.threads, ...Object.fromEntries(threadEntries) },
          }));
        } else if (it.kind === "project.updated") {
          set((s) => ({
            projects: { ...s.projects, [scopeKey(envId, it.project.id)]: { ...it.project, environmentId: envId } },
          }));
        } else if (it.kind === "project.removed") {
          set((s) => {
            const projects = { ...s.projects };
            delete projects[scopeKey(envId, it.projectId)];
            return { projects };
          });
        } else if (it.kind === "thread.updated") {
          if (isWorkflowStep(it.thread)) return;
          const key = scopeKey(envId, it.thread.id);
          const scoped: ThreadShell = { ...it.thread, environmentId: envId };
          if (it.location === "archive") {
            set((s) => ({
              archivedThreads: { ...s.archivedThreads, [key]: scoped },
              threads: { ...s.threads, [key]: scoped },
            }));
            return;
          }
          set((s) => {
            const archivedThreads = { ...s.archivedThreads };
            delete archivedThreads[key];
            return { archivedThreads, threads: { ...s.threads, [key]: scoped } };
          });
        } else if (it.kind === "thread.removed") {
          const key = scopeKey(envId, it.threadId);
          set((s) => {
            const threads = { ...s.threads };
            delete threads[key];
            const archivedThreads = { ...s.archivedThreads };
            delete archivedThreads[key];
            return { threads, archivedThreads };
          });
        }
      });
      const current = remoteShellSubs.get(envId);
      if (current) current.handle = handle;
      else remoteShellSubs.set(envId, { handle, cleanup: () => {} });
    };
    const off = client.onReconnect(() => {
      if (remoteShellSubs.has(envId)) open();
    });
    remoteShellSubs.set(envId, {
      handle: { cancel: () => {}, done: Promise.resolve(), live: () => false },
      cleanup: off,
    });
    open();
  }
}

export function subscribeShell() {
  shellSub?.cancel();
  shellSub = t3.stream("orchestration.subscribeShell", { omitIdleSubagents: true }, (it) => {
    if (it.kind === "snapshot") {
      const snap = it.snapshot;
      if (isProjectEnrichment(it)) {
        set((s) => ({
          projects: { ...s.projects, ...Object.fromEntries(snap.projects.map((p: ProjectShell) => [p.id, p])) },
        }));
        return;
      }
      set((s) => ({
        shellPending: false, // The faces' first real reading
        projects: { ...s.projects, ...Object.fromEntries(snap.projects.map((p: ProjectShell) => [p.id, p])) },
        threads: {
          ...Object.fromEntries(
            Object.entries(s.threads).filter(([id]) => storeShared.familyThreadIds.has(id) || mainThreadIds(s).has(id)),
          ),
          ...s.archivedThreads,
          ...Object.fromEntries(listedThreads(snap.threads as ThreadShell[]).map((t) => [t.id, t])),
        },
      }));
      schedulePreviews();
      closeAnsweredNotifications();
    } else if (it.kind === "project.updated") {
      set((s) => ({ projects: { ...s.projects, [it.project.id]: it.project } }));
    } else if (it.kind === "project.removed") {
      set((s) => {
        const projects = { ...s.projects };
        delete projects[it.projectId];
        return { projects };
      });
    } else if (it.kind === "thread.updated") {
      if (isWorkflowStep(it.thread)) return;
      if (it.location === "archive") {
        closeThreadNotices(it.thread.id);
        queueMicrotask(closeAnsweredNotifications);
        set((s) => ({
          archivedThreads: { ...s.archivedThreads, [it.thread.id]: it.thread },
          threads: { ...s.threads, [it.thread.id]: it.thread },
        }));
        return;
      }
      const prev = get().threads[it.thread.id];
      set((s) => {
        const archivedThreads = { ...s.archivedThreads };
        delete archivedThreads[it.thread.id];
        return { archivedThreads, threads: { ...s.threads, [it.thread.id]: it.thread } };
      });
      schedulePreviews();
      notifyIfNeeded(prev, it.thread);
    } else if (it.kind === "thread.removed") {
      forgetThreadCopy([it.threadId]);
      closeThreadNotices(it.threadId);
      queueMicrotask(closeAnsweredNotifications);
      set((s) => {
        const threads = { ...s.threads };
        delete threads[it.threadId];
        storeShared.familyThreadIds.delete(it.threadId);
        const archivedThreads = { ...s.archivedThreads };
        delete archivedThreads[it.threadId];
        return { threads, archivedThreads };
      });
    }
  });
}

// ---------- reactions and voice call log ----------
export async function loadThreadMeta(threadId: string) {
  if (threadTarget(threadId).environmentId) return;
  const meta = await api.threadMeta(threadId).catch(() => null);
  if (meta)
    set((s) => ({
      threadMeta: {
        ...s.threadMeta,
        [threadId]: { ...meta, voiceCalls: (meta.voiceCalls ?? []).filter((call) => call.seconds >= 10) },
      },
    }));
}

export async function toggleReaction(threadId: string, itemId: string, emoji: string) {
  if (threadTarget(threadId).environmentId) throw new Error(t("st.noReactions"));
  const meta = await api.toggleReaction(threadId, itemId, emoji);
  set((s) => ({
    threadMeta: {
      ...s.threadMeta,
      [threadId]: { ...meta, voiceCalls: (meta.voiceCalls ?? []).filter((call) => call.seconds >= 10) },
    },
  }));
}

export async function recordVoiceCall(threadId: string, seconds: number) {
  if (seconds < 10) return;
  if (threadTarget(threadId).environmentId) return;
  const meta = await api.addVoiceCall(threadId, seconds);
  set((s) => ({
    threadMeta: {
      ...s.threadMeta,
      [threadId]: { ...meta, voiceCalls: (meta.voiceCalls ?? []).filter((call) => call.seconds >= 10) },
    },
  }));
}

// ---------- notifications ----------
export function watchedView(): { bot: string | null; room: string | null; thread: string | null } {
  if (document.visibilityState !== "visible" || !document.hasFocus()) return { bot: null, room: null, thread: null };
  const state = get();
  if (state.page === "room" && state.selectedRoom) return { bot: null, room: state.selectedRoom, thread: null };
  if (state.page) return { bot: null, room: null, thread: null };
  return { bot: state.selected, room: null, thread: state.selectedThreadId };
}
function watchingThread(bot: Bot, threadId: string): boolean {
  const view = watchedView();
  return view.bot === bot.slug && (view.thread ?? bot.mainThreadId) === threadId;
}
const ACTIVE = ["preparing", "queued", "starting", "running", "waiting"];

function botByThread(thread: ThreadShell): Bot | null {
  const side = isSideChat(thread);
  const mainThreadId = side ? thread.lineage.parentThreadId : thread.id;
  if (!mainThreadId) return null;
  const bots = Object.values(get().bots);
  const main = bots.find((bot) => bot.mainThreadId === mainThreadId);
  if (main) return main;
  // One of the bot's own chats, or a side chat opened from one
  const chat = mainThreadId === thread.id ? thread : get().threads[mainThreadId];
  return chat ? (bots.find((bot) => isTaggedBotChat(bot, chat)) ?? null) : null;
}

function taskMode(task: ScheduledTask): string {
  return task.threadMode ?? (task.threadId === null ? "new_thread" : "continue");
}

function boundRoutine(threadId: string, bots: Bot[]): { task: ScheduledTask; bot: Bot } | null {
  const state = get();
  const candidates = state.tasks.filter((task) => task.threadId === threadId && taskMode(task) !== "new_thread");
  if (candidates.length !== 1) return null;
  const task = candidates[0];
  const owner = routineOwner(task, bots, state.routineAlerts);
  if (owner.kind !== "bot" || owner.bot.hidden) return null;
  return { task, bot: owner.bot };
}

function previewRoutine(
  preview: ThreadPreview | null | undefined,
  bots: Bot[],
  projectId: string | null | undefined,
): { task: ScheduledTask; bot: Bot } | null {
  if (!preview?.routine?.taskId) return null;
  const state = get();
  const task = state.tasks.find((entry) => entry.id === preview.routine!.taskId);
  if (!task || (task.projectId && projectId && task.projectId !== projectId)) return null;
  const owner = routineOwner(task, bots, state.routineAlerts);
  if (owner.kind !== "bot" || owner.bot.hidden) return null;
  return { task, bot: owner.bot };
}

function terminalInterested(thread: ThreadShell, failed: boolean): boolean {
  const state = get();
  const bots = Object.values(state.bots);
  const bound = boundRoutine(thread.id, bots);
  if (bound) {
    const place = routinePlace(bound.task, bound.bot);
    const alerts = effectiveAlerts(state.routineAlerts[bound.task.id], place);
    return failed ? alerts.failed : place === "chat" || alerts.finished;
  }
  const owner = botByThread(thread);
  const chatTasks = owner ? state.tasks.filter((task) => task.threadId === owner.mainThreadId) : [];
  if (chatTasks.some((task) => effectiveAlerts(state.routineAlerts[task.id], "chat")[failed ? "failed" : "finished"]))
    return true;
  if (
    !owner &&
    state.tasks.some(
      (task) =>
        task.threadId === thread.id &&
        taskMode(task) !== "new_thread" &&
        effectiveAlerts(state.routineAlerts[task.id], "own")[failed ? "failed" : "finished"],
    )
  )
    return true;
  if (owner) return !failed;
  return state.tasks.some(
    (task) =>
      task.projectId === thread.projectId &&
      taskMode(task) === "new_thread" &&
      effectiveAlerts(state.routineAlerts[task.id], "new")[failed ? "failed" : "finished"],
  );
}

function notifyIfNeeded(prev: ThreadShell | undefined, next: ThreadShell) {
  if (!prev) return;
  if (prev.pendingRuntimeRequest && !next.pendingRuntimeRequest) closeAnsweredNotifications();
  if (next.archivedAt || isSnoozed(next) || next.lineage.relationshipToParent === "subagent") return;
  if (!prev.pendingRuntimeRequest && next.pendingRuntimeRequest) {
    void waitingNotification(next).catch(() => {});
    return;
  }
  const side = isSideChat(next);
  const terminal =
    !side &&
    ACTIVE.includes(prev.activityRunStatus ?? prev.status) &&
    (next.status === "completed" || next.status === "failed");
  if (terminal && terminalInterested(next, next.status === "failed")) void completionNotification(next).catch(() => {});
}

async function waitingNotification(thread: ThreadShell) {
  const bots = Object.values(get().bots);
  const bound = boundRoutine(thread.id, bots);
  const boundPlace = bound ? routinePlace(bound.task, bound.bot) : null;
  const newThreadInterest = get().tasks.some(
    (task) =>
      task.projectId === thread.projectId &&
      taskMode(task) === "new_thread" &&
      get().routineAlerts[task.id]?.alerts?.waiting === true,
  );
  const explicitWaiting = get().tasks.some(
    (task) =>
      task.threadId === thread.id &&
      taskMode(task) !== "new_thread" &&
      typeof get().routineAlerts[task.id]?.alerts?.waiting === "boolean",
  );
  const preview =
    boundPlace === "chat" || newThreadInterest || explicitWaiting ? await previewForThread(thread) : undefined;
  const routine = previewRoutine(preview, bots, thread.projectId);
  if (routine) {
    if (routine.bot.notifications === false) return;
    const alerts = effectiveAlerts(get().routineAlerts[routine.task.id], routinePlace(routine.task, routine.bot));
    if (!alerts.waiting || watchingThread(routine.bot, thread.id)) return;
    return notifyRoutine(routine.bot, routine.task, "waiting", thread.id, t("push.needsAttention"));
  }
  const owner = botByThread(thread);
  if (!owner || owner.notifications === false || owner.hidden || watchingThread(owner, thread.id)) return;
  return notify(
    owner,
    isSideChat(thread) ? t("push.sideChat") : waitingBody(thread.pendingRuntimeRequest, getLocale()),
    "waiting",
    thread.id,
  );
}

function closeAnsweredNotifications() {
  const waits = (thread?: ThreadShell) => !!thread?.pendingRuntimeRequest && !thread.archivedAt;
  void closeNotifications((tag, body) => {
    const { threads, bots } = get();
    const id = waitingThread(tag);
    if (id !== null) return !!threads[id] && !waits(threads[id]);
    const bot = Object.values(bots).find((b) => b.slug === tag);
    if (!bot || !LEGACY_WAITING.has(body)) return false;
    return !Object.values(threads).some(
      (thread) =>
        waits(thread) &&
        (thread.id === bot.mainThreadId || (isSideChat(thread) && thread.lineage.parentThreadId === bot.mainThreadId)),
    );
  });
}
// The words an older worker shows for a waiting notice it was told to close, in every language it could have been written in.
const LEGACY_WAITING = new Set(
  LOCALES.flatMap((locale) => [translate(locale, "push.waiting.other"), translate(locale, "push.sideChat")]),
);

export async function completionNotification(completed: ThreadShell) {
  const isMain = Object.values(get().bots).some((bot) => bot.mainThreadId === completed.id);
  const preview = isMain ? (await refreshPreviews())[completed.id] : await previewForThread(completed);
  const bots = Object.values(get().bots);
  const routine = previewRoutine(preview, bots, completed.projectId);
  const failed = completed.status === "failed";
  const runStarted = completed.latestRunStartedAt ?? completed.latestRunRequestedAt ?? completed.latestUserMessageAt;
  const fresh = preview?.role === "assistant" && preview.at && (!runStarted || preview.at >= runStarted);
  const current = get().threads[completed.id];
  if (current && current.latestRunId !== completed.latestRunId) return;
  if (routine) {
    // Record the quiet run before any alert switch: a muted routine still must not mark the Bot unread.
    const quiet = !failed && fresh && preview?.pass === true;
    if (quiet && completed.latestRunId)
      set((s) => ({ quietRuns: { ...s.quietRuns, [completed.id]: completed.latestRunId! } }));
    if (routine.bot.notifications === false) return;
    const alerts = effectiveAlerts(get().routineAlerts[routine.task.id], routinePlace(routine.task, routine.bot));
    if ((failed && !alerts.failed) || (!failed && !alerts.finished)) return;
    if (quiet) return;
    if (watchingThread(routine.bot, completed.id)) return;
    const body = failed ? t("push.runFailed") : fresh ? preview.text.slice(0, 140) : t("push.finished");
    return notifyRoutine(routine.bot, routine.task, failed ? "failed" : "finished", completed.id, body);
  }
  const bot = botByThread(completed);
  if (!bot || failed || bot.notifications === false || bot.hidden || watchingThread(bot, completed.id)) return;
  return notify(bot, fresh ? preview.text.slice(0, 140) : t("push.finished"), "finished", completed.id);
}

async function notify(bot: Bot, body: string, kind: "finished" | "waiting", threadId: string) {
  // a chat other than the bot's main conversation has its own notice, and a click opens that chat
  const chat = threadId !== bot.mainThreadId;
  const target = notificationTarget(bot.slug, kind, threadId, chat);
  return showNotice(bot, threadId, kind, bot.name, body, target, chat);
}

async function notifyRoutine(
  bot: Bot,
  task: ScheduledTask,
  kind: "finished" | "waiting" | "failed",
  threadId: string,
  body: string,
) {
  const target =
    kind === "waiting"
      ? notificationTarget(bot.slug, "waiting", threadId)
      : {
          tag: routineTag(task.id),
          url: `/?bot=${encodeURIComponent(bot.slug)}&thread=${encodeURIComponent(threadId)}`,
        };
  return showNotice(bot, threadId, kind, `${bot.name} · ${task.title}`, body, target, true, "routine");
}

async function showNotice(
  bot: Bot,
  threadId: string,
  kind: "finished" | "waiting" | "failed",
  title: string,
  body: string,
  target: { tag: string; url: string },
  openThread: boolean,
  about: "routine" | "bot" = "bot",
) {
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  // (#289) The same rules the gateway's push follows: quiet hours, and the owner's choice for this kind.
  const settings = get().settings;
  const verdict = notifyVerdict(
    {
      topic:
        kind === "waiting" ? "request" : about === "routine" ? "routine" : kind === "failed" ? "problem" : "finished",
      expiresAt: parseExpiry(get().threads[threadId]?.pendingRuntimeRequest?.expiresAt),
    },
    readNotifyRules(settings?.notify),
    Date.now(),
    settings?.timezone?.trim() || undefined,
  );
  if (verdict === "drop") return;
  const { title: shownTitle, options: shown } = notificationContent({
    title,
    body,
    tag: target.tag,
    url: target.url,
    icon: withTicket(`/api/bots/${encodeURIComponent(bot.slug)}/avatar.png`),
    badge: withTicket(botBadge(bot)),
    timestamp: Date.now(),
  });
  const options = verdict === "quiet" ? { ...shown, silent: true } : shown;
  const stale = () => {
    const thread = get().threads[threadId];
    return kind === "waiting" && (!thread?.pendingRuntimeRequest || !!thread.archivedAt);
  };
  const registration = await navigator.serviceWorker?.getRegistration();
  if (registration) {
    await registration.showNotification(shownTitle, options);
    if (stale()) void closeNotifications((tag) => tag === target.tag);
    return;
  }
  const notification = new Notification(shownTitle, options);
  pageNotices.get(target.tag)?.close();
  pageNotices.set(target.tag, notification);
  notification.onclose = () => {
    if (pageNotices.get(target.tag) === notification) pageNotices.delete(target.tag);
  };
  notification.onclick = () => {
    window.focus();
    if (openThread && threadId !== bot.mainThreadId) selectThread(bot, threadId);
    else select(bot.slug);
    notification.close();
  };
  if (stale()) notification.close();
}

const pageNotices = new Map<string, Notification>();
async function closeNotifications(match: (tag: string, body: string) => boolean) {
  try {
    const registration =
      typeof navigator === "undefined" ? undefined : await navigator.serviceWorker?.getRegistration();
    for (const [tag, notification] of pageNotices) if (match(tag, notification.body)) notification.close();
    if (!registration?.getNotifications) return;
    for (const notification of await registration.getNotifications())
      if (match(notification.tag, notification.body)) notification.close();
  } catch {
    /* A closed or unsupported notification is not an error worth showing. */
  }
}

const closeThreadNotices = (threadId: string) => void closeNotifications((tag) => waitingThread(tag) === threadId);

// ---------- thread subscriptions & local copy ----------
const threadSubs = new Map<string, { handle: StreamHandle; refs: number; bounded: boolean }>();
const environmentReconnects = new Set<string>();
const threadSequences = new Map<string, number>();
const completeThreads = new Set<string>();
const snapshotGenerations = new Map<string, number>();
const streamGenerations = new Map<string, number>();

function emptyThread(): ThreadData {
  return { items: {}, runs: {}, requests: {}, subagents: {}, loaded: false };
}

function patchThread(threadId: string, fn: (d: ThreadData) => ThreadData) {
  set((s) => ({ threadData: { ...s.threadData, [threadId]: fn(s.threadData[threadId] ?? emptyThread()) } }));
  scheduleCache(threadId);
}

/** Streamed items land once per animation frame, however many chunks arrived since the last one. */
const applyItems = (threadId: string, items: TurnItem[]) =>
  patchThread(threadId, (d) => ({
    ...d,
    items: { ...d.items, ...Object.fromEntries(items.map((item) => [item.id, item])) },
  }));
const framed = createTurnItemBatcher(applyItems);
/** A room's threads land less often: anything that isn't a word (a run that ends, a request) still applies what waits first. */
const paced = createTurnItemBatcher(applyItems, typeof requestAnimationFrame === "function" ? roomBeat : null);
const turnItems = {
  queue: (threadId: string, item: TurnItem) =>
    (storeShared.roomThreads.has(threadId) ? paced : framed).queue(threadId, item),
  flush: (threadId?: string) => {
    framed.flush(threadId);
    paced.flush(threadId);
  },
  drop: (threadId: string) => {
    framed.drop(threadId);
    paced.drop(threadId);
  },
};
/** Applies the items that wait for a frame, for what must read the thread as the events left it. */
export const flushTurnItems = (threadId?: string) => turnItems.flush(threadId);

export function scopedShell(thread: ThreadShell, environmentId?: string): ThreadShell {
  if (!environmentId) return thread;
  const key = (id: string) => threadKey({ threadId: id, environmentId });
  return {
    ...thread,
    id: key(thread.id),
    environmentId,
    lineage: {
      ...thread.lineage,
      parentThreadId: thread.lineage?.parentThreadId ? key(thread.lineage.parentThreadId) : null,
      rootThreadId: key(thread.lineage?.rootThreadId ?? thread.id),
    },
  };
}

function openThreadStream(threadId: string, bounded = true): StreamHandle {
  const target = threadTarget(threadId);
  const stream = (streamGenerations.get(threadId) ?? 0) + 1;
  streamGenerations.set(threadId, stream);
  turnItems.flush(threadId); // what waits belongs to the pace the thread had, and must not land over newer words
  if (bounded) storeShared.roomThreads.delete(threadId);
  else storeShared.roomThreads.add(threadId);
  if (target.environmentId) storeShared.familyThreadIds.add(threadId);
  const afterSequence = bounded || completeThreads.has(threadId) ? threadSequences.get(threadId) : undefined;
  const handle = threadClient(threadId).stream(
    "orchestration.subscribeThread",
    {
      threadId: target.threadId,
      ...(bounded ? { acceptBoundedSnapshot: true, acceptCompactTurnItems: true } : {}),
      ...(afterSequence !== undefined ? { afterSequence } : {}),
      ...(!target.environmentId && get().runtimeFeatures.threadResumeCompletionMarker
        ? { requestCompletionMarker: true }
        : {}),
    },
    (it) => {
      if (streamGenerations.get(threadId) !== stream) return;
      // A snapshot replaces the items; any other event reads the thread after the items that came before it.
      if (it.kind === "snapshot") turnItems.drop(threadId);
      else if (!(it.kind === "event" && it.event.type === "turn-item.updated")) turnItems.flush(threadId);
      if (it.kind === "snapshot") {
        const p = it.projection;
        if (p.thread) p.thread = scopedShell(p.thread, target.environmentId);
        if (p.thread)
          set((s) => ({ threads: { ...s.threads, [p.thread.id]: { ...s.threads[p.thread.id], ...p.thread } } }));
        const items: Record<string, TurnItem> = {};
        for (const v of p.visibleTurnItems ?? []) items[v.item.id] = v.item;
        if (!p.visibleTurnItems?.length) for (const i of p.turnItems ?? []) items[i.id] = i;
        else for (const i of p.turnItems ?? []) if (i.type === "run_interrupt_request" && !items[i.id]) items[i.id] = i;
        patchThread(threadId, () => ({
          items,
          runs: Object.fromEntries((p.runs ?? []).map((r: Run) => [r.id, r])),
          requests: Object.fromEntries((p.runtimeRequests ?? []).map((r: RuntimeRequest) => [r.id, r])),
          subagents: Object.fromEntries((p.subagents ?? []).map((agent: Subagent) => [agent.id, agent])),
          loaded: true,
          usage: factsFromProjection(p), // What T3 reported for the chat (#65)
          loadError: undefined, // The page's own message, cleared once the snapshot lands
          stale: false,
          historyCursor: it.hasMoreHistory ? (it.historyCursor ?? null) : null,
          hasMoreHistory: it.hasMoreHistory === true && typeof it.historyCursor === "string",
        }));
        if (typeof it.snapshotSequence === "number") threadSequences.set(threadId, it.snapshotSequence);
        snapshotGenerations.set(threadId, (snapshotGenerations.get(threadId) ?? 0) + 1);
        if (it.hasMoreHistory === true) completeThreads.delete(threadId);
        else completeThreads.add(threadId);
        if (p.subagents?.length) void loadThreadFamily(threadId);
      } else if (it.kind === "synchronized") {
        patchThread(threadId, (d) => ({ ...d, loaded: true, loadError: undefined }));
      } else if (it.kind === "event") {
        if (typeof it.sequence === "number" && it.sequence > (threadSequences.get(threadId) ?? -1))
          threadSequences.set(threadId, it.sequence);
        const ev = it.event;
        if (ev.type === "provider-turn.updated" || ev.type === "provider-thread.updated")
          patchThread(threadId, (d) => {
            const usage = factsWithEvent(d.usage, ev);
            return usage === d.usage ? d : { ...d, usage };
          }); // The meter updates every turn (#65)
        else if (ev.type === "turn-item.updated") turnItems.queue(threadId, ev.payload);
        else if (ev.type === "run.created" || ev.type === "run.updated")
          patchThread(threadId, (d) => ({ ...d, runs: { ...d.runs, [ev.payload.id]: ev.payload } }));
        else if (ev.type === "runtime-request.updated")
          patchThread(threadId, (d) => ({ ...d, requests: { ...d.requests, [ev.payload.id]: ev.payload } }));
        else if (ev.type === "subagent.updated") {
          patchThread(threadId, (d) => ({
            ...d,
            subagents: { ...d.subagents, [ev.payload.id]: { ...d.subagents?.[ev.payload.id], ...ev.payload } },
          }));
          if (ev.payload.childThreadId) void loadThreadFamily(threadId);
        } else if (["thread.settled", "thread.unsettled", "thread.snoozed", "thread.unsnoozed"].includes(ev.type)) {
          set((s) => ({
            threads: { ...s.threads, [threadId]: { ...s.threads[threadId], ...ev.payload, id: threadId } },
          }));
        }
      }
    },
  );
  void hydrateThread(threadId, stream);
  return handle;
}

export function forgetThreadCopy(threadIds: string[]) {
  for (const threadId of threadIds) {
    turnItems.drop(threadId);
    storeShared.forgottenThreads.add(threadId);
    clearTimeout(storeShared.cacheTimers.get(threadId));
    storeShared.cacheTimers.delete(threadId);
  }
  void forgetRecords(
    threadIds.map((threadId) => `view:${threadId}`),
    { deleted: true },
  ).then(revokeAssetHandles);
  set((s) => {
    const threadData = { ...s.threadData };
    for (const threadId of threadIds) if (threadData[threadId]?.stale) delete threadData[threadId];
    return { threadData };
  });
}

function scheduleCache(threadId: string) {
  if (storeShared.forgetting || storeShared.cacheTimers.has(threadId) || storeShared.forgottenThreads.has(threadId))
    return;
  storeShared.cacheTimers.set(
    threadId,
    setTimeout(() => {
      storeShared.cacheTimers.delete(threadId);
      void saveThread(threadId);
    }, 1200),
  );
}

async function saveThread(threadId: string) {
  turnItems.flush(threadId);
  if (storeShared.forgetting || storeShared.forgottenThreads.has(threadId)) return;
  if (threadTarget(threadId).environmentId) return;
  const data = get().threadData[threadId];
  if (!data?.loaded || data.stale) return;
  await writeView(
    {
      v: 1,
      key: threadId,
      savedAt: Date.now(),
      thread: get().threads[threadId] ?? null,
      items: Object.values(data.items ?? {}),
      runs: Object.values(data.runs ?? {}),
      requests: Object.values(data.requests ?? {}),
      subagents: Object.values(data.subagents ?? {}),
      historyCursor: data.historyCursor ?? null,
      hasMoreHistory: data.hasMoreHistory === true,
      ...(data.usage ? { usage: data.usage } : {}),
    },
    storeShared.roomThreads.has(threadId) ? ROOM_VIEW_BYTES : undefined,
    storeShared.roomOfThread.has(threadId) ? `room:${storeShared.roomOfThread.get(threadId)}` : undefined,
  );
}

export function flushCache() {
  if (storeShared.forgetting) return;
  for (const [threadId, timer] of storeShared.cacheTimers) {
    clearTimeout(timer);
    storeShared.cacheTimers.delete(threadId);
    void saveThread(threadId);
  }
}

async function hydrateThread(threadId: string, generation: number) {
  if (get().threadData[threadId]?.loaded) return;
  const view = await readView(threadId);
  if (!view) {
    if (streamGenerations.get(threadId) === generation)
      patchThread(threadId, (data) => (data.loaded ? data : { ...data, copyChecked: true }));
    return;
  }
  if (
    get().threadData[threadId]?.loaded ||
    streamGenerations.get(threadId) !== generation ||
    storeShared.forgottenThreads.has(threadId)
  )
    return;
  if (view.thread && !get().threads[view.thread.id])
    set((s) => ({ threads: { ...s.threads, [view.thread!.id]: view.thread! } }));
  patchThread(threadId, (data) =>
    data.loaded
      ? data
      : {
          items: Object.fromEntries(
            view.items.flatMap((item) => (item && typeof item.id === "string" ? [[item.id, item] as const] : [])),
          ),
          runs: Object.fromEntries(
            view.runs.flatMap((run) => (run && typeof run.id === "string" ? [[run.id, run] as const] : [])),
          ),
          requests: Object.fromEntries(
            view.requests.flatMap((request) =>
              request && typeof request.id === "string" ? [[request.id, request] as const] : [],
            ),
          ),
          subagents: Object.fromEntries(
            view.subagents.flatMap((agent) =>
              agent && typeof agent.id === "string" ? [[agent.id, agent] as const] : [],
            ),
          ),
          loaded: true,
          stale: true,
          copyChecked: true,
          historyCursor: view.historyCursor,
          hasMoreHistory: view.hasMoreHistory,
          ...(view.usage ? { usage: parseFacts(view.usage) } : {}),
        },
  );
}

const olderLoads = new Set<string>();
export async function loadOlderMessages(threadId: string): Promise<boolean> {
  const data = get().threadData[threadId];
  if (!data?.hasMoreHistory || !data.historyCursor || data.stale || olderLoads.has(threadId)) return false;
  olderLoads.add(threadId);
  const generation = snapshotGenerations.get(threadId);
  try {
    const target = threadTarget(threadId);
    const page = await environmentHttp<{
      items?: { item: TurnItem }[];
      nextCursor?: string | null;
      hasMoreHistory?: boolean;
    }>(
      target.environmentId,
      `/api/orchestration/threads/${encodeURIComponent(target.threadId)}/history?cursor=${encodeURIComponent(data.historyCursor)}`,
    );
    // The chat was reloaded meanwhile, so this page no longer fits. The next call gets the right one.
    if (snapshotGenerations.get(threadId) !== generation) return true;
    turnItems.flush(threadId); // the live rows go in first: an older page never covers them
    const older = Object.fromEntries(
      (page.items ?? []).flatMap((row) => {
        const item = row?.item;
        return item && typeof item.id === "string" ? [[item.id, item]] : [];
      }),
    );
    if (page.hasMoreHistory !== true) completeThreads.add(threadId);
    patchThread(threadId, (d) => ({
      ...d,
      items: { ...older, ...d.items },
      historyCursor: page.nextCursor ?? null,
      hasMoreHistory: page.hasMoreHistory === true && typeof page.nextCursor === "string",
    }));
    return Object.keys(older).length > 0;
  } catch (error) {
    toast(error instanceof Error ? error.message : t("st.loadEarlierFailed"));
    return false;
  } finally {
    olderLoads.delete(threadId);
  }
}

export function watchThread(threadId: string, bounded = true) {
  const existing = threadSubs.get(threadId);
  if (existing) {
    existing.refs++;
    if (existing.bounded && !bounded) {
      existing.handle.cancel();
      existing.bounded = false;
      existing.handle = subscribedThread(threadId, false);
    }
  } else {
    const environmentId = threadTarget(threadId).environmentId;
    if (environmentId && !environmentReconnects.has(environmentId)) {
      environmentReconnects.add(environmentId);
      threadClient(threadId).onReconnect(() => {
        for (const [key, sub] of threadSubs)
          if (threadTarget(key).environmentId === environmentId && !sub.handle.live()) {
            sub.handle.cancel();
            sub.handle = subscribedThread(key, sub.bounded);
          }
      });
    }
    threadSubs.set(threadId, { handle: subscribedThread(threadId, bounded), refs: 1, bounded });
  }
  return () => {
    const sub = threadSubs.get(threadId);
    if (!sub) return;
    if (--sub.refs <= 0) {
      sub.handle.cancel();
      threadSubs.delete(threadId);
    }
  };
}

function subscribedThread(threadId: string, bounded: boolean) {
  const handle = openThreadStream(threadId, bounded);
  void handle.done.catch((error: unknown) => {
    if (threadSubs.get(threadId)?.handle !== handle) return;
    // An error with no words (`new Error("")`) is still a failure: an empty message would read as "no error" (falsy).
    const message = (error instanceof Error && error.message) || t("st.readFailed");
    const shown = pageShowsLoadError(threadId, useApp.getState().threadData[threadId]); // The page says it, with Try again
    // Still `loaded`: the chat shows what it has instead of a spinner that never ends.
    patchThread(threadId, (data) => ({ ...data, loaded: true, loadError: message }));
    if (!shown) toast(message);
  });
  return handle;
}

/** Retry on "Couldn't load this chat": forget the failure and open the conversation's stream again. */
export function retryThread(threadId: string) {
  patchThread(threadId, (data) => ({ ...data, loaded: false, loadError: undefined }));
  const sub = threadSubs.get(threadId);
  if (!sub) return;
  sub.handle.cancel();
  sub.handle = subscribedThread(threadId, sub.bounded);
}

export function resubscribeThreads() {
  for (const [threadId, sub] of threadSubs) {
    if (threadTarget(threadId).environmentId || sub.handle.live()) continue;
    sub.handle.cancel();
    sub.handle = subscribedThread(threadId, sub.bounded);
  }
}

export function conversationStatus(threadId: string, s = get()) {
  const thread = s.threads[threadId];
  const parent = thread?.lineage.parentThreadId;
  const data = parent ? s.threadData[parent] : undefined;
  const agent = [...Object.values(data?.items ?? {}), ...Object.values(data?.subagents ?? {})]
    .filter((item) => item.childThreadId === threadId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  return agentStatus({ thread, fallback: agent?.status, updatedAt: agent?.updatedAt });
}

export function botThreadStatus(bot: Pick<Bot, "mainThreadId">, threadId: string, s = get()) {
  const status = conversationStatus(threadId, s);
  return status === "completed" && threadId === bot.mainThreadId && s.settings?.beta?.settleBotThreads === true
    ? "idle"
    : status;
}

export function selectThread(bot: Bot, threadId: string, fromSearch = false) {
  set({
    selected: botReferenceKey(bot),
    selectedThreadId: threadId === bot.mainThreadId ? null : threadId,
    exchangeBotSlug: null,
    page: null,
    projectItemId: null,
    ...(fromSearch ? { dialog: null, searchResultRevision: get().searchResultRevision + 1 } : {}),
  });
  if (linkedOnly(threadId)) return;
  // Opening a chat in a hidden tab or behind a modal is not reading it.
  if (chatIsOnScreen(bot, threadId)) visitThread(threadId).catch(() => {});
  loadThreadFamily(threadId);
}

function chatIsOnScreen(bot: Bot, threadId: string): boolean {
  // A modal the store does not track (a file viewer, a consent prompt) covers the chat too.
  if (typeof document !== "undefined" && document.querySelector('[aria-modal="true"]')) return false;
  const visible = typeof document === "undefined" || document.visibilityState === "visible";
  const narrow = typeof matchMedia === "function" && matchMedia(MOBILE_LAYOUT_QUERY).matches;
  return chatOnScreen(get(), bot, threadId, { visible, narrow });
}

function visitThread(threadId: string) {
  return threadClient(threadId).dispatch({
    type: "thread.visit",
    threadId: threadTarget(threadId).threadId,
    visitedAt: new Date().toISOString(),
  });
}

export async function markThreadRead(threadId: string) {
  await visitThread(threadId);
  await reconcileThread(threadId);
}

/** Acknowledge the open chat only while it is visibly on screen; a hidden tab or a covering panel waits. */
export async function markVisibleThreadRead(): Promise<boolean> {
  const state = get();
  const selected = state.selected;
  const bot = selected
    ? (state.bots[selected] ??
      state.historicalBots[selected] ??
      Object.values({ ...state.bots, ...state.historicalBots }).find(
        (candidate) => `archived:${candidate.mainThreadId}` === selected,
      ))
    : undefined;
  const threadId = state.selectedThreadId ?? (bot ? botMainThreadKey(bot) : null);
  if (!bot || !threadId || !threadNeedsRead(state.threads[threadId]) || !chatIsOnScreen(bot, threadId)) return false;
  try {
    await markThreadRead(threadId);
    return true;
  } catch {
    return false;
  }
}

export async function markThreadUnread(threadId: string) {
  await threadClient(threadId).dispatch({ type: "thread.mark-unread", threadId: threadTarget(threadId).threadId });
}

const familyLoads = new Map<string, Promise<boolean>>();
/** Fetches a thread's family. Resolves false when the fetch failed (it never rejects), so a caller can retry. */ // The outcome
export function loadThreadFamily(threadId: string): Promise<boolean> {
  const pending = familyLoads.get(threadId);
  if (pending) return pending;
  const target = threadTarget(threadId);
  const before = get().threads;
  const request = threadClient(threadId)
    .call<{ threads: ThreadShell[] }>("orchestration.getThreadFamily", { threadId: target.threadId })
    .then((family) => {
      family.threads = family.threads.map((thread) => scopedShell(thread, target.environmentId));
      for (const thread of family.threads)
        if (target.environmentId || thread.lineage.relationshipToParent === "subagent")
          storeShared.familyThreadIds.add(thread.id);
      set((s) => {
        const threads = { ...s.threads };
        for (const thread of family.threads) {
          const current = threads[thread.id];
          // Shell updates can carry a new request state with the same thread timestamp.
          if (
            current?.updatedAt > thread.updatedAt ||
            (current !== before[thread.id] && (!current || current.updatedAt === thread.updatedAt))
          )
            continue;
          threads[thread.id] = thread;
        }
        return { threads };
      });
      return true;
    })
    .catch(() => false)
    .finally(() => {
      familyLoads.delete(threadId);
    });
  familyLoads.set(threadId, request);
  return request;
}

/** `onProgress` (#73): the fraction of the file sent, for a photo or a share somebody is watching. */
export async function uploadAttachment(
  original: File,
  environmentId?: string,
  onProgress?: (fraction: number) => void,
): Promise<Attachment> {
  const { file } = await reduceForModel(original); // #305: a photo over the model's limit goes smaller, not refused
  const type = file.type.startsWith("image/") ? "image" : "file";
  const { attachmentId, relativeUrl } = await environmentT3(environmentId).call("attachments.createUploadUrl", {
    type,
    name: file.name,
    mimeType: file.type || "application/octet-stream",
    sizeBytes: file.size,
  });
  const target = `${environmentPrefix(environmentId)}${relativeUrl}`;
  const headers = { "content-type": file.type || "application/octet-stream" };
  if (onProgress && typeof XMLHttpRequest !== "undefined") await postWithProgress(target, file, headers, onProgress);
  else {
    const res = await fetch(target, { method: "POST", body: file, headers });
    if (!res.ok) throw new Error(t("wd.uploadFailedCode", { status: res.status }));
  }
  return {
    type,
    id: attachmentId,
    ...(environmentId ? { environmentId } : {}),
    name: file.name,
    mimeType: file.type || "application/octet-stream",
    sizeBytes: file.size,
    previewUrl: type === "image" ? URL.createObjectURL(file) : undefined,
  };
}

export async function sendMessage(
  slug: string,
  text: string,
  attachments: Attachment[] = [],
  threadId = get().bots[slug]?.mainThreadId,
  messageId = uuid(),
  fresh = false,
) {
  if (!threadId) throw new Error(t("st.noConversation"));
  if (attachments.some((attachment) => attachment.environmentId !== threadTarget(threadId).environmentId))
    throw new Error(t("st.attachMachine"));
  if ((typeof navigator !== "undefined" && navigator.onLine === false) || get().offline) {
    queueOutboxMessage({ id: messageId, threadId, text, attachments, fresh });
    toast(t("st.offlineQueued"));
    return;
  }
  await dispatchMessage(threadId, text, attachments, messageId, fresh);
}

async function dispatchMessage(
  threadId: string,
  text: string,
  attachments: Attachment[],
  messageId: string,
  fresh: boolean,
  replay = false,
  queue = false,
) {
  await ensureAccessBeforeSend(threadId, { replay }); // a thread whose mode drifted from its bot's level is repaired first (a replay always asks); if it can't be, nothing is sent
  if (!threadTarget(threadId).environmentId)
    await readyForAnswer(threadId).catch((error: unknown) => {
      // (#423) on its reserve model, or back; held as one whose access isn't right yet: it stays in the composer, or the outbox
      throw error instanceof ReserveHold ? new AccessNotApplied(error.message) : error;
    });
  const effort = get().threads[threadId]?.modelSelection?.options?.find((o) => o.id === "effort")?.value;
  const body = effort === "ultrathink" && text && !/^ultrathink:/i.test(text) ? `Ultrathink: ${text}` : text;
  await threadClient(threadId).dispatch(
    {
      commandId: messageId,
      type: "message.dispatch",
      threadId: threadTarget(threadId).threadId,
      messageId,
      text: body,
      attachments: attachments.map(({ previewUrl: _p, environmentId: _environment, ...a }) => a),
      createdBy: "user",
      creationSource: "web",
      ...(queue || summarizing(threadId)
        ? { deliveryIntent: "auto", explicitQueue: true, dispatchMode: { type: "queue_after_active" } }
        : { deliveryIntent: "steer", dispatchMode: { type: "start_immediately" } }), // T3 refuses to steer a compaction, so a message sent while it runs waits its turn (#65)
      ...(fresh ? { freshContext: true } : {}),
    },
    { timeoutMs: 30_000 },
  );
}

/**
 * (#204) The answer to a card a bot drew: an ordinary message (same access level, same machine) under the id the card gives
 * it, waiting in the queue when the bot is busy. Offline it fails instead of going to the outbox: the card says it wasn't sent.
 */
export async function sendCardAnswer(threadId: string, text: string, messageId: string) {
  const state = get();
  if ((typeof navigator !== "undefined" && navigator.onLine === false) || state.offline) throw new Error("offline");
  const shell = state.threads[threadId];
  const busy =
    !!shell?.activeRunId ||
    ["preparing", "starting", "running", "waiting"].includes(shell?.activityRunStatus ?? shell?.status ?? "") ||
    Object.values(state.threadData[threadId]?.runs ?? {}).some((run) => isActiveRun(run));
  await dispatchMessage(threadId, text, [], messageId, false, false, busy);
}

/** T3 is writing this chat's summary (its `/compact` turn is still running). */
function summarizing(threadId: string) {
  const data = get().threadData[threadId];
  return !!data && summarizingOf(Object.values(data.items ?? {}), Object.values(data.runs ?? {})).state === "running";
}

/**
 * "Summarize and continue" is T3's own compaction: a user message that says only `/compact` makes T3 run the
 * provider's compaction as a turn of its own (Claude's `/compact`, Codex's `thread/compact/start`, ...), leaves a
 * `compaction` item with the token counts before and after, and keeps every message. Nothing is steered into a turn that
 * is running (T3 refuses), so the caller only asks while the chat is idle.
 */
export async function compactThread(threadId: string) {
  liveOnly(threadId);
  if (summarizing(threadId) || compactSent(threadId)) return;
  // A routine or another bot can start a turn between the render and the click: the UI's "busy" is not enough.
  const data = get().threadData[threadId];
  if (Object.values(data?.runs ?? {}).some((run) => isActiveRun(run))) throw new Error(t("st.summarizeWait"));
  const messageId = uuid();
  compacts.set(threadId, { messageId, at: Date.now() });
  try {
    await ensureAccessBeforeSend(threadId, { replay: false });
    await threadClient(threadId).dispatch(
      {
        commandId: messageId,
        type: "message.dispatch",
        threadId: threadTarget(threadId).threadId,
        messageId,
        text: "/compact",
        attachments: [],
        createdBy: "user",
        creationSource: "web",
        deliveryIntent: "auto",
        dispatchMode: { type: "start_immediately" },
      },
      { timeoutMs: 30_000 },
    );
  } catch (error) {
    compacts.delete(threadId);
    throw error;
  }
}

/** The `/compact` this device sent per chat, until the stream brings it back (or a minute passes). */
const compacts = new Map<string, { messageId: string; at: number }>();
function compactSent(threadId: string) {
  const sent = compacts.get(threadId);
  if (!sent) return false;
  const echoed = Object.values(get().threadData[threadId]?.items ?? {}).some(
    (item) => item.messageId === sent.messageId,
  );
  if (echoed || Date.now() - sent.at > 60_000) compacts.delete(threadId);
  return compacts.has(threadId);
}

// One pass at a time, and the pass that ran says what it held; a caller that joins it must not reset that.
let outboxPass: Promise<number> | undefined;
export async function flushPendingOutbox() {
  if (get().connection !== "open" || get().offline || navigator.onLine === false) return 0;
  return (outboxPass ??= (async () => {
    const held: AccessNotApplied[] = []; // An entry whose repair failed stays queued and holds back only its own thread
    const sent = await flushOutbox(
      (entry) =>
        dispatchMessage(entry.threadId, entry.text, entry.attachments, entry.id, entry.fresh, true).catch((error) => {
          if (error instanceof AccessNotApplied) held.push(error);
          throw error;
        }),
      (error) => error instanceof AccessNotApplied,
    );
    holdBack(held, () => void flushPendingOutbox()); // Says why, and tries again later
    void import("../lib/shareQueue").then((queue) => queue.flushQueuedShares()).catch(() => {}); // a share queued offline goes with the same reconnect (#73)
    return sent;
  })().finally(() => {
    outboxPass = undefined;
  }));
}

export async function interrupt(threadId: string, only?: string) {
  // `only`: stop that run, never whichever is going by now (#57)
  const t = get().threads[threadId];
  const runId = only ?? t?.activeRunId ?? t?.latestRunId;
  if (runId)
    await threadClient(threadId).dispatch({
      type: "run.interrupt",
      threadId: threadTarget(threadId).threadId,
      runId,
      reason: STOPPED_BY_PERSON,
    });
}

export function canStartFresh(threadId: string | null, state = get()) {
  return !!threadId && state.runtimeFeatures.freshContext && !threadTarget(threadId).environmentId;
}

export async function forceStopThread(threadId: string, runId: string) {
  const result = await threadClient(threadId).call<{ outcome?: string; sharedWithThreadIds?: string[] }>(
    "orchestration.forceStopThread",
    { threadId: threadTarget(threadId).threadId, runId },
  );
  if (result?.outcome === "releasing") toast(t("st.stoppedReleasing"));
  else if (result?.outcome === "shared") toast(t("st.stoppedShared"));
}

function liveOnly(threadId: string) {
  if (get().threadData[threadId]?.stale) throw new Error(t("st.savedCopy"));
}

export async function respondRequest(
  threadId: string,
  requestId: string,
  decision: "accept" | "acceptForSession" | "acceptAlways" | "decline" | "cancel",
) {
  liveOnly(threadId);
  await threadClient(threadId).dispatch({
    type: "runtime-request.respond",
    threadId: threadTarget(threadId).threadId,
    requestId,
    decision,
  });
}

/** `files`: the files that go with the answer, by question id. Only for a T3 that takes them (`runtimeFeatures.questionAttachments`). */
export async function answerQuestion(
  threadId: string,
  requestId: string,
  answers: Record<string, unknown>,
  files?: Record<string, Attachment[]>,
) {
  liveOnly(threadId);
  const attachmentsByQuestionId = Object.fromEntries(
    Object.entries(files ?? {})
      .filter(([, list]) => list.length > 0)
      .map(([id, list]) => [id, list.map(({ previewUrl: _preview, environmentId: _environment, ...file }) => file)]),
  );
  await threadClient(threadId).dispatch({
    type: "runtime-request.respond",
    threadId: threadTarget(threadId).threadId,
    requestId,
    answers,
    ...(Object.keys(attachmentsByQuestionId).length ? { attachmentsByQuestionId } : {}),
  });
}

export async function dismissQuestion(threadId: string, requestId: string) {
  liveOnly(threadId);
  await threadClient(threadId).dispatch({
    type: "thread.user-input.dismiss",
    threadId: threadTarget(threadId).threadId,
    requestId,
  });
}

/** `secret` answers a card without fields; `values` (field name → value) answers one with fields. */
export async function answerSecret(
  threadId: string,
  turnItemId: string,
  answer: string | Record<string, string> | null,
) {
  liveOnly(threadId);
  await threadClient(threadId).call("secrets.answerRequest", {
    threadId: threadTarget(threadId).threadId,
    turnItemId,
    answer:
      answer === null
        ? { type: "decline" }
        : typeof answer === "string"
          ? { type: "save", secret: answer }
          : { type: "save", values: answer },
  });
}

export async function assetUrl(resource: Record<string, unknown>, environmentId?: string) {
  const target = typeof resource.threadId === "string" ? threadTarget(resource.threadId) : null;
  if (environmentId && target?.environmentId && environmentId !== target.environmentId)
    throw new Error(t("st.otherMachine"));
  const scope = environmentId ?? target?.environmentId;
  const { relativeUrl } = await environmentT3(scope).call("assets.createUrl", {
    resource: target ? { ...resource, threadId: target.threadId } : resource,
  });
  return `${environmentPrefix(scope)}${relativeUrl}`; // T3 signed it: it opens with no ticket (#245)
}

export async function listFiles(
  cwd: string,
  directoryPath?: string,
  environmentId?: string,
): Promise<{ entries: { path: string; kind: string }[]; truncated: boolean } | null> {
  return environmentT3(environmentId)
    .call("projects.listEntries", directoryPath ? { cwd, directoryPath } : { cwd })
    .catch(() => null);
}

export async function readFile(cwd: string, relativePath: string, environmentId?: string): Promise<string | null> {
  const r = await environmentT3(environmentId)
    .call("projects.readFile", { cwd, relativePath, allowMissing: true })
    .catch(() => null);
  return r?.contents ?? null;
}

export function selectEnvironmentThread(bot: Bot, target: ThreadTarget) {
  selectThread(bot, threadKey(target));
}
export async function setThreadDone(threadId: string, done: boolean) {
  await threadClient(threadId).dispatch({
    type: done ? "thread.settle" : "thread.unsettle",
    threadId: threadTarget(threadId).threadId,
    ...(!done ? { reason: "user" } : {}),
  });
  await reconcileThread(threadId);
}
export async function setThreadAutoSettle(threadId: string, enabled: boolean) {
  await threadClient(threadId).dispatch({
    type: "thread.auto-settle.set",
    threadId: threadTarget(threadId).threadId,
    enabled,
  });
  await reconcileThread(threadId);
}
export async function snoozeThread(threadId: string, snoozedUntil: string | null) {
  if (snoozedUntil && (!Number.isFinite(Date.parse(snoozedUntil)) || Date.parse(snoozedUntil) <= Date.now()))
    throw new Error(t("st.snoozePast"));
  await threadClient(threadId).dispatch({
    type: snoozedUntil ? "thread.snooze" : "thread.unsnooze",
    threadId: threadTarget(threadId).threadId,
    ...(snoozedUntil ? { snoozedUntil } : { reason: "user" }),
  });
  await reconcileThread(threadId);
}
export async function reconcileThread(key: string) {
  // a chat the gateway reopened is read back here
  const target = threadTarget(key);
  const projection = await threadClient(key).call<{ thread: ThreadShell }>("orchestration.getThreadProjection", {
    threadId: target.threadId,
  });
  const thread = scopedShell(projection.thread, target.environmentId);
  set((s) => {
    const archivedThreads = { ...s.archivedThreads };
    if (thread.archivedAt) archivedThreads[key] = thread;
    else delete archivedThreads[key];
    return { archivedThreads, threads: { ...s.threads, [key]: thread } };
  });
}
export async function archiveThread(threadId: string, archived: boolean) {
  await threadClient(threadId).dispatch({
    type: archived ? "thread.archive" : "thread.unarchive",
    threadId: threadTarget(threadId).threadId,
  });
  await reconcileThread(threadId);
}
export async function loadArchivedThreads() {
  try {
    const snapshot = await t3.call<{ threads: ThreadShell[]; projects: ProjectShell[] }>(
      "orchestration.getArchivedShellSnapshot",
      {},
    );
    const archivedThreads = Object.fromEntries(
      listedThreads(snapshot.threads)
        .filter((t) => !isDrawingJob(t))
        .map((t) => [t.id, t]),
    );
    set((s) => ({
      archiveError: null,
      archivedThreads: {
        ...Object.fromEntries(Object.entries(s.archivedThreads).filter(([id]) => !!threadTarget(id).environmentId)),
        ...archivedThreads,
      },
      threads: {
        ...Object.fromEntries(
          Object.entries(s.threads).filter(([id, t]) => !!threadTarget(id).environmentId || !t.archivedAt),
        ),
        ...archivedThreads,
      },
      projects: { ...s.projects, ...Object.fromEntries(snapshot.projects.map((p) => [p.id, p])) },
    }));
    schedulePreviews(); // Archived chats show their last message on All chats too
  } catch (error) {
    set({ archiveError: error instanceof Error ? error.message : t("st.archiveFailed") });
  }
}
export async function loadOlderDone() {
  if (!get().runtimeFeatures.shellOlderSettled) throw new Error(t("st.noOlderDone"));
  const page = await t3.call<{ threads: ThreadShell[] }>("orchestration.getOlderSettledThreads", {
    before: get().olderSettledCursor ?? { settledAt: new Date().toISOString() },
    limit: 30,
  });
  const listed = listedThreads(page.threads);
  for (const t of listed) storeShared.familyThreadIds.add(t.id);
  const last = page.threads.at(-1);
  set((s) => ({
    threads: { ...s.threads, ...Object.fromEntries(listed.map((t) => [t.id, t])) },
    olderSettledCursor: last?.settledAt ? { settledAt: last.settledAt, threadId: last.id } : s.olderSettledCursor,
  }));
  return page.threads.length;
}
export function threadArrives(threadId: string, timeoutMs = 10_000) {
  if (get().threads[threadId]) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    const finish = (arrived: boolean) => {
      clearTimeout(timer);
      stop();
      resolve(arrived);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    const stop = useApp.subscribe((state) => {
      if (state.threads[threadId]) finish(true);
    });
  });
}

let sideChatStarting = false;
export async function startSideChat(bot: Bot, parentThreadId: string, prompt = "") {
  if (sideChatStarting) return false;
  if (!get().runtimeFeatures.sideChats || !canStartSideChat(get().threads[parentThreadId])) {
    toast(t("st.noSideChats"));
    return false;
  }
  sideChatStarting = true;
  const threadId = uuid();
  const discard = () => void t3.dispatch({ type: "thread.delete", threadId, onlyIfUnused: true }).catch(() => {});
  try {
    await t3.dispatch(
      {
        type: "thread.fork",
        createdBy: "user",
        creationSource: "web",
        sourceThreadId: parentThreadId,
        targetThreadId: threadId,
        sourcePoint: { type: "latest_stable" },
        sideChat: true,
        title: sideChatTitle(prompt),
      },
      { timeoutMs: 30_000 },
    );
    if (!(await threadArrives(threadId))) throw new Error(t("st.sideChatLost"));
    if (prompt) await sendMessage(bot.slug, prompt, [], threadId);
    set({ sideChat: { parentThreadId, threadId } });
    return true;
  } catch (error) {
    discard();
    toast(error instanceof Error ? error.message : t("st.sideChatFailed"));
    return false;
  } finally {
    sideChatStarting = false;
  }
}

export function openSideChat(parentThreadId: string, threadId: string) {
  set({ sideChat: { parentThreadId, threadId } });
  void markThreadRead(threadId).catch(() => {});
}

export function closeSideChat() {
  const open = get().sideChat;
  if (!open) return;
  set({ sideChat: null });
  if (!get().threads[open.threadId]) return;
  void markThreadRead(open.threadId).catch(() => {});
  void t3.dispatch({ type: "thread.delete", threadId: open.threadId, onlyIfUnused: true }).catch(() => {});
}

export async function bringBackSideChat(threadId: string, parentThreadId: string, runId: string) {
  await t3.dispatch({
    type: "thread.merge_back",
    createdBy: "user",
    creationSource: "web",
    sourceThreadId: threadId,
    targetThreadId: parentThreadId,
    sourcePoint: { type: "run", runId },
  });
}

export async function deleteSideChat(threadId: string) {
  await t3.dispatch({ type: "thread.delete", threadId });
  forgetThreadCopy([threadId]);
  forgetChatAside([threadId]); // (#227) the draft a question put aside
  if (get().sideChat?.threadId === threadId) set({ sideChat: null });
}

export async function navigateSearchHit(bot: Bot, hit: { threadId: string; messageId?: string; query: string }) {
  selectThread(bot, hit.threadId, true);
  const projection = await threadClient(hit.threadId).call<{
    turnItems: TurnItem[];
    visibleTurnItems?: { item: TurnItem }[];
  }>("orchestration.getThreadProjection", { threadId: threadTarget(hit.threadId).threadId });
  const current = () =>
    get().selected === botReferenceKey(bot) &&
    (get().selectedThreadId ?? bot.mainThreadId) === hit.threadId &&
    get().dialog !== "search";
  if (!current()) return;
  const items = projection.visibleTurnItems?.map((row) => row.item) ?? projection.turnItems;
  let entryId = hit.messageId
    ? items.find((item) => item.id === hit.messageId || item.messageId === hit.messageId)?.id
    : undefined;
  if (!entryId && get().runtimeFeatures.threadFind) {
    const result = await threadClient(hit.threadId).call<{ match: { entryId: string } | null }>(
      "orchestration.searchThread",
      { threadId: threadTarget(hit.threadId).threadId, query: hit.query },
    );
    entryId = result.match?.entryId;
  }
  if (!entryId) {
    toast(t("st.entryUnknown"));
    return;
  }
  const id = entryId;
  for (let wait = 0; wait < 100 && !get().threadData[hit.threadId]?.loaded; wait++)
    await new Promise((resolve) => setTimeout(resolve, 100));
  for (
    let page = 0;
    page < 50 &&
    current() &&
    !get().threadData[hit.threadId]?.items[id] &&
    get().threadData[hit.threadId]?.hasMoreHistory;
    page++
  ) {
    if (!(await loadOlderMessages(hit.threadId))) break;
  }
  const observer = new MutationObserver(reveal);
  const timer = setTimeout(() => {
    observer.disconnect();
    toast(t("st.entryHidden"));
  }, 10000);
  function reveal() {
    if (!current()) {
      observer.disconnect();
      clearTimeout(timer);
      return;
    }
    const entries = Array.from(document.querySelectorAll<HTMLElement>("[data-chat-entry]"));
    const element = entries.find((entry) => entry.dataset.chatEntry === id);
    if (element) {
      element.closest(".chat-scroller")?.dispatchEvent(new Event("chat-search-reveal"));
      const bubble = element.querySelector<HTMLElement>(".bubble");
      const target = bubble ?? (element.firstElementChild instanceof HTMLElement ? element.firstElementChild : element);
      target.scrollIntoView({ block: "center" });
      target.animate(
        [{ backgroundColor: "var(--bg-active)" }, { backgroundColor: getComputedStyle(target).backgroundColor }],
        { duration: 1800 },
      );
      observer.disconnect();
      clearTimeout(timer);
    } else {
      const earlier = Array.from(document.querySelectorAll<HTMLButtonElement>(".chat-messages button")).find(
        (button) => button.textContent === t("convo.loadEarlier"),
      );
      earlier?.click();
    }
  }
  observer.observe(document.body, { childList: true, subtree: true });
  reveal();
}
