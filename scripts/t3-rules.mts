// How the installed T3 behaves where a kinder fake hides a mistake (read in its server bundle, nightly 0.1.17 of 2026-12-17). The fakes of
// the tests and the fixture share it:
//  - `orchestration.getThreadProjection` answers a window: every run, but only the newest 75 or so items, and it doesn't say that it
//    left some out. `orchestration.subscribeThread` opens with the whole conversation unless it is asked for a bounded one.
//  - A command T3 refused is kept with its id: the same id is refused for ever (`OrchestratorCommandPreviouslyRejectedError`), whatever
//    it says by then. One it took is answered again with what it did.
//  - A message has at most 120,000 characters.
export const WINDOW_ITEMS = 75;
export const MAX_MESSAGE = 120_000;

type Item = { id?: string; runId?: string | null; messageId?: string; ordinal?: number };
type Seen = {
  turnItems?: Item[] | null;
  visibleTurnItems?: { item: Item }[] | null;
  messages?: unknown[] | null;
  runs?: { id: string; userMessageId?: string }[] | null;
};

/** What `getThreadProjection` gives of a conversation. */
export function windowOf<T extends Seen>(whole: T): T {
  const items = whole.turnItems ?? [];
  if (items.length <= WINDOW_ITEMS) return whole;
  const kept = new Set(items.toSorted((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0)).slice(-WINDOW_ITEMS));
  const said = new Set([...kept].map((item) => item.messageId));
  const latest = whole.runs?.at(-1);
  return {
    ...whole,
    turnItems: items.filter((item) => kept.has(item)),
    ...(whole.visibleTurnItems ? { visibleTurnItems: whole.visibleTurnItems.filter((row) => kept.has(row.item)) } : {}),
    ...(whole.messages
      ? {
          messages: (whole.messages as { id?: string; runId?: string | null }[]).filter(
            (message) => said.has(message.id) || message.id === latest?.userMessageId || message.runId === latest?.id,
          ),
        }
      : {}),
  };
}

/** A refusal as it comes over the wire: T3 wraps it, and each inner error keeps its class `name`. */
export const t3Refusal = (name: string, message = name) =>
  Object.assign(new Error(message), {
    cause: [{ _tag: "Fail", error: { _tag: "OrchestrationV2DispatchCommandError", message, cause: { name } } }],
  });

/** T3's memory of the commands it was given. `run` does one that is new; what it throws is remembered as refused. */
export function commandReceipts() {
  const taken = new Map<string, { value: unknown } | { refused: true }>();
  return async function dispatch<T>(
    command: { commandId?: string; type?: string; text?: unknown },
    run: () => T | Promise<T>,
  ): Promise<T> {
    const { commandId } = command;
    const before = commandId ? taken.get(commandId) : undefined;
    if (before && "refused" in before) throw t3Refusal("OrchestratorCommandPreviouslyRejectedError");
    if (before) return before.value as T;
    try {
      if (command.type === "message.dispatch" && String(command.text ?? "").length > MAX_MESSAGE)
        throw t3Refusal("OrchestratorDispatchError", "the message is too long");
      const value = await run();
      if (commandId) taken.set(commandId, { value });
      return value;
    } catch (error) {
      if (commandId) taken.set(commandId, { refused: true });
      throw error;
    }
  };
}
