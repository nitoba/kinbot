// fork: the `never-silent` fixture scenario (#57). Alpha has three chats: "Inbox summary" ended its turn with nothing written
// (the conversation says "Alpha finished without replying", with Try again), "Quarterly report" has run for three hours with
// nothing since its first step (the watchdog says it may be stuck: a Needs you item with Try again and Stop, and a face in a
// stuck mood), and "Weekly plan" is an ordinary finished chat to compare with. `run.interrupt` (Stop, and the first half of Try
// again on a stuck run) ends the run; a message sent again is the fake T3's usual scripted run, kept once by its command id.
import type {
  FixtureInteractions,
  FixtureItem,
  FixtureModel,
  FixtureRun,
  FixtureThread,
} from "./fixture-scenarios.mts";

const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();

export function seedNeverSilent({
  threads,
  items,
  runs,
  model,
}: {
  threads: FixtureThread[];
  items: Map<string, FixtureItem[]>;
  runs: Map<string, FixtureRun[]>;
  model: FixtureModel;
}) {
  const alpha = threads.find((thread) => thread.id === "thread-alpha")!;
  const chat = (id: string, title: string, seconds: number, extra: Partial<FixtureThread> = {}) => {
    const thread: FixtureThread = {
      ...alpha,
      id,
      title,
      tags: ["kinbot:chat"],
      pendingRuntimeRequest: null,
      pinnedAt: null,
      archivedAt: null,
      status: "idle",
      activeRunId: null,
      latestRunId: null,
      modelSelection: model,
      latestVisibleMessage: null,
      lastVisitedAt: ago(seconds - 60),
      createdAt: ago(seconds + 600),
      updatedAt: ago(seconds),
      latestUserMessageAt: ago(seconds + 30),
      latestRunCompletedAt: ago(seconds),
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
      ...extra,
    };
    threads.push(thread);
    items.set(id, []);
    runs.set(id, []);
    return thread;
  };
  const add = (
    threadId: string,
    ordinal: number,
    type: string,
    seconds: number,
    extra: Partial<FixtureItem> & object,
  ) => {
    const at = ago(seconds);
    items.get(threadId)!.push({
      id: `${threadId}-${ordinal}`,
      threadId,
      ordinal,
      type,
      runId: null,
      status: "completed",
      title: null,
      startedAt: at,
      completedAt: at,
      updatedAt: at,
      parentItemId: null,
      ...extra,
    } as FixtureItem);
  };
  const run = (
    threadId: string,
    id: string,
    status: string,
    startedSecondsAgo: number,
    endedSecondsAgo: number | null,
  ) => {
    const entry = {
      id,
      threadId,
      ordinal: 1,
      status,
      requestedAt: ago(startedSecondsAgo),
      startedAt: ago(startedSecondsAgo),
      completedAt: endedSecondsAgo === null ? null : ago(endedSecondsAgo),
      modelSelection: model,
      userMessageId: `${id}-message`,
    } as FixtureRun;
    runs.get(threadId)!.push(entry);
    return entry;
  };
  const person = (threadId: string, runId: string, text: string, seconds: number) =>
    add(threadId, 1, "user_message", seconds, {
      runId,
      messageId: `${runId}-message`,
      createdBy: "user",
      creationSource: "web",
      attachments: [],
      text,
    });

  // A turn that ended with nothing written.
  const empty = chat("thread-silent-empty", "Inbox summary", 120);
  person(empty.id, "silent-empty-1", "Summarise my inbox for today.", 150);
  run(empty.id, "silent-empty-1", "completed", 150, 120);
  Object.assign(empty, { latestRunId: "silent-empty-1", latestRunStartedAt: ago(150) });

  // A run that began three hours ago and has said nothing since its first step.
  const stuck = chat("thread-silent-stuck", "Quarterly report", 3 * 3600, {
    status: "running",
    activityRunStatus: "running",
    activeRunId: "silent-stuck-1",
    latestRunId: "silent-stuck-1",
    latestRunCompletedAt: null,
  });
  person(stuck.id, "silent-stuck-1", "Draft the quarterly report from the sales spreadsheets.", 3 * 3600 + 30);
  add(stuck.id, 2, "command_execution", 3 * 3600, {
    runId: "silent-stuck-1",
    title: "Read sales-q3.xlsx",
    input: "xlsx2csv sales-q3.xlsx",
  });
  run(stuck.id, "silent-stuck-1", "running", 3 * 3600 + 30, null);
  Object.assign(stuck, { latestRunStartedAt: ago(3 * 3600 + 30) });

  // An ordinary finished chat.
  const fine = chat("thread-silent-fine", "Weekly plan", 900);
  person(fine.id, "silent-fine-1", "Plan my week around the dentist on Tuesday.", 960);
  add(fine.id, 2, "assistant_message", 900, {
    runId: "silent-fine-1",
    messageId: "silent-fine-reply",
    text: "Done. Tuesday morning is clear until the dentist at 3; I put the deep work on Wednesday.",
  });
  run(fine.id, "silent-fine-1", "completed", 960, 900);

  const calls: { type: string; threadId: string }[] = [];
  return {
    requests: new Map(),
    inspect: () => ({ fixtureOnly: true, scenario: "never-silent", calls }),
    armFailure: () => false,
    respond(tag: string, payload: { type?: string; threadId?: string; runId?: string }) {
      if (tag !== "orchestration.dispatchCommand" || payload.type !== "run.interrupt") return null;
      const thread = threads.find((entry) => entry.id === payload.threadId);
      const stopped = runs.get(payload.threadId ?? "")?.find((entry) => entry.id === payload.runId);
      if (!thread || !stopped) return { error: "Unknown fixture run" };
      calls.push({ type: payload.type, threadId: thread.id });
      Object.assign(stopped, { status: "interrupted", completedAt: ago(0) });
      Object.assign(thread, {
        status: "idle",
        activityRunStatus: null,
        activeRunId: null,
        latestRunCompletedAt: ago(0),
        updatedAt: ago(0),
      });
      return { ok: true };
    },
  } satisfies FixtureInteractions;
}
