// A scripted T3 and a room that already has its threads, for the tests of people in rooms (room-people-turn.test.mts). The same
// fake room-turn.test.mts uses: dispatch records the command, and each thread's run is completed by the test.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRooms, validateMembers, type Room } from "./rooms.mts";
import { realT3 } from "../scripts/t3-methods.mts";

export const roster = [
  { slug: "alpha", name: "Alpha" },
  { slug: "beta", name: "Beta" },
];
export const bots = new Map(
  roster.map((bot) => [bot.slug, { ...bot, projectId: `project-${bot.slug}`, mainThreadId: `main-${bot.slug}` }]),
);

/** A scripted T3: dispatch records the command, and each thread's run is completed by the test. */
export function fakeRuntime() {
  const dispatched: any[] = [];
  const launches: any[] = [];
  const runs = new Map<string, { messageId: string; runId: string; status: string; text: string }>();
  /** Runs that arrive after the dispatched one: the wake-ups a delegated child's completion starts. */
  const extraRuns = new Map<
    string,
    { id: string; status: string; userMessageId: string; ordinal: number; completedAt: string }[]
  >();
  /** Every completed reply per thread, oldest first: the room reads them as history. */
  const items = new Map<string, any[]>();
  let counter = 0;
  let wakes = 0;
  return realT3({
    dispatched,
    launches,
    runs,
    async dispatch(command: any) {
      dispatched.push(command);
      if (command.type === "message.dispatch") {
        counter += 1;
        runs.set(command.threadId, {
          messageId: command.messageId,
          runId: `run-${counter}`,
          status: "running",
          text: "",
        });
        // T3 claims a copy of every pending upload for the thread it dispatches to.
        const claimed = (command.attachments ?? []).map((attachment: any) => ({
          ...attachment,
          id: `${command.threadId}-${attachment.id}`,
        }));
        items.set(command.threadId, [
          ...(items.get(command.threadId) ?? []),
          {
            id: `message-${command.messageId}`,
            type: "user_message",
            messageId: command.messageId,
            attachments: claimed,
          },
        ]);
      }
      return { ok: true };
    },
    async call(tag: string, payload: any) {
      if (tag === "orchestration.launchThread") {
        launches.push(payload);
        return { ok: true };
      }
      if (tag !== "orchestration.getThreadProjection") throw new Error(`unexpected ${tag}`);
      const run = runs.get(payload.threadId);
      const extra = extraRuns.get(payload.threadId) ?? [];
      return {
        runs: [...(run ? [{ id: run.runId, status: run.status, userMessageId: run.messageId }] : []), ...extra],
        turnItems: [...(items.get(payload.threadId) ?? [])],
      };
    },
    complete(threadId: string, text: string, completedAt = "2026-01-01T00:00:05.000Z") {
      const run = runs.get(threadId);
      if (!run) return;
      run.status = "completed";
      run.text = text;
      items.set(threadId, [
        ...(items.get(threadId) ?? []),
        {
          id: `item-${run.runId}`,
          runId: run.runId,
          type: "assistant_message",
          status: "completed",
          text,
          completedAt,
        },
      ]);
    },
    /** Records a delegated child the run still waits on; T3 writes it as a `subagent` row. */
    delegate(threadId: string, childThreadId: string, title = "Delegated task") {
      const run = runs.get(threadId);
      if (!run) return;
      items.set(threadId, [
        ...(items.get(threadId) ?? []),
        {
          id: `subagent-${childThreadId}`,
          runId: run.runId,
          type: "subagent",
          status: "running",
          title,
          childThreadId,
          subagentId: `sub-${childThreadId}`,
          startedAt: "2026-01-01T00:00:06.000Z",
          completedAt: null,
        },
      ]);
    },
    /** The child finishes and wakes its parent: a notification row plus the run behind it. */
    wake(
      threadId: string,
      text: string,
      childThreadId: string,
      completedAt = "2026-01-01T00:00:30.000Z",
      status = "completed",
    ) {
      wakes += 1;
      const wakeRunId = `wake-${wakes}`;
      const entries = items.get(threadId) ?? [];
      items.set(
        threadId,
        entries
          .map((item) => (item.childThreadId === childThreadId ? { ...item, status: "completed", completedAt } : item))
          .concat([
            {
              id: `turn-item:message:wake-message-${wakes}`,
              runId: wakeRunId,
              type: "notification",
              status: "completed",
              source: { kind: "delegated_task", childThreadId },
              completedAt,
            },
            {
              id: `item-${wakeRunId}`,
              runId: wakeRunId,
              type: "assistant_message",
              status: "completed",
              text,
              completedAt,
            },
          ]),
      );
      extraRuns.set(threadId, [
        ...(extraRuns.get(threadId) ?? []),
        { id: wakeRunId, status, userMessageId: `wake-message-${wakes}`, ordinal: wakes + 1, completedAt },
      ]);
    },
    fail(threadId: string) {
      const run = runs.get(threadId);
      if (run) Object.assign(run, { status: "failed" });
    },
    wait(threadId: string) {
      const run = runs.get(threadId);
      if (run) Object.assign(run, { status: "waiting" });
    },
  });
}

export async function roomWith(
  settings: Record<string, unknown> = {},
): Promise<{ room: Room; file: string; done: () => Promise<void> }> {
  const dir = await mkdtemp(path.join(tmpdir(), "room-turn-"));
  const file = path.join(dir, "rooms.json");
  const rooms = createRooms({ file });
  const room = await rooms.create({ name: "Design", members: validateMembers(["alpha", "beta"], roster), settings });
  // The threads already exist, so a turn does not have to launch them.
  await rooms.setMember(room.id, "alpha", { threadId: "thread-alpha", status: "ready", runtimeMode: "auto" });
  await rooms.setMember(room.id, "beta", { threadId: "thread-beta", status: "ready", runtimeMode: "auto" });
  // The engine can still be writing rooms.json.tmp when a stop test finishes: retry the removal.
  return {
    room: (await rooms.get(room.id))!,
    file,
    done: () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 }),
  };
}

export const waitFor = async (check: () => boolean | Promise<boolean>, label: string, timeoutMs = 10_000) => {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${label}`);
};
