// How the installed T3 behaves where a kinder fake hides a mistake (read in its server bundle, nightly 0.1.17 of 2026-12-17). The fakes of
// the tests and the fixture share it:
//  - `orchestration.getThreadProjection` answers a window: every run, but only the newest 75 or so items, and it doesn't say that it
//    left some out, nor that a finished answer's own user message is among them. `orchestration.subscribeThread` opens with the whole
//    conversation unless it is asked for a bounded one.
//  - Neither has what a call to an app returned (`outputOmitted: true`); `orchestration.getTurnItem` has it.
//  - Taking a message, T3 first lets out what is queued in the conversation, unless the model that would answer is at its limit or
//    `thread.stop` held the queue. A message with a `modelSelection` moves the conversation as it is taken.
//  - A command T3 refused is kept with its id: the same id is refused for ever (`OrchestratorCommandPreviouslyRejectedError`), whatever
//    it says by then. One it took is answered again with what it did.
//  - A message has at most 120,000 characters.
export const WINDOW_ITEMS = 75;
export const MAX_MESSAGE = 120_000;
/** And no more than this of them, in characters. */
export const WINDOW_SIZE = 1_000_000;

type Item = {
  id?: string;
  type?: string;
  runId?: string | null;
  messageId?: string;
  ordinal?: number;
  output?: unknown;
  outputOmitted?: boolean;
};
type Seen = {
  turnItems?: Item[] | null;
  visibleTurnItems?: { item: Item }[] | null;
  messages?: unknown[] | null;
  runs?: { id: string; userMessageId?: string; status?: string }[] | null;
};

const APP_CALLS = new Set(["dynamic_tool", "mcp_tool_call"]);
/** An item as it comes in a conversation: without what a call returned. */
const onWire = <I extends Item>(item: I): I => {
  if (!APP_CALLS.has(item.type ?? "") || item.output === undefined || item.output === null) return item;
  const { output: _left, ...rest } = item;
  return { ...rest, outputOmitted: true } as I;
};
/** What `subscribeThread` gives of a conversation. */
export const wholeOf = <T extends Seen>(whole: T): T => ({
  ...whole,
  ...(whole.turnItems ? { turnItems: whole.turnItems.map(onWire) } : {}),
  ...(whole.visibleTurnItems
    ? { visibleTurnItems: whole.visibleTurnItems.map((row) => ({ ...row, item: onWire(row.item) })) }
    : {}),
});

/** What `getThreadProjection` gives of a conversation. `withOutputs`: for the fixture's cards, which are drawn from them. */
export function windowOf<T extends Seen>(full: T, withOutputs = false): T {
  const whole = withOutputs ? full : wholeOf(full);
  const items = whole.turnItems ?? [];
  const newest = items.toSorted((a, b) => (b.ordinal ?? 0) - (a.ordinal ?? 0));
  let size = 0;
  const over = newest.findIndex((item, at) => (size += JSON.stringify(item).length) > WINDOW_SIZE && at > 0);
  const fits = newest.slice(0, over < 0 ? WINDOW_ITEMS : Math.min(over, WINDOW_ITEMS));
  if (fits.length === items.length) return whole;
  const ids = new Set(fits.map((item) => item.id ?? item));
  const kept = { has: (item: Item) => ids.has(item.id ?? item) };
  const said = new Set(fits.map((item) => item.messageId));
  const latest = whole.runs?.at(-1);
  return {
    ...whole,
    turnItems: items.filter((item) => kept.has(item)),
    ...(whole.visibleTurnItems ? { visibleTurnItems: whole.visibleTurnItems.filter((row) => kept.has(row.item)) } : {}),
    ...(whole.messages
      ? {
          messages: (whole.messages as { id?: string; runId?: string | null }[]).filter(
            (message) =>
              said.has(message.id) ||
              (!["completed", "failed", "interrupted", "cancelled"].includes(latest?.status ?? "") &&
                (message.id === latest?.userMessageId || message.runId === latest?.id)),
          ),
        }
      : {}),
  };
}

/** The messages waiting in a conversation. `before(instance)`: those T3 lets out before it takes a command, to the model there. */
export function messageQueue() {
  const queue = {
    waiting: [] as string[],
    /** `thread.stop` held it. */
    held: false,
    /** Accounts at their limit. */
    limited: new Set<string>(),
    before: (instanceId: string): string[] =>
      queue.held || queue.limited.has(instanceId) ? [] : queue.waiting.splice(0),
  };
  return queue;
}

/** A refusal as it comes over the wire: T3 wraps it, and each inner error keeps its class `name`. */
export const t3Refusal = (name: string, message = name) =>
  Object.assign(new Error(message), {
    cause: [{ _tag: "Fail", error: { _tag: "OrchestrationV2DispatchCommandError", message, cause: { name } } }],
  });

/** T3's memory of the commands it was given. `run` does one that is new; what it throws is remembered as refused. */
export function commandReceipts() {
  const taken = new Map<string, { value?: unknown; refused?: true }>();
  return async function dispatch<T>(
    command: { commandId?: string; type?: string; text?: unknown },
    run: () => T | Promise<T>,
  ): Promise<T> {
    const { commandId } = command;
    const before = commandId ? taken.get(commandId) : undefined;
    if (before?.refused) throw t3Refusal("OrchestratorCommandPreviouslyRejectedError");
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
