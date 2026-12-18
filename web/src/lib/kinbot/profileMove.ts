// Moving a profile (beta) into an organization (#306): what the gateway says about it, and the words for what it says. The
// gateway does the move (server/profile-move.mts); the page asks what it would do, starts it, reads how far it is, and takes it back.
import { create } from "zustand";
import type { MoveBlocker, MoveNote, MovePreview, MoveStep, MoveView } from "../../../../shared/profile-move.mts";
import { t } from "../i18n";
import type { MessageKey } from "../../../../shared/i18n/index.mts";

export type { MoveBlocker, MoveNote, MovePreview, MoveStep, MoveView };
export { MOVE_STEPS } from "../../../../shared/profile-move.mts";

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    cache: "no-store",
    ...init,
    headers: typeof init.body === "string" ? { "content-type": "application/json", ...init.headers } : init.headers,
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok)
    throw Object.assign(new Error(body.error ?? `HTTP ${response.status}`), { status: response.status });
  return body as T;
}

const one = (id: string) => `/api/profile-moves/${encodeURIComponent(id)}`;
export const profileMoveApi = {
  /** Every move that holds, for the profiles' list. */
  list: () => call<{ moves: MoveView[] }>("/api/profile-moves"),
  /** Where the profile's move is, or (none yet) what it would do. `name`: the organization's name the person is typing. */
  get: (id: string, name?: string) =>
    call<{ move: MoveView | null; preview: MovePreview | null }>(
      name === undefined ? one(id) : `${one(id)}?name=${encodeURIComponent(name)}`,
    ),
  start: (id: string, name: string) =>
    call<{ move: MoveView }>(one(id), { method: "POST", body: JSON.stringify({ name }) }),
  resume: (id: string) => call<{ move: MoveView }>(`${one(id)}/resume`, { method: "POST", body: "{}" }),
  undo: (id: string) => call<{ move: MoveView }>(`${one(id)}/undo`, { method: "POST", body: "{}" }),
};

type MovesState = {
  /** Each profile's move that holds, by profile id; null until the gateway answered. */
  moves: Record<string, MoveView> | null;
  /** The profile whose sheet is open. */
  open: string | null;
};
export const useProfileMoves = create<MovesState>(() => ({ moves: null, open: null }));

/** Reads the moves again (after one starts, stops or is taken back). Never throws: with no answer the list keeps what it had. */
export async function readProfileMoves(): Promise<void> {
  try {
    const { moves } = await profileMoveApi.list();
    useProfileMoves.setState({ moves: Object.fromEntries(moves.map((move) => [move.profileId, move])) });
  } catch {
    /* profiles are off, or the gateway is busy: the list shows no move */
  }
}
export const openProfileMove = (id: string) => useProfileMoves.setState({ open: id });
export const closeProfileMove = () => useProfileMoves.setState({ open: null });

/** Whether a move is still going on (the page keeps asking), or has stopped for good. */
export const moveRunning = (move: MoveView | null | undefined) => move?.state === "running";

/** The share of the steps done: the bar's width, 0 to 1. */
export function moveProgress(move: MoveView): number {
  if (move.state === "done" || move.state === "undone") return 1;
  const index = Math.max(0, move.steps.indexOf(move.step));
  return index / (move.steps.length - 1);
}

/** The words of a note: the code picks the sentence, the rest fills it in. */
export function noteText(note: MoveNote): string {
  const key = `org.move.note.${note.code}` as MessageKey;
  return t(key, { name: note.name ?? "", count: note.count ?? 0, detail: note.detail ?? "" });
}
export const blockerText = (blocker: MoveBlocker) => t(`org.move.block.${blocker}` as MessageKey);
export const stepText = (step: MoveStep) => t(`org.move.step.${step}` as MessageKey);

/** A size in the words a person reads: 12 MB, 1.4 GB. */
export function sizeText(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
}
