// fork: never fail silently (#57). What the conversation can know about a turn that ended with nothing to read, and the
// one rule for sending a message again. The state is T3's own (runs and turn items), so nothing here is kept: a thread
// that was created after this page's first read, or opened from a notification, says the same thing as one watched all
// along. Retry is idempotent by construction: the message it sends has a name made from the one it repeats, so asking
// twice (a double click, a page that reconnected, a second device) is one message to T3, never two.
import { automatedMessage } from "../automatedMessage.ts";
import type { Run, TurnItem } from "../types.ts";

/** The person's message a turn answered, as far as it can be sent again. */
export type ResendableMessage = {
  /** The id the message was sent with (`messageId`), not the turn item's own. */
  id: string;
  text: string;
  attachments: { type: "image" | "file"; id: string; name: string; mimeType: string; sizeBytes: number }[];
};

/** A turn that completed and left no reply text. */
export type SilentTurn = {
  runId: string;
  /** When it ended, for the line's time. */
  at: string;
  /** What to send again; null when the message is not in what this page has loaded (the line then only says it). */
  message: ResendableMessage | null;
};

const hasWords = (item: Record<string, any>) =>
  (typeof item.text === "string" && item.text.trim() !== "") ||
  (Array.isArray(item.attachments) && item.attachments.length > 0);

/** The message that started a run. T3 names it on the run (`userMessageId`); an older projection only ties it by `runId`. */
function userMessageOf(run: Run, items: readonly TurnItem[]): TurnItem | null {
  const named = items.find(
    (item) => item.type === "user_message" && run.userMessageId && item.messageId === run.userMessageId,
  );
  return (
    named ??
    items
      .filter((item) => item.type === "user_message" && item.runId === run.id)
      .toSorted((a, b) => b.ordinal - a.ordinal)[0] ??
    null
  );
}

/** Anything but the person's own typing (a routine, a bot, an automation) is not theirs to send again. */
const fromPerson = (item: TurnItem) =>
  !item.scheduledTaskId && !item.senderThreadId && item.createdBy !== "agent" && automatedMessage(item) === null;

const resendable = (item: TurnItem): ResendableMessage | null => {
  const id = typeof item.messageId === "string" && item.messageId ? item.messageId : null;
  if (!id || !hasWords(item)) return null;
  const attachments = (Array.isArray(item.attachments) ? item.attachments : []).flatMap((a: Record<string, unknown>) =>
    typeof a?.id === "string" && typeof a.name === "string"
      ? [
          {
            type: a.type === "image" ? ("image" as const) : ("file" as const),
            id: a.id,
            name: a.name,
            mimeType: typeof a.mimeType === "string" ? a.mimeType : "application/octet-stream",
            sizeBytes: typeof a.sizeBytes === "number" ? a.sizeBytes : 0,
          },
        ]
      : [],
  );
  return { id, text: typeof item.text === "string" ? item.text : "", attachments };
};

/**
 * The message the latest run answered, when it is the person's: what "Try again" sends again for a turn that is still
 * going, failed or ended empty. When the latest run came from a routine or another bot there is nothing of theirs to
 * repeat, and an older message of theirs is not it (sending that would answer a question they have moved past).
 */
export function lastPersonMessage(
  runs: readonly Run[],
  items: readonly TurnItem[],
): { message: ResendableMessage; runId: string } | null {
  const latest = runs.toSorted((a, b) => b.ordinal - a.ordinal)[0];
  const item = latest ? userMessageOf(latest, items) : null;
  const message = item && fromPerson(item) ? resendable(item) : null;
  return latest && message ? { message, runId: latest.id } : null;
}

/**
 * The newest run, when it completed and the bot wrote nothing to read: no assistant text and no attachment. A run still
 * going, one that was stopped, and one that failed (its own red state tells it) are not this; a run another bot or a
 * routine started is not either, because there is no one to hand "Try again" to and silence is its normal ending.
 */
export function silentTurn(runs: readonly Run[], items: readonly TurnItem[]): SilentTurn | null {
  const latest = runs.toSorted((a, b) => b.ordinal - a.ordinal)[0];
  if (!latest || latest.status !== "completed") return null;
  if (items.some((item) => item.type === "assistant_message" && item.runId === latest.id && hasWords(item)))
    return null;
  const started = userMessageOf(latest, items);
  if (!started || !fromPerson(started)) return null;
  return {
    runId: latest.id,
    at: latest.completedAt ?? latest.startedAt ?? latest.requestedAt,
    message: resendable(started),
  };
}

/** Marks a message that repeats another, then how many times it has: `m1` → `m1-retry1` → `m1-retry2`. */
const RETRY = /^(.*)-retry(\d+)$/u;

/**
 * The id a retry of `messageId` is sent with. It is the same for every ask, so T3 (which keeps a command's id) and this
 * page's outbox both see one message however often it is asked for; sending the retry's own turn again is the next one.
 */
export function retryMessageId(messageId: string): string {
  const match = RETRY.exec(messageId);
  return match ? `${match[1]}-retry${Number(match[2]) + 1}` : `${messageId}-retry1`;
}

type Projection = { runs?: unknown; messages?: unknown; turnItems?: unknown };
const list = (value: unknown): Record<string, any>[] =>
  Array.isArray(value) ? value.filter((row) => row && typeof row === "object") : [];

/**
 * What to send again, read from T3's own projection of a thread this page has not opened (a Needs you item): its runs and
 * its user messages, which carry their attachments' ids.
 */
export function lastPersonMessageOfProjection(projection: Projection | null | undefined): ResendableMessage | null {
  const messages = list(projection?.messages).filter((message) => message.role === "user");
  const runs = list(projection?.runs) as unknown as Run[];
  const items = messages.map(
    (message, ordinal) =>
      ({
        ...message,
        id: String(message.id),
        messageId: message.id,
        type: "user_message",
        ordinal,
        runId: message.runId ?? runs.find((run) => run.userMessageId === message.id)?.id ?? null,
      }) as unknown as TurnItem,
  );
  return lastPersonMessage(runs, items)?.message ?? null;
}
