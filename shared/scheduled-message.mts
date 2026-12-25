const PREFIX = "scheduled-task-message:";
/** What T3 puts after a routine's id: when it was sent and how it was started, or the webhook delivery that started it. */
const FIRED = /^(.+?):(?:\d+:[^:]+|webhook:.+)$/u;

/**
 * The routine T3 names in the id of the message it sent for it, for a run whose message isn't in what T3 gives of a conversation (its
 * window has only the newest). The id itself has a colon in it (`scheduled-task:…`).
 */
export const scheduledIn = (messageId: unknown): string | null =>
  typeof messageId === "string" && messageId.startsWith(PREFIX)
    ? (FIRED.exec(messageId.slice(PREFIX.length))?.[1] ?? null)
    : null;
