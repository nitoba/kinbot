// fork: the gateway's stuck-thread watchdog (`GET /api/watchdog`, server/watchdog.mts) as the fork's screens read it: a
// task that loops, keeps failing, has been quiet for an hour or has waited over two hours for an answer. The gateway
// only observes; nothing here stops a run. One poll serves every screen that shows it (the conversation's notice, a
// Work card, the Needs you page), and it runs only while one of them is on screen.
import { useSyncExternalStore } from "react";

export type StuckSignal = { signal: "looping" | "failing" | "quiet" | "card"; detail: string };
export type StuckMap = Readonly<Record<string, StuckSignal>>;

const SIGNALS = new Set<string>(["looping", "failing", "quiet", "card"]);
export const WATCHDOG_POLL_MS = 20_000;

/** What the gateway sent, keeping the entries that are well formed: one bad entry never hides the others. */
export function parseStuck(value: unknown): StuckMap {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const result: Record<string, StuckSignal> = {};
  for (const [threadId, entry] of Object.entries(value)) {
    if (!entry || typeof entry !== "object") continue;
    const { signal, detail } = entry as Record<string, unknown>;
    if (typeof signal === "string" && SIGNALS.has(signal) && typeof detail === "string" && detail.trim())
      result[threadId] = { signal: signal as StuckSignal["signal"], detail: detail.trim() };
  }
  return result;
}

/** The notice's headline: the bot is the subject. A card that waited long is a reminder, not a fault. */
export function stuckTitle(botName: string, signal: StuckSignal["signal"]): string {
  return signal === "card" ? `${botName} is still waiting for you` : `${botName} may be stuck`;
}

/** The detail as a sentence ("No progress for over an hour."). */
export const stuckSentence = (detail: string) => (/[.!?]$/.test(detail) ? detail : `${detail}.`);

let cache: StuckMap = {};
let timer: ReturnType<typeof setInterval> | undefined;
let inflight: AbortController | undefined;
const listeners = new Set<() => void>();
const visible = () => typeof document === "undefined" || document.visibilityState === "visible";

async function refresh() {
  if (!visible()) return;
  inflight?.abort();
  const request = new AbortController();
  inflight = request;
  try {
    const response = await fetch("/api/watchdog", { cache: "no-store", signal: request.signal });
    if (!response.ok) throw new Error("watchdog unavailable");
    const next = parseStuck(await response.json());
    if (inflight !== request) return;
    cache = next;
  } catch {
    // A superseded request says nothing about the current one; any other failure clears what was shown.
    if (inflight !== request || request.signal.aborted) return;
    cache = {};
  }
  for (const listener of listeners) listener();
}

const wake = () => {
  if (visible()) void refresh();
};

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    void refresh();
    timer = setInterval(() => void refresh(), WATCHDOG_POLL_MS);
    document.addEventListener("visibilitychange", wake);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    clearInterval(timer);
    timer = undefined;
    document.removeEventListener("visibilitychange", wake);
    inflight?.abort();
    inflight = undefined;
  };
}

const EMPTY: StuckMap = {};
const unsubscribed = () => () => {};
const snapshot = () => cache;
const serverSnapshot = () => EMPTY;

/** Every thread the watchdog flagged, by id. Nothing is polled while `enabled` is false or nobody subscribes. */
export function useStuckThreads(enabled = true): StuckMap {
  const map = useSyncExternalStore(enabled ? subscribe : unsubscribed, snapshot, serverSnapshot);
  return enabled ? map : EMPTY;
}

/**
 * What the watchdog says about a thread that is the bot's to answer for: a loop, repeated failures, an hour of silence.
 * A "card" waiting long is a reminder that the answer is the person's, so it is not stuck.
 */
export const isStuckSignal = (signal: StuckSignal | undefined): signal is StuckSignal =>
  !!signal && signal.signal !== "card";

/** The stuck signal of one thread, for its face (#57): null when it is fine, or when nobody can say which thread. */
export function useStuckFace(threadId: string | null | undefined): StuckSignal | null {
  const found = useStuckThreads(!!threadId)[threadId ?? ""];
  return isStuckSignal(found) ? found : null;
}
