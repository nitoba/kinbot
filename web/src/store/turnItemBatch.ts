import { nextBeat } from "../lib/kinbot/beat.ts";
import type { TurnItem } from "../lib/types";

/**
 * Turn items arrive as cumulative snapshots, one event per streamed chunk, and each one used to rebuild the
 * chat. The batcher keeps only the latest snapshot of every item and hands the lot over once per animation
 * frame, so a burst of chunks costs one render. Nothing is dropped: every item queued is applied by the next
 * frame (or by `flush`, which anything that must see the items in order calls first).
 */
export type FrameScheduler = (run: () => void) => () => void;

/** The next animation frame, or a short timer when none comes (a hidden tab paints no frames). */
export const nextFrame: FrameScheduler = (run) => {
  let done = false;
  const once = () => {
    if (done) return;
    done = true;
    cancel();
    run();
  };
  const frame = requestAnimationFrame(once);
  const timer = setTimeout(once, 120);
  const cancel = () => {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
  };
  return () => {
    done = true;
    cancel();
  };
};

/** Several bots writing in a room: their words land together, a few times a second, instead of redoing the room on every frame.
 * A moment before a beat, so they are drawn with what moves on it. */
const ROOM_BEATS = 2;
const TO_DRAW_MS = 12;
export const roomBeat: FrameScheduler = (run) => {
  const now = performance.now() + TO_DRAW_MS;
  const timer = setTimeout(run, nextBeat(now, ROOM_BEATS) - now);
  return () => clearTimeout(timer);
};

export type TurnItemBatcher = {
  queue(threadId: string, item: TurnItem): void;
  /** Applies what waits for a thread, or for every thread, now. */
  flush(threadId?: string): void;
  /** Forgets what waits for a thread (a snapshot or a deletion replaces it). */
  drop(threadId: string): void;
};

/** Without a scheduler the batcher uses animation frames where there are any, and applies at once where there are none (workers, tests). */
export function createTurnItemBatcher(
  apply: (threadId: string, items: TurnItem[]) => void,
  scheduler?: FrameScheduler | null,
): TurnItemBatcher {
  const waiting = new Map<string, Map<string, TurnItem>>();
  let cancel: (() => void) | null = null;

  const flush = (threadId?: string) => {
    const threads = threadId === undefined ? [...waiting.keys()] : waiting.has(threadId) ? [threadId] : [];
    for (const id of threads) {
      const items = waiting.get(id);
      waiting.delete(id);
      if (items?.size) apply(id, [...items.values()]);
    }
    if (!waiting.size && cancel) {
      cancel();
      cancel = null;
    }
  };

  return {
    queue(threadId, item) {
      const schedule =
        scheduler === undefined ? (typeof requestAnimationFrame === "function" ? nextFrame : null) : scheduler;
      if (!schedule) {
        apply(threadId, [item]);
        return;
      }
      let items = waiting.get(threadId);
      if (!items) waiting.set(threadId, (items = new Map()));
      items.set(item.id, item);
      cancel ??= schedule(() => {
        cancel = null;
        flush();
      });
    },
    flush,
    drop(threadId) {
      waiting.delete(threadId);
    },
  };
}
