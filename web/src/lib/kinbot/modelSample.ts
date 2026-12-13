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
export function startSample(bot: Bot, selection: ModelSelection, steps: SampleSteps = realSteps): Promise<void> {
  const key = sampleKey(bot.slug, selection);
  const known = running.get(key);
  if (known) return known;
  publish(key, { status: "running" });
  const job = (canSample(bot) ? runSample(bot, selection, steps) : Promise.reject(new Error("unavailable")))
    .then((text) => publish(key, { status: "done", text }))
    .catch(() => publish(key, { status: "failed" }))
    .finally(() => void running.delete(key));
  running.set(key, job);
  return job;
}

/** What the example needs from T3 and the app; the tests give it fakes. */
export type SampleSteps = {
  dispatch: (command: Record<string, unknown>, options?: { timeoutMs?: number }) => Promise<unknown>;
  send: (slug: string, text: string, threadId: string) => Promise<unknown>;
  waitUntilDone: (threadId: string) => Promise<void>;
  isSideChat: (threadId: string) => boolean;
  turnItems: (threadId: string) => Promise<readonly TurnItem[]>;
  stopIfRunning: (threadId: string) => Promise<void>;
  newId: () => string;
};

const realSteps: SampleSteps = {
  dispatch: (command, options) => t3.dispatch(command as never, options),
  send: (slug, text, threadId) => sendMessage(slug, text, [], threadId),
  waitUntilDone: finished,
  isSideChat: (threadId) => {
    const thread = useApp.getState().threads[threadId];
    return !!thread && isSideChat(thread);
  },
  turnItems: async (threadId) =>
    (
      await threadClient(threadId).call<{ turnItems?: TurnItem[] }>("orchestration.getThreadProjection", {
        threadId: threadTarget(threadId).threadId,
      })
    ).turnItems ?? [],
  stopIfRunning: async (threadId) => {
    if (useApp.getState().threads[threadId]?.activeRunId) await interrupt(threadId).catch(() => {});
  },
  newId: uuid,
};

/** The whole exchange: an empty archived job, a hidden side chat of it, one question, the answer, and both gone again. */
export async function runSample(
  bot: Pick<Bot, "slug" | "projectId">,
  selection: ModelSelection,
  steps: SampleSteps = realSteps,
): Promise<string> {
  const jobId = steps.newId();
  const threadId = steps.newId();
  const actor = { createdBy: "user", creationSource: "web" };
  const cleanup = async () => {
    await steps.stopIfRunning(threadId);
    await steps.dispatch({ type: "thread.delete", threadId }).catch(() => {});
    await steps.dispatch({ type: "thread.delete", threadId: jobId }).catch(() => {});
  };
  try {
    await steps.dispatch(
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
    await steps.dispatch({ type: "thread.archive", threadId: jobId });
    await steps.dispatch(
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
    await steps.send(bot.slug, samplePrompt(), threadId);
    await steps.waitUntilDone(threadId);
    if (!steps.isSideChat(threadId)) throw new Error("lost");
    const text = lastAnswer(await steps.turnItems(threadId));
    if (!text) throw new Error("empty");
    return text;
  } finally {
    await cleanup();
  }
}
