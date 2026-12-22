// Two facts about a turn that the web app and the gateway must read the same way (#57), kept in one place so "finished
// without replying" means one thing on the page and in the push: whose message the turn answered, and whether the bot did
// something besides write. Pure, and loose about T3's item shapes (a projection's rows are read as they come).

type Loose = Record<string, any>;

const FROM = /^From [^:\n]{1,60}:\s*/u;

/**
 * Whether a user message is the person's own typing. A routine's run, another bot's message (`senderThreadId`, or an agent
 * as the author) and an automation (the server posting "From <name>: …") are not: nobody is there to send those again, and
 * a turn that answers one of them ending quietly is how they normally end.
 */
export function fromPerson(message: Loose): boolean {
  if (message.scheduledTaskId || message.senderThreadId || message.createdBy === "agent") return false;
  const automation = message.creationSource === "server" && typeof message.text === "string" && FROM.test(message.text);
  return !automation;
}

/** What a turn can hold that is not the bot doing something: the words, the person's own, and what waits for an answer. */
const NOT_WORK = new Set([
  "user_message",
  "assistant_message",
  "reasoning",
  "thinking",
  "plan",
  "notification",
  "user_input_request",
  "approval_request",
  "command_approval_request",
  "file_change_approval_request",
  "run_interrupt_request",
  "run_interrupt_result",
  "secret_request",
]);

/** Whether an item of this kind is not the bot doing something. */
export const didNothing = (type: unknown): boolean => typeof type === "string" && NOT_WORK.has(type);

/**
 * Whether the run did something: a tool call, a command, a file change, a search, a subagent. A turn like that is not
 * "no reply": it has an effect, and sending the message again would do it a second time.
 */
export function didWork(items: readonly Loose[], runId: string): boolean {
  return items.some((item) => item.runId === runId && typeof item.type === "string" && !NOT_WORK.has(item.type));
}
