// "Send now", "Edit" and "Remove" on a message that waits in line (section 54), with T3's own commands. T3 decides the race between a
// press and the message's turn: what already left is refused, and said ("It was already sent"), so nothing goes twice. An answer that
// didn't come isn't a no: the same press sends the same command id again, which T3 answers without doing it twice. A refused id is
// refused for ever, so it is let go.

export type QueueResult = "done" | "gone" | "refused" | "unknown";
type Command = { type: string } & Record<string, unknown>;
export type QueuePort = {
  dispatch: (threadId: string, command: Command) => Promise<unknown>;
  /** The conversation's runs now; throws when T3 doesn't answer. */
  runs: (threadId: string) => Promise<{ id: string; status: string }[]>;
  refresh: (threadId: string) => void;
  id: () => string;
  /** Whether T3 said no, rather than nothing. */
  refused: (error: unknown) => boolean;
};

const GOING = new Set(["preparing", "starting", "running", "waiting"]);

export function createQueueActions(port: QueuePort) {
  /** The command id of a press whose answer never came. */
  const unanswered = new Map<string, string>();

  async function act(threadId: string, runId: string, what: string, command: () => Promise<Command | null>) {
    const key = `${threadId} ${runId} ${what}`;
    const commandId = unanswered.get(key) ?? port.id();
    let handed = false;
    try {
      const body = await command();
      if (!body) return "gone" as const;
      handed = true;
      unanswered.set(key, commandId);
      await port.dispatch(threadId, { ...body, commandId });
      unanswered.delete(key);
      port.refresh(threadId);
      return "done" as const;
    } catch (error) {
      if (!port.refused(error)) return "unknown" as const;
      if (handed) unanswered.delete(key);
      port.refresh(threadId);
      const runs = await port.runs(threadId).catch(() => null);
      if (!runs) return "unknown" as const;
      return runs.find((run) => run.id === runId)?.status === "queued" ? ("refused" as const) : ("gone" as const);
    }
  }

  return {
    /** Into the answer under way; with none (the line is held after a stop), its turn is now. */
    sendNow: (threadId: string, runId: string): Promise<QueueResult> =>
      act(threadId, runId, "now", async () => {
        const runs = await port.runs(threadId);
        if (runs.find((run) => run.id === runId)?.status !== "queued") return null;
        const active = runs.findLast((run) => GOING.has(run.status));
        return active
          ? { type: "queued-message.promote-to-steer", queuedRunId: runId, targetRunId: active.id }
          : { type: "queued-run.start", runId };
      }),
    edit: (threadId: string, runId: string, text: string): Promise<QueueResult> =>
      act(threadId, runId, `edit ${text}`, async () => ({ type: "queued-run.edit", runId, text })),
    remove: (threadId: string, runId: string): Promise<QueueResult> =>
      act(threadId, runId, "remove", async () => ({ type: "queued-run.cancel", runId })),
  };
}
