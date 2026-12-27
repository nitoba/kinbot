// "Send now", "Edit" and "Remove" on a message that waits in line (section 54), with T3's own commands. T3 decides the race between a
// press and the message's turn: what already left is refused, and said ("It was already sent"), so nothing goes twice. An answer that
// didn't come isn't a no: the same press sends the same command id again, which T3 answers without doing it twice. A refused id is
// refused for ever, so it is let go.

/** `gone`: the bot has it. `left`: it is no longer in line, and not with the bot either (taken out elsewhere). */
/** `paused`: its bot starts nothing now, and it stays in line. */
export type QueueResult = "done" | "gone" | "left" | "refused" | "paused" | "unknown";
type Command = { type: string } & Record<string, unknown>;
export type QueuePort = {
  dispatch: (threadId: string, command: Command) => Promise<unknown>;
  /** The conversation's runs now; throws when T3 doesn't answer. */
  runs: (threadId: string) => Promise<{ id: string; status: string }[]>;
  refresh: (threadId: string) => void;
  id: () => string;
  /** Whether T3 said no, rather than nothing. */
  refused: (error: unknown) => boolean;
  /** Whether the no is because the bot is paused. */
  paused?: (error: unknown) => boolean;
};

const GOING = new Set(["preparing", "starting", "running", "waiting"]);

export function createQueueActions(port: QueuePort) {
  /** The command of a press whose answer never came: the same press sends it again, as it was. */
  const unanswered = new Map<string, Command>();

  async function whereabouts(threadId: string, runId: string) {
    const status = (await port.runs(threadId)).find((run) => run.id === runId)?.status;
    if (status === "queued") return "queued" as const;
    return status === undefined || status === "cancelled" ? ("left" as const) : ("gone" as const);
  }
  async function act(
    threadId: string,
    runId: string,
    what: string,
    command: () => Promise<Command | null>,
  ): Promise<QueueResult> {
    const key = `${threadId} ${runId} ${what}`;
    let handed = false;
    try {
      const body = unanswered.get(key) ?? (await command());
      if (!body) {
        const now = await whereabouts(threadId, runId);
        return now === "queued" ? "refused" : now;
      }
      handed = true;
      const sent = { commandId: port.id(), ...body };
      unanswered.set(key, sent);
      await port.dispatch(threadId, sent);
      unanswered.delete(key);
      port.refresh(threadId);
      return "done" as const;
    } catch (error) {
      if (!port.refused(error)) return "unknown" as const;
      if (handed) unanswered.delete(key);
      port.refresh(threadId);
      const now = await whereabouts(threadId, runId).catch(() => "unknown" as const);
      return now === "queued" ? (port.paused?.(error) ? "paused" : "refused") : now;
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
    edit: (threadId: string, runId: string, text: string): Promise<QueueResult> => {
      const what = `edit ${text}`;
      // Another change came in between: going back to one whose answer was lost is a new change, not the same one again.
      for (const key of unanswered.keys())
        if (key.startsWith(`${threadId} ${runId} edit `) && key !== `${threadId} ${runId} ${what}`)
          unanswered.delete(key);
      return act(threadId, runId, what, async () => ({ type: "queued-run.edit", runId, text }));
    },
    remove: (threadId: string, runId: string): Promise<QueueResult> =>
      act(threadId, runId, "remove", async () => ({ type: "queued-run.cancel", runId })),
  };
}
