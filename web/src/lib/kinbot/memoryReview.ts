// "What <bot> knows about you" as the page holds it (issue #66, boards `17 · Memory`). The gateway keeps the ledger
// (server/memory-review.mts); this file reads it, keeps it in step with another tab or device (`memory` on /api/events, and a
// slow beat as a fallback), sends each change, and holds the Undo toast. What a memory is, and how a day is named, is
// shared/memory-review.mts, so the page and the gateway read the same words the same way.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { t } from "../i18n.ts";
import type {
  MemoryEntry,
  MemoryGroup,
  MemoryMode,
  MemoryReview,
  MemoryReviewEvent,
  MemorySettings,
  MemorySide,
  MemoryTurnSummary,
} from "../../../../shared/memory-review.mts";

export type {
  MemoryEntry,
  MemoryGroup,
  MemoryMode,
  MemoryReview,
  MemoryReviewEvent,
  MemorySettings,
  MemoryTurnSummary,
};

/** What a failed write says, with the entry as the gateway holds it now when the memory changed somewhere else. */
export class MemoryChangeError extends Error {
  readonly code: string;
  readonly status: number;
  readonly entry: MemoryEntry | null;
  constructor(message: string, code: string, status: number, entry: MemoryEntry | null) {
    super(message);
    this.code = code;
    this.status = status;
    this.entry = entry;
  }
}

export async function memoryRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...init,
    cache: "no-store",
    headers: init.body ? { "content-type": "application/json" } : undefined,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok)
    throw new MemoryChangeError(
      typeof body?.found === "string"
        ? t("memory.secret", { found: body.found })
        : (body?.error ?? `HTTP ${res.status}`),
      body?.code ?? "",
      res.status,
      body?.entry ?? null,
    );
  return body as T;
}

const request = memoryRequest;
const base = (slug: string) => `/api/bots/${encodeURIComponent(slug)}/memory`;
const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

export const memoryReviewApi = {
  review: (slug: string) => request<MemoryReview>(`${base(slug)}/review`),
  settings: (slug: string, patch: Partial<MemorySettings>) =>
    request<{ settings: MemorySettings }>(`${base(slug)}/settings`, json("PUT", patch)).then(
      (answer) => answer.settings,
    ),
  add: (slug: string, input: { text: string; label?: string; group?: MemoryGroup; side?: MemorySide }) =>
    request<{ entry: MemoryEntry }>(`${base(slug)}/entries`, json("POST", input)).then((answer) => answer.entry),
  edit: (slug: string, id: string, input: { text: string; expectedUpdatedAt?: string }) =>
    request<{ entry: MemoryEntry }>(`${base(slug)}/entries/${encodeURIComponent(id)}`, json("PATCH", input)).then(
      (answer) => answer.entry,
    ),
  act: (slug: string, id: string, action: "keep" | "decline" | "forget" | "restore") =>
    request<{ entry: MemoryEntry }>(`${base(slug)}/entries/${encodeURIComponent(id)}/${action}`, {
      method: "POST",
      body: "{}",
    }).then((answer) => answer.entry),
  turn: (slug: string, thread: string, run: string | null) =>
    request<MemoryTurnSummary & { showInChat: boolean }>(
      `${base(slug)}/turn?thread=${encodeURIComponent(thread)}${run ? `&run=${encodeURIComponent(run)}` : ""}`,
    ),
};

// ---- What the gateway says changed (the `memory` event), for every piece that follows it ----

type Listener = (event: MemoryReviewEvent) => void;
const listeners = new Set<Listener>();

/** Called by the app's event stream. A tab that made the change hears it too: it knows which ones are its own. */
export function receiveMemoryEvent(raw: unknown) {
  const event = raw as Partial<MemoryReviewEvent> | null;
  if (!event || typeof event.slug !== "string" || typeof event.action !== "string") return;
  for (const listener of listeners) listener(event as MemoryReviewEvent);
}

export function onMemoryEvent(listener: Listener): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

// ---- The review of one bot ----

const BEAT_MS = 6_000;

export type MemoryReviewState = {
  review: MemoryReview | null;
  /** The reason the last read failed, while there is no review to show. */
  error: string | null;
  /** A refresh failed while a review is on screen: it stays, and says it may be out of date. */
  stale: boolean;
  refresh: () => Promise<void>;
  /** Replace what is shown with what a write answered, without waiting for the next read. */
  patch: (change: (review: MemoryReview) => MemoryReview) => void;
};

type Held = { slug: string; review: MemoryReview | null; error: string | null; stale: boolean };

export function useMemoryReview(slug: string): MemoryReviewState {
  // What was read belongs to the bot it was read for: a reply for another bot is never shown under this one.
  const [held, setHeld] = useState<Held>({ slug, review: null, error: null, stale: false });
  const current = held.slug === slug ? held : { slug, review: null, error: null, stale: false };
  const shown = useRef(slug);
  useEffect(() => {
    shown.current = slug;
  }, [slug]);
  const refresh = useCallback(async () => {
    try {
      const next = await memoryReviewApi.review(slug);
      if (shown.current !== slug) return;
      setHeld((before) => ({
        slug,
        review: before.slug === slug && before.review && before.review.revision > next.revision ? before.review : next,
        error: null,
        stale: false,
      }));
    } catch (cause) {
      if (shown.current !== slug) return;
      setHeld((before) => ({
        slug,
        review: before.slug === slug ? before.review : null,
        error: cause instanceof Error ? cause.message : t("words.memoryFailed"),
        stale: true,
      }));
    }
  }, [slug]);
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, BEAT_MS);
    const off = onMemoryEvent((event) => {
      if (event.slug === slug) void refresh();
    });
    const wake = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", wake);
    return () => {
      clearInterval(timer);
      off();
      document.removeEventListener("visibilitychange", wake);
    };
  }, [slug, refresh]);
  const patch = useCallback(
    (change: (review: MemoryReview) => MemoryReview) =>
      setHeld((before) =>
        before.slug === slug && before.review ? { ...before, review: change(before.review) } : before,
      ),
    [slug],
  );
  return { review: current.review, error: current.review ? null : current.error, stale: current.stale, refresh, patch };
}

/** The same review with one entry replaced (or added), the stats counted again. */
export function withEntry(review: MemoryReview, entry: MemoryEntry): MemoryReview {
  const live = entry.status === "active" || entry.status === "pending";
  const entries = [
    ...review.entries.filter((candidate) => candidate.id !== entry.id),
    ...(live ? [entry] : []),
  ].toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));
  return { ...review, entries, stats: statsOf(entries) };
}
export function withoutEntry(review: MemoryReview, id: string): MemoryReview {
  const entries = review.entries.filter((candidate) => candidate.id !== id);
  return { ...review, entries, stats: statsOf(entries) };
}
function statsOf(entries: MemoryEntry[]) {
  const active = entries.filter((entry) => entry.status === "active");
  return {
    remembered: active.length,
    writtenByYou: active.filter((entry) => entry.author === "owner").length,
    pending: entries.filter((entry) => entry.status === "pending").length,
    lastAt: active.reduce<string | null>(
      (best, entry) => (!best || entry.createdAt > best ? entry.createdAt : best),
      null,
    ),
  };
}

// ---- The Undo toast: "Remembered · Deploys only after 6 PM · Undo ⌘Z" ----

export type MemoryToast = {
  key: number;
  slug: string;
  id: string;
  text: string;
  /** `undone`: it was forgotten and can be brought back; `failed`: the undo didn't go through ("Couldn't forget this. It's still saved."). */
  phase: "offer" | "undone" | "failed";
};

let toastState: MemoryToast | null = null;
let toastKey = 0;
const toastListeners = new Set<() => void>();
const toastChanged = () => toastListeners.forEach((listener) => listener());

export const showMemoryToast = (slug: string, id: string, text: string, phase: "offer" | "undone" = "offer") => {
  toastState = { key: ++toastKey, slug, id, text, phase };
  toastChanged();
};
export const undoneMemoryToast = () => {
  if (toastState) toastState = { ...toastState, key: ++toastKey, phase: "undone" };
  toastChanged();
};
export const offerMemoryToast = () => {
  if (toastState) toastState = { ...toastState, key: ++toastKey, phase: "offer" };
  toastChanged();
};
export const failMemoryToast = () => {
  if (toastState) toastState = { ...toastState, phase: "failed" };
  toastChanged();
};
export const dismissMemoryToast = () => {
  if (!toastState) return;
  toastState = null;
  toastChanged();
};
export function useMemoryToast(): MemoryToast | null {
  return useSyncExternalStore(
    (listener) => {
      toastListeners.add(listener);
      return () => void toastListeners.delete(listener);
    },
    () => toastState,
    () => null,
  );
}
