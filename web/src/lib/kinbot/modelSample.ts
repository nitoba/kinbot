// "See an example" in the warning before a bot changes model (issue #305): the bot's own instructions, read by the model that
// is about to take over, answering one small fixed request. It is a hidden side chat of an empty, archived thread in the
// bot's project (the way "Draw it" runs, lib/avatarDrawing.ts), so nothing lands in the bot's chat and nothing is saved; both
// threads are deleted once the answer is read. It runs where nothing happens by itself (approval required) and is told to
// use no tools; a model that still asks for one just gets no answer, and the person sees "Couldn't write an example".
// One answer per bot and model is kept for as long as the page lives.
import { useSyncExternalStore } from "react";
import { t } from "../i18n";
import { isSideChat, threadBusy } from "../sideChats";
import { t3, uuid } from "../t3";
import type { Bot, ModelSelection, TurnItem } from "../types";
import { interrupt, sendMessage, threadClient, threadTarget, useApp } from "../../store";

export type Sample =
  { status: "idle" } | { status: "running" } | { status: "done"; text: string } | { status: "failed" };
const IDLE: Sample = { status: "idle" };
const WAIT_MS = 90_000;
const SAMPLE_JOB_TITLE = "Model example job"; // i18n-ok: read by T3 and by us, never shown
const SAMPLE_TITLE = "Model example"; // i18n-ok

export const sampleKey = (botSlug: string, selection: ModelSelection) =>
  `${botSlug}|${selection.instanceId}|${selection.model}`;

const samples = new Map<string, Sample>();
const listeners = new Set<() => void>();
const publish = (key: string, sample: Sample) => {
  samples.set(key, sample);
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const useSample = (key: string): Sample =>
  useSyncExternalStore(
    subscribe,
    () => samples.get(key) ?? IDLE,
    () => IDLE,
  );

/** Whether this app can run the example: side chats, and a bot that has a project. */
export const canSample = (bot: Bot) => !!bot.projectId && useApp.getState().runtimeFeatures.sideChats;

/** The words the model is asked to answer in: plain, in the person's language, no tools. */
export const samplePrompt = () => t("modelWarn.samplePrompt");

/** The last thing the assistant said in a thread's turn items, or null when it said nothing. */
export function lastAnswer(items: readonly TurnItem[]): string | null {
  const reply = items
    .toReversed()
    .find((item) => item.type === "assistant_message" && typeof item.text === "string" && item.text.trim());
  const text = typeof reply?.text === "string" ? reply.text.trim().replace(/\n{3,}/g, "\n\n") : "";
  return text ? (text.length > 700 ? `${text.slice(0, 699).trimEnd()}…` : text) : null;
}

/** Resolves when the thread has finished a run (or is gone), rejects when it takes too long. */
function finished(threadId: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const check = () => {
      const thread = useApp.getState().threads[threadId];
      if (thread?.latestRunId && !threadBusy(thread) && (thread.activityRunStatus ?? thread.status) !== "queued") {
        done();
        resolve();
      }
    };
    const timer = setTimeout(() => {
      done();
      reject(new Error("timeout"));
    }, WAIT_MS);
    const stop = useApp.subscribe(check);
    const done = () => {
      clearTimeout(timer);
      stop();
    };
    check();
  });
}

const running = new Map<string, Promise<void>>();

/** Asks the model once. A second ask while one runs waits for the same answer. */
export function startSample(bot: Bot, selection: ModelSelection): Promise<void> {
  const key = sampleKey(bot.slug, selection);
  const known = running.get(key);
  if (known) return known;
  publish(key, { status: "running" });
  const job = run(bot, selection)
    .then((text) => publish(key, { status: "done", text }))
    .catch(() => publish(key, { status: "failed" }))
    .finally(() => void running.delete(key));
  running.set(key, job);
  return job;
}

async function run(bot: Bot, selection: ModelSelection): Promise<string> {
  if (!canSample(bot)) throw new Error("unavailable");
  const jobId = uuid();
  const threadId = uuid();
  const actor = { createdBy: "user", creationSource: "web" };
  const cleanup = async () => {
    if (useApp.getState().threads[threadId]?.activeRunId) await interrupt(threadId).catch(() => {});
    await t3.dispatch({ type: "thread.delete", threadId }).catch(() => {});
    await t3.dispatch({ type: "thread.delete", threadId: jobId }).catch(() => {});
  };
  try {
    await t3.dispatch(
      {
        type: "thread.create",
        ...actor,
        threadId: jobId,
        projectId: bot.projectId,
        title: SAMPLE_JOB_TITLE,
        modelSelection: selection,
        runtimeMode: "approval-required",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      },
      { timeoutMs: 30_000 },
    );
    await t3.dispatch({ type: "thread.archive", threadId: jobId });
    await t3.dispatch(
      {
        type: "thread.fork",
        ...actor,
        sourceThreadId: jobId,
        targetThreadId: threadId,
        sourcePoint: { type: "latest_stable" },
        sideChat: true,
        title: SAMPLE_TITLE,
      },
      { timeoutMs: 30_000 },
    );
    await sendMessage(bot.slug, samplePrompt(), [], threadId);
    await finished(threadId);
    const thread = useApp.getState().threads[threadId];
    if (!thread || !isSideChat(thread)) throw new Error("lost");
    const projection = await threadClient(threadId).call<{ turnItems?: TurnItem[] }>(
      "orchestration.getThreadProjection",
      { threadId: threadTarget(threadId).threadId },
    );
    const text = lastAnswer(projection.turnItems ?? []);
    if (!text) throw new Error("empty");
    return text;
  } finally {
    void cleanup();
  }
}
