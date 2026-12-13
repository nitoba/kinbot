// (#297) A bot's changes to itself as the gateway keeps them (server/self-changes.mts): read once per bot and shared, so the
// chat's card and "What I did" agree, and an Undo in one shows in the other at once.
import { useEffect, useSyncExternalStore } from "react";

export type ChangeDiffLine = { op: "-" | "+"; text: string };
export type ChangeView = {
  id: string;
  kind: "instructions" | "skill" | "setting";
  target: string;
  summary: string;
  detail: string;
  at: string;
  undoneAt?: string;
  diff: ChangeDiffLine[];
  more: number;
};
/** Why Undo didn't go through: changed since, deleted since, no longer kept, or the gateway couldn't be reached. */
export type UndoProblem = "stale" | "gone" | "unknown" | "failed";
export type ChangeState =
  | { phase: "loading" }
  | { phase: "missing" }
  | { phase: "ready"; change: ChangeView; undoing: boolean; problem: UndoProblem | null };

type BotChanges = {
  loaded: boolean;
  changes: Map<string, ChangeView>;
  undoing: Set<string>;
  problems: Map<string, UndoProblem>;
};

const bots = new Map<string, BotChanges>();
const listeners = new Set<() => void>();
const loading = new Map<string, Promise<void>>();
let version = 0;
const emit = () => {
  version++;
  for (const listener of listeners) listener();
};
const entry = (slug: string): BotChanges => {
  let found = bots.get(slug);
  if (!found) bots.set(slug, (found = { loaded: false, changes: new Map(), undoing: new Set(), problems: new Map() }));
  return found;
};

function parse(value: unknown): ChangeView | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (typeof v.id !== "string" || typeof v.summary !== "string" || !Array.isArray(v.diff)) return null;
  return {
    id: v.id,
    kind: v.kind === "skill" || v.kind === "setting" ? v.kind : "instructions",
    target: typeof v.target === "string" ? v.target : "",
    summary: v.summary,
    detail: typeof v.detail === "string" ? v.detail : "",
    at: typeof v.at === "string" ? v.at : "",
    ...(typeof v.undoneAt === "string" ? { undoneAt: v.undoneAt } : {}),
    diff: v.diff.flatMap((line) =>
      line && typeof line === "object" && (line.op === "-" || line.op === "+") && typeof line.text === "string"
        ? [{ op: line.op as "-" | "+", text: line.text }]
        : [],
    ),
    more: typeof v.more === "number" ? v.more : 0,
  };
}

/** Reads the bot's changes again: after a new card shows up, and when the page comes back. */
export function loadChanges(slug: string): Promise<void> {
  const running = loading.get(slug);
  if (running) return running;
  const work = fetch(`/api/bots/changes?slug=${encodeURIComponent(slug)}`)
    .then((response) => (response.ok ? response.json() : Promise.reject(new Error(String(response.status)))))
    .then((body: { changes?: unknown[] }) => {
      const held = entry(slug);
      held.changes = new Map(
        (body.changes ?? []).flatMap((value) => {
          const change = parse(value);
          return change ? [[change.id, change] as const] : [];
        }),
      );
      held.loaded = true;
    })
    .catch(() => {
      entry(slug).loaded = true;
    })
    .finally(() => {
      loading.delete(slug);
      emit();
    });
  loading.set(slug, work);
  return work;
}

export async function undoChange(slug: string, id: string): Promise<void> {
  const held = entry(slug);
  if (held.undoing.has(id)) return;
  held.undoing.add(id);
  held.problems.delete(id);
  emit();
  try {
    const response = await fetch("/api/bots/changes/undo", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug, id }),
    });
    const body = (await response.json().catch(() => ({}))) as { change?: unknown; reason?: unknown };
    const change = parse(body.change);
    if (change) held.changes.set(id, change);
    if (!response.ok)
      held.problems.set(
        id,
        body.reason === "stale" || body.reason === "gone" || body.reason === "unknown" ? body.reason : "failed",
      );
  } catch {
    held.problems.set(id, "failed");
  } finally {
    held.undoing.delete(id);
    emit();
  }
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** One change, read from the gateway the first time it is asked for; a change it doesn't keep any more is "missing". */
export function useChange(slug: string, id: string): ChangeState {
  useSyncExternalStore(subscribe, () => version);
  const held = entry(slug);
  const change = held.changes.get(id);
  useEffect(() => {
    // A change made a moment ago isn't in what was read before: read again once.
    if (slug && !change && !loading.has(slug)) void loadChanges(slug);
  }, [slug, change]);
  if (change) return { phase: "ready", change, undoing: held.undoing.has(id), problem: held.problems.get(id) ?? null };
  return held.loaded && !loading.has(slug) ? { phase: "missing" } : { phase: "loading" };
}
