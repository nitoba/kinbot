// fork: never fail silently (#57), the gateway's half. The words and the rules a push uses when a bot fails, ends a turn with
// nothing to read, or looks stuck, kept out of push.mts so that file stays close to Threebot's (it calls in with one line
// each, and hands over what it owns: `send`, `ownerFor`, the bot's picture). Everything here is a function of what T3 and the
// watchdog said. The rule is the one of #98: when in doubt, send. A failure is never dropped as "seen" on a desktop that was
// not looking at that chat (it is kind "failed").
import { promises as fs } from "node:fs";
import path from "node:path";
import { replaceFile } from "./fork-safe-write.mts";
import type { WatchdogSignal } from "./watchdog.mts";

/** The newest visible item of a thread and what its newest run was, as far as this reads it (push.mts's `PushPreview`). */
type Newest =
  | { role: string; text: string; at: string | null; kind?: string; turn?: { fromPerson: boolean; worked: boolean } }
  | null
  | undefined;
type RunTimes = {
  latestRunStartedAt?: string | null;
  latestRunRequestedAt?: string | null;
  latestUserMessageAt?: string | null;
};

/**
 * Whether a run that completed left nothing for the person to read, to a person who was waiting for it. The evidence is the
 * preview of the thread's newest visible item (the person's own message: the bot wrote nothing after it; or a reply from
 * before this run started) and what the run was: the turn must answer the person's own message (not another bot's, a room's
 * or an automation's) and the bot must have done nothing but write (a turn with tool calls or file changes has an effect, and
 * is not "no reply"). With no preview there is no evidence, and a completion stays a plain "Finished".
 */
export function finishedWithoutReply(thread: RunTimes, newest: Newest): boolean {
  if (!newest || newest.turn?.fromPerson !== true || newest.turn.worked) return false;
  if (newest.role === "user") return true;
  if (newest.role !== "assistant" || (newest.kind ?? "text") !== "text") return false;
  const runStarted = thread.latestRunStartedAt ?? thread.latestRunRequestedAt ?? thread.latestUserMessageAt;
  return !!runStarted && !!newest.at && newest.at < runStarted;
}

/** A thread whose run ended this recently, on the first time it is seen, is news: it was created after the roster was read. */
export const FRESH_END_MS = 2 * 60_000;

/**
 * Whether the first sighting of a thread is of a run that just ended. T3 hands over the roster once; a thread created
 * after it (a fast chat, a routine's new thread) can first show up already finished or failed, with no "running" before it
 * to compare with. Without this, that turn ends in silence. Only the run's own end time says so: a thread that merely
 * changed (a rename, a pin) is not news, and nothing is guessed from when it was last touched.
 */
export function justEnded(
  thread: { status: string; activityRunStatus?: string | null; latestRunCompletedAt?: string | null },
  now: number,
): boolean {
  const status = thread.activityRunStatus ?? thread.status;
  if (status !== "completed" && status !== "failed") return false;
  const at = Date.parse(thread.latestRunCompletedAt ?? "");
  return Number.isFinite(at) && now - at >= 0 && now - at <= FRESH_END_MS;
}

export const FAILED_BODY = "Couldn't finish what you asked. Open the chat to try again.";
export const SILENT_BODY = "Finished without replying. Open the chat to try again.";
/** What an older worker shows when it is told to close a notice instead of closing it. */
export const BACK_TO_WORK = "Back to work";

/** "May be stuck. No progress for over an hour." */
export const stuckBody = (signal: WatchdogSignal) =>
  `May be stuck. ${/[.!?]$/u.test(signal.detail) ? signal.detail : `${signal.detail}.`}`;

/** The tags a bot's problem notices carry: one per conversation, so a newer one replaces the older and a "resolved" closes it. */
export const failedTag = (slug: string, threadId: string) => `failed:${slug}:${threadId}`;
export const stuckTag = (slug: string, threadId: string) => `stuck:${slug}:${threadId}`;

/** What the watchdog says that is a bot's to answer for: a loop, repeated failures, silence. A card waiting long is a reminder. */
export const isStuck = (signal: WatchdogSignal | undefined): signal is WatchdogSignal =>
  !!signal && signal.signal !== "card";

type Active = ReadonlySet<string>;
type RunState = {
  status: string;
  activityRunStatus?: string | null;
  lastVisitedAt?: string | null;
  latestRunCompletedAt?: string | null;
};

/**
 * Whether a failure notice for this thread is over: a new run started (the person, or Try again, sent it again), or the chat
 * was opened after the run ended (on another device, say): either way the person has seen it, and it should not sit there.
 */
export function failureOver(before: RunState, next: RunState, active: Active): boolean {
  const was = active.has(before.activityRunStatus ?? before.status);
  const now = active.has(next.activityRunStatus ?? next.status);
  if (now && !was) return true;
  if (now) return false;
  const seen = next.lastVisitedAt;
  return !!seen && seen !== before.lastVisitedAt && (!next.latestRunCompletedAt || seen >= next.latestRunCompletedAt);
}

type Owner = { slug: string; name: string; mainThreadId?: string | null };
type Thread = { id: string; updatedAt?: string | null };

/**
 * The notices a bot's problems send. push.mts hands over what it owns: the way to send, the bot a thread belongs to, and the
 * bot's picture. A hidden or muted bot is the person's choice and stays quiet, except to close a notice it already sent.
 */
export function createBotNotices<T extends Thread>({
  send,
  ownerFor,
  identity,
  log = () => {},
}: {
  send: (payload: Record<string, unknown>) => Promise<unknown>;
  ownerFor: (thread: T, any?: boolean) => Promise<Owner | null>;
  identity: (owner: Owner) => Promise<Record<string, unknown>>;
  log?: (line: string) => void;
}) {
  /** Conversations a failure notice was sent for, so only they are closed (a visit to any other chat is not news). */
  const noticed = new Set<string>();
  const link = (owner: Owner, thread: T) => ({
    url: `/?bot=${encodeURIComponent(owner.slug)}&thread=${encodeURIComponent(thread.id)}`,
    bot: owner.slug,
    ...(thread.id !== owner.mainThreadId ? { thread: thread.id } : {}),
  });
  return {
    /** A conversation was told it failed or finished empty (the notice push.mts sent): it can be closed later. */
    noted(threadId: string) {
      noticed.add(threadId);
      if (noticed.size > 500) noticed.delete(noticed.values().next().value!);
    },
    /** A bot's own chat failed. A routine's run speaks as the routine says (its own alert); this is for the person's turn. */
    async botFailed(thread: T) {
      const owner = await ownerFor(thread);
      if (!owner) return;
      await send({
        title: owner.name,
        body: FAILED_BODY,
        tag: failedTag(owner.slug, thread.id),
        ...link(owner, thread),
        ...(await identity(owner)),
        timestamp: Date.parse(thread.updatedAt ?? "") || Date.now(),
        kind: "failed",
      });
      noticed.add(thread.id);
      log(`push: failed ${owner.slug}`);
    },
    /** The failure notice of a conversation is over: close it everywhere it was shown. */
    async failureOver(thread: T) {
      if (!noticed.delete(thread.id)) return;
      const owner = await ownerFor(thread, true);
      if (!owner) return;
      await send({
        title: owner.name,
        body: BACK_TO_WORK,
        tag: failedTag(owner.slug, thread.id),
        ...link(owner, thread),
        ...(await identity(owner)),
        kind: "resolved",
      });
      log(`push: failure over ${owner.slug}`);
    },
    /** The watchdog says a run may be stuck, or (`null`) that it no longer is: the notice is closed everywhere. */
    async stuck(thread: T, signal: WatchdogSignal | null) {
      const owner = await ownerFor(thread, signal === null);
      if (!owner) return;
      const tag = stuckTag(owner.slug, thread.id);
      if (!signal) {
        await send({
          title: owner.name,
          body: BACK_TO_WORK,
          tag,
          ...link(owner, thread),
          ...(await identity(owner)),
          kind: "resolved",
        });
        log(`push: stuck over ${owner.slug}`);
        return;
      }
      await send({
        title: owner.name,
        body: stuckBody(signal),
        tag,
        ...link(owner, thread),
        ...(await identity(owner)),
        timestamp: Date.now(),
        kind: "failed",
      });
      log(`push: stuck ${owner.slug}`);
    },
  };
}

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

/** The same thread is told it may be stuck at most this often: a run that flaps (stuck, fine, stuck) is one notice, not a stream. */
export const STUCK_EVERY_MS = 30 * 60_000;
const FORGET_MS = 24 * 3_600_000;

/**
 * The gateway's side of "push when a bot gets stuck": after each watchdog scan, say what is new, once, and close what
 * cleared. What was said is kept in `file` (when given), so a gateway that restarts does not tell the person again about
 * every thread that is still stuck. A thread's shell is kept from the scan that said it, so closing its notice still has the
 * bot to name when the thread has left the active list (its run ended). A failed send is only logged: the next scan must run.
 */
export function createStuckReporter<T extends { id: string }>(
  push: Pusher<T>,
  {
    file,
    now = Date.now,
    every = STUCK_EVERY_MS,
    log = () => {},
  }: { file?: string; now?: () => number; every?: number; log?: (line: string) => void } = {},
) {
  let known = new Map<string, string>();
  const said = new Map<string, number>();
  const shells = new Map<string, T>();
  let loaded: Promise<void> | null = null;
  const load = () =>
    (loaded ??= (async () => {
      if (!file) return;
      try {
        const saved = JSON.parse(await fs.readFile(file, "utf8")) as {
          known?: Record<string, string>;
          said?: Record<string, number>;
        };
        known = new Map(Object.entries(saved.known ?? {}).filter(([, signal]) => typeof signal === "string"));
        for (const [id, at] of Object.entries(saved.said ?? {})) if (Number.isFinite(at)) said.set(id, at);
      } catch {
        // No file yet, or a damaged one: nothing was said, so what is stuck is said once.
      }
    })());
  const save = async () => {
    if (!file) return;
    try {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await replaceFile(
        file,
        JSON.stringify({ known: Object.fromEntries(known), said: Object.fromEntries(said) }) + "\n",
      );
    } catch (error) {
      log(`push: couldn't keep what was said about stuck runs (${(error as Error).message})`);
    }
  };
  return async function report(
    notices: ReadonlyMap<string, WatchdogSignal>,
    threads: ReadonlyMap<string, T>,
    unread: ReadonlySet<string> = new Set(),
  ) {
    await load();
    const changes = stuckChanges(known, notices, unread);
    known = changes.known;
    const time = now();
    for (const [id, at] of said) if (time - at > FORGET_MS) said.delete(id);
    for (const [id, signal] of changes.fresh) {
      const thread = threads.get(id) ?? shells.get(id);
      if (!thread) {
        known.delete(id); // not told yet: the next scan, which may have its shell, says it
        continue;
      }
      shells.set(id, thread);
      const last = said.get(id);
      if (last !== undefined && time - last < every) continue; // flapping: it was told a moment ago
      said.set(id, time);
      await push.stuck(thread, signal).catch((error) => log(`push: ${(error as Error).message}`));
    }
    for (const id of changes.cleared) {
      const thread = threads.get(id) ?? shells.get(id);
      shells.delete(id);
      if (thread) await push.stuck(thread, null).catch((error) => log(`push: ${(error as Error).message}`));
    }
    await save();
  };
}

/** The limit the person set for a silent run (`KINBOT_STUCK_MINUTES`, 1 minute to 24 hours), or the watchdog's own hour. */
export function stuckQuietMs(value: string | undefined, fallback: number): number {
  const minutes = Number(value);
  return value !== undefined && value.trim() !== "" && Number.isFinite(minutes) && minutes >= 1 && minutes <= 1440
    ? Math.round(minutes) * 60_000
    : fallback;
}
