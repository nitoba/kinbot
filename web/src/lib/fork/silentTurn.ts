// fork: never fail silently (#57). What the conversation can know about a turn that ended with nothing to read, and the
// rules for sending a message again. The state is T3's own (runs and turn items), so nothing here is kept: a thread that
// was created after this page's first read, or opened from a notification, says the same thing as one watched all along.
// Retry is idempotent by construction: the message it sends has a name made from the one it repeats, so asking twice (a
// double click, a page that reconnected, a second device) is one message to T3, never two. And it acts only on the run it
// was asked about: a notice that went stale (the run was already sent again, or ended) changes nothing.
import { didWork, fromPerson as personWrote } from "../../../../shared/fork-turn.mts";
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

/** A run that is still going, or waiting its turn: it can still answer. */
export const RUN_GOING = new Set(["preparing", "queued", "starting", "running", "waiting"]);
export const runGoing = (run: Pick<Run, "status"> | undefined) => !!run && RUN_GOING.has(run.status);

const latestRunOf = (runs: readonly Run[]) => runs.toSorted((a, b) => b.ordinal - a.ordinal)[0];

/**
 * The message that a run answers. The person can steer a run that is going (send more while it works), and those messages
 * belong to the same run: the newest of theirs is what the run is answering now. Without any, the one that started it.
 */
function userMessageOf(run: Run, items: readonly TurnItem[]): TurnItem | null {
  const own = items.filter((item) => item.type === "user_message" && item.runId === run.id);
  const theirs = own.filter(personWrote).toSorted((a, b) => b.ordinal - a.ordinal)[0];
  if (theirs) return theirs;
  const named = items.find(
    (item) => item.type === "user_message" && run.userMessageId && item.messageId === run.userMessageId,
  );
  return named ?? own.toSorted((a, b) => b.ordinal - a.ordinal)[0] ?? null;
}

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
  const latest = latestRunOf(runs);
  const item = latest ? userMessageOf(latest, items) : null;
  const message = item && personWrote(item) ? resendable(item) : null;
  return latest && message ? { message, runId: latest.id } : null;
}

/**
 * The newest run, when it completed and the bot left nothing to read and did nothing: no assistant text, no attachment, no
 * tool call, command or file change. A turn that worked has an effect; "no reply" would be a wrong word for it, and
 * sending the message again would do it twice. A run still going, one that was stopped, and one that failed (its own red
 * state tells it) are not this; a run another bot or a routine started is not either, because there is no one to hand
 * "Try again" to and silence is its normal ending.
 */
export function silentTurn(runs: readonly Run[], items: readonly TurnItem[]): SilentTurn | null {
  const latest = latestRunOf(runs);
  if (!latest || latest.status !== "completed") return null;
  if (items.some((item) => item.type === "assistant_message" && item.runId === latest.id && hasWords(item)))
    return null;
  if (didWork(items, latest.id)) return null;
  const started = userMessageOf(latest, items);
  if (!started || !personWrote(started)) return null;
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

/** What asking "Try again" (or "Stop") comes to, given what the thread holds right now. */
export type Plan =
  /** Send `message` as `id`; when `stopRunId` is set, that run is stopped first. */
  | { kind: "send"; message: ResendableMessage; id: string; stopRunId: string | null }
  /** Stop `runId` and send nothing. */
  | { kind: "stop"; runId: string }
  /** The retry is already in the thread and going, or answered. */
  | { kind: "already" }
  /** The thread has moved on from the run the notice was about: a newer run exists. Nothing is touched. */
  | { kind: "moved" }
  /** The run is not going any more (it finished on its own): there is nothing to stop and nothing to repeat. */
  | { kind: "finished" }
  /** No message of the person's to repeat. */
  | { kind: "nothing" };

/**
 * What a press of "Try again" or "Stop" should do, from the thread as it is now (never from the notice that was on screen).
 * `runId` is the run the notice is about; a notice can be minutes old, and by then the thread may be on a retry's run, which
 * stopping would kill. So: the latest run must still be that one, or nothing happens. A stop needs the run to be going.
 * A retry whose earlier try is in the thread is "already" only while that try goes or when it answered: a retry that landed
 * in a run that then died is sent again, as the next one (`m1-retry2`).
 */
export function planTryAgain({
  runs,
  items,
  runId,
  stop,
  resend = true,
}: {
  runs: readonly Run[];
  items: readonly TurnItem[];
  runId?: string;
  stop: boolean;
  /** Send the message again too (Try again); false is Stop alone. */
  resend?: boolean;
}): Plan {
  const latest = latestRunOf(runs);
  if (!latest) return { kind: "nothing" };
  if (runId !== undefined && latest.id !== runId) return { kind: "moved" };
  if (stop && !runGoing(latest)) return { kind: "finished" };
  if (!resend) return { kind: "stop", runId: latest.id };
  const item = userMessageOf(latest, items);
  const message = item && personWrote(item) ? resendable(item) : null;
  if (!message) return { kind: "nothing" };
  let id = retryMessageId(message.id);
  for (let tries = 0; tries < 50; tries += 1) {
    const earlier = items.find((entry) => entry.type === "user_message" && entry.messageId === id);
    if (!earlier) break;
    const its = runs.find((run) => run.id === earlier.runId);
    const answered =
      !!earlier.runId &&
      (items.some((entry) => entry.type === "assistant_message" && entry.runId === earlier.runId && hasWords(entry)) ||
        didWork(items, earlier.runId));
    // Unknown run: it may be on its way; sending a second would be the duplicate this exists to prevent.
    if (!its || runGoing(its) || answered) return { kind: "already" };
    id = retryMessageId(id);
  }
  return { kind: "send", message, id, stopRunId: stop ? latest.id : null };
}

type Projection = { runs?: unknown; messages?: unknown; turnItems?: unknown };
const list = (value: unknown): Record<string, any>[] =>
  Array.isArray(value) ? value.filter((row) => row && typeof row === "object") : [];

/**
 * The runs and turn items of T3's own projection of a thread this page has not opened (a Needs you item, or another
 * device's retry): the turn items, and the user messages (which carry their attachments' ids) as items the rules above
 * read the same way as the ones the page holds.
 */
export function readProjection(projection: Projection | null | undefined): { runs: Run[]; items: TurnItem[] } {
  const runs = list(projection?.runs) as unknown as Run[];
  const items = list(projection?.turnItems) as unknown as TurnItem[];
  const known = new Set(items.filter((item) => item.type === "user_message").map((item) => item.messageId));
  const extra = list(projection?.messages)
    .filter((message) => message.role === "user" && !known.has(message.id))
    .map(
      (message, ordinal) =>
        ({
          ...message,
          id: `message:${String(message.id)}`,
          messageId: message.id,
          type: "user_message",
          ordinal: 1_000_000 + ordinal,
          runId: message.runId ?? runs.find((run) => run.userMessageId === message.id)?.id ?? null,
        }) as unknown as TurnItem,
    );
  return { runs, items: [...items, ...extra] };
}
