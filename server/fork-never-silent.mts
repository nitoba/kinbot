// fork: never fail silently (#57), the gateway's half. The words and the rules a push uses when a bot fails, ends a turn
// with nothing to read, or looks stuck, kept out of push.mts so that file stays close to Threebot's. Everything here is
// a pure function of what T3 and the watchdog said; push.mts does the sending. The rule is the one of #98: when in
// doubt, send. A failure is never dropped as "seen" on a desktop that was not looking at that chat (it is kind "failed").
import type { WatchdogSignal } from "./watchdog.mts";

/** The newest visible item of a thread, as far as this reads it (push.mts's `PushPreview`, plus the kind T3 gave it). */
type Newest = { role: string; text: string; at: string | null; kind?: string } | null | undefined;
type RunTimes = {
  latestRunStartedAt?: string | null;
  latestRunRequestedAt?: string | null;
  latestUserMessageAt?: string | null;
};

/**
 * Whether a run that completed left nothing for the person to read. The evidence is the preview of the thread's newest
 * visible item: the person's own message (the bot wrote after it: nothing), or a reply from before this run started.
 * With no preview there is no evidence, and a completion stays a plain "Finished" (the doubt goes to the person).
 * Something the bot did show without writing (a question, a message to another bot) is not silence.
 */
export function finishedWithoutReply(thread: RunTimes, newest: Newest): boolean {
  if (!newest) return false;
  if (newest.role === "user") return true;
  if (newest.role !== "assistant" || (newest.kind ?? "text") !== "text") return false;
  const runStarted = thread.latestRunStartedAt ?? thread.latestRunRequestedAt ?? thread.latestUserMessageAt;
  return !!runStarted && !!newest.at && newest.at < runStarted;
}

/** A thread whose run ended this recently, on the first time it is seen, is news: it was created after the roster was read. */
export const FRESH_END_MS = 2 * 60_000;

/**
 * Whether the first sighting of a thread is of a run that just ended. T3 hands over the roster once; a thread created
 * after it (a fast chat, a routine's new thread) can first show up already finished or failed, with no "running"
 * before it to compare with. Without this, that turn ends in silence.
 */
export function justEnded(
  thread: {
    status: string;
    activityRunStatus?: string | null;
    latestRunCompletedAt?: string | null;
    updatedAt?: string | null;
  },
  now: number,
): boolean {
  const status = thread.activityRunStatus ?? thread.status;
  if (status !== "completed" && status !== "failed") return false;
  const at = Date.parse(thread.latestRunCompletedAt ?? thread.updatedAt ?? "");
  return Number.isFinite(at) && now - at >= 0 && now - at <= FRESH_END_MS;
}

export const FAILED_BODY = "Couldn't finish what you asked. Open the chat to try again.";
export const SILENT_BODY = "Finished without replying. Open the chat to try again.";

/** "May be stuck. No progress for over an hour." */
export const stuckBody = (signal: WatchdogSignal) =>
  `May be stuck. ${/[.!?]$/u.test(signal.detail) ? signal.detail : `${signal.detail}.`}`;

/** The tags a bot's problem notices carry: one per conversation, so a newer one replaces the older and a "resolved" closes it. */
export const failedTag = (slug: string, threadId: string) => `failed:${slug}:${threadId}`;
export const stuckTag = (slug: string, threadId: string) => `stuck:${slug}:${threadId}`;

/** What the watchdog says that is a bot's to answer for: a loop, repeated failures, silence. A card waiting long is a reminder. */
export const isStuck = (signal: WatchdogSignal | undefined): signal is WatchdogSignal =>
  !!signal && signal.signal !== "card";

/**
 * What changed between two reads of the watchdog: the threads that just became stuck (or got a different reason), and
 * the ones that stopped being stuck. `known` is what was already said, by thread id and signal; the same notice is never
 * said twice, and a thread that clears and then gets stuck again is news again. It also holds only threads that are
 * still stuck, so it does not grow. `unread`: threads the scan could not read this time (T3 timed out): nothing is
 * concluded about them, so a blip neither closes a notice nor says it again.
 */
export function stuckChanges(
  known: ReadonlyMap<string, string>,
  notices: ReadonlyMap<string, WatchdogSignal>,
  unread: ReadonlySet<string> = new Set(),
) {
  const now = new Map<string, string>();
  const fresh: [string, WatchdogSignal][] = [];
  for (const [id, signal] of notices) {
    if (!isStuck(signal) || unread.has(id)) continue;
    now.set(id, signal.signal);
    if (known.get(id) !== signal.signal) fresh.push([id, signal]);
  }
  for (const id of unread) if (known.has(id)) now.set(id, known.get(id)!);
  const cleared = [...known.keys()].filter((id) => !now.has(id));
  return { fresh, cleared, known: now };
}

type Pusher<T> = { stuck(thread: T, signal: WatchdogSignal | null): Promise<void> };

/**
 * The gateway's side of "push when a bot gets stuck": after each watchdog scan, say what is new, once, and close what
 * cleared. A thread's shell is kept from the scan that said it, so closing its notice still has the bot to name when
 * the thread has left the active list (its run ended). A failed send is only logged: the next scan must still run.
 */
export function createStuckReporter<T extends { id: string }>(push: Pusher<T>, log: (line: string) => void = () => {}) {
  let known = new Map<string, string>();
  const shells = new Map<string, T>();
  return async function report(
    notices: ReadonlyMap<string, WatchdogSignal>,
    threads: ReadonlyMap<string, T>,
    unread: ReadonlySet<string> = new Set(),
  ) {
    const changes = stuckChanges(known, notices, unread);
    known = changes.known;
    for (const [id, signal] of changes.fresh) {
      const thread = threads.get(id) ?? shells.get(id);
      if (!thread) {
        known.delete(id); // not told yet: the next scan, which may have its shell, says it
        continue;
      }
      shells.set(id, thread);
      await push.stuck(thread, signal).catch((error) => log(`push: ${(error as Error).message}`));
    }
    for (const id of changes.cleared) {
      const thread = threads.get(id) ?? shells.get(id);
      shells.delete(id);
      if (thread) await push.stuck(thread, null).catch((error) => log(`push: ${(error as Error).message}`));
    }
  };
}

/** The limit the person set for a silent run (`KINBOT_STUCK_MINUTES`, 1 minute to 24 hours), or the watchdog's own hour. */
export function stuckQuietMs(value: string | undefined, fallback: number): number {
  const minutes = Number(value);
  return value !== undefined && value.trim() !== "" && Number.isFinite(minutes) && minutes >= 1 && minutes <= 1440
    ? Math.round(minutes) * 60_000
    : fallback;
}
