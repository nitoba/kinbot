// The push before a request with a deadline expires (issue #63). T3 (0.1.x) doesn't send a deadline for its approvals yet, so this is
// silent until it does: when a thread's pending request carries `expiresAt`, one push goes out EXPIRY_WARN_MS before it (at once, if
// less than that is left) and says how long is left. It replaces the "waiting" notice of the same request (same tag), so the phone
// shows one notice, and an answered or archived request cancels it. One warning per request, however often T3 repeats the event.
import { tr } from "./owner-language.mts";
import { EXPIRY_WARN_MS, parseExpiry, warnDelay } from "../shared/approval-expiry.mts";
import type { PushPayload } from "./push.mts";
import { waitingTag } from "./push.mts";

type Pending = { id?: string; kind?: string; expiresAt?: unknown };
export type ExpiryThread = {
  id: string;
  projectId?: string | null;
  archivedAt?: string | null;
  pendingRuntimeRequest?: Pending | null;
};
export type ExpiryEvent = {
  kind: string;
  snapshot?: { threads?: ExpiryThread[] } | null;
  thread?: ExpiryThread | null;
  threadId?: string;
};

export function createExpiryWarner({
  owner,
  send,
  now = Date.now,
  setTimer = (job, ms) => setTimeout(job, ms),
  clearTimer = (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
  log = () => {},
}: {
  /** The bot the thread belongs to, or null. */
  owner: (thread: ExpiryThread) => Promise<{ slug: string; name: string; mainThreadId?: string | null } | null>;
  send: (payload: PushPayload) => Promise<unknown>;
  now?: () => number;
  setTimer?: (job: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
  log?: (line: string) => void;
}) {
  /** thread → the request being waited for and its timer. */
  const timers = new Map<string, { request: string; timer: unknown }>();
  /** `thread:request` already warned: T3 repeats events. */
  const warned = new Set<string>();

  const cancel = (threadId: string) => {
    const held = timers.get(threadId);
    if (held) clearTimer(held.timer);
    timers.delete(threadId);
  };

  async function fire(thread: ExpiryThread, request: Pending & { id: string }) {
    timers.delete(thread.id);
    const key = `${thread.id}:${request.id}`;
    if (warned.has(key)) return;
    warned.add(key);
    const mine = await owner(thread).catch(() => null);
    if (!mine) return;
    const left = Math.max(0, (parseExpiry(request.expiresAt) ?? 0) - now());
    const minutes = Math.max(1, Math.ceil(left / 60_000));
    await send({
      title: mine.name,
      body: tr("push.expires", { minutes }),
      tag: waitingTag(mine.slug, thread.id),
      url: `/?bot=${encodeURIComponent(mine.slug)}&thread=${encodeURIComponent(thread.id)}`,
      bot: mine.slug,
      ...(thread.id !== mine.mainThreadId ? { thread: thread.id } : {}),
      timestamp: now(),
      kind: "waiting",
      ...(parseExpiry(request.expiresAt) === null ? {} : { expiresAt: parseExpiry(request.expiresAt)! }), // #289
    }).catch((error) => log(`[approvals] expiry warning for ${mine.slug} failed: ${error?.message ?? error}`));
  }

  function look(thread: ExpiryThread) {
    const request = thread.pendingRuntimeRequest;
    const held = timers.get(thread.id);
    if (!request?.id || thread.archivedAt) return cancel(thread.id);
    if (held?.request === request.id) return;
    cancel(thread.id);
    const delay = warnDelay(request.expiresAt, now());
    if (delay === null || warned.has(`${thread.id}:${request.id}`)) return;
    timers.set(thread.id, {
      request: request.id,
      timer: setTimer(() => void fire(thread, request as Pending & { id: string }), delay),
    });
  }

  return {
    noticeShell(event: ExpiryEvent) {
      if (event.kind === "snapshot") for (const thread of event.snapshot?.threads ?? []) look(thread);
      else if (event.kind === "thread.updated" && event.thread) look(event.thread);
      else if (event.kind === "thread.removed" && event.threadId) cancel(event.threadId);
    },
    /** The window in which a warning goes out, for the words on the card. */
    windowMs: EXPIRY_WARN_MS,
    /** Threads with a warning still to come (the tests read it). */
    waiting: () => timers.size,
    stop() {
      for (const threadId of timers.keys()) cancel(threadId);
    },
  };
}
