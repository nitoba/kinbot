// fork: failures the person dismissed from Needs you. A failed run stays on the page until the person says they have seen it
// (the Dismiss button), so the list can empty; an approval or a question leaves by being answered and has no Dismiss. A dismissal
// is for that failure: it remembers the time of the run that failed, so the same chat failing again later is a new item. It is
// kept in this browser; the failure itself stays in the chat and on the Work board's Done column.
import { create } from "zustand";

const KEY = "kinbot.needs.dismissed";
/** Longer than the page keeps a failure (needsYou.ts FAILED_WINDOW), so a dismissal outlives the item it hides. */
const KEEP_MS = 8 * 86_400_000;

/** Thread id → the `at` of the failed run that was dismissed. */
export type Dismissed = Readonly<Record<string, string>>;

/** Whether a failure at `at` in thread `id` was dismissed: the same run, or an older one. */
export function isDismissed(dismissed: Dismissed, id: string, at: string): boolean {
  const seen = dismissed[id];
  return seen !== undefined && Date.parse(at) <= Date.parse(seen);
}

/** The dismissals still worth keeping at `now`. */
export function pruneDismissed(dismissed: Dismissed, now: number): Dismissed {
  return Object.fromEntries(Object.entries(dismissed).filter(([, at]) => Date.parse(at) >= now - KEEP_MS));
}

function read(): Dismissed {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
    );
  } catch {
    return {};
  }
}

function write(dismissed: Dismissed) {
  try {
    localStorage.setItem(KEY, JSON.stringify(dismissed));
  } catch {
    // Private mode or a full disk: the dismissal lasts for this session.
  }
}

type Store = { dismissed: Dismissed };
export const useDismissed = create<Store>(() => ({ dismissed: read() }));

/** Dismisses the failure shown at `at` in thread `id`. */
export function dismissFailure(id: string, at: string, now = Date.now()) {
  const dismissed = pruneDismissed({ ...useDismissed.getState().dismissed, [id]: at }, now);
  write(dismissed);
  useDismissed.setState({ dismissed });
}
