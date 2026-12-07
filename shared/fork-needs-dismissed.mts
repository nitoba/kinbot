// fork: the failures a person dismissed from Needs you, as a pure model shared by the gateway (which keeps them in
// <appDir>/needs-dismissed.json, so a dismiss on the phone empties the list on the desktop too) and the web app (which
// filters the list with them). A dismissal is for one failed run: the thread's id and the time that run failed. The same chat
// failing again later has a newer time, so it is a new item and comes back. Entries older than `KEEP_MS` are dropped on every
// write and every read: the page stops listing a failure after a week anyway (needsYou.ts FAILED_WINDOW).

/** Thread id → the time (ISO) of the failed run that was dismissed: the newest one. */
export type Dismissed = Readonly<Record<string, string>>;

export const KEEP_MS = 30 * 86_400_000;
/** More than a person will ever dismiss in KEEP_MS; a bound so the file can't grow without limit. */
export const MAX_ENTRIES = 2_000;
const MAX_ID = 200;
/** A clock a little ahead of the gateway's is fine; a run that failed tomorrow is not. */
const SKEW_MS = 60 * 60_000;

/** Whether a failure of `id` at `at` was dismissed: that run, or an older one. */
export function isDismissed(dismissed: Dismissed, id: string, at: string): boolean {
  const seen = dismissed[id];
  return seen !== undefined && Date.parse(at) <= Date.parse(seen);
}

/** The dismissals still worth keeping at `now`, newest first when the cap cuts. */
export function pruneDismissed(dismissed: Dismissed, now: number): Dismissed {
  const kept = Object.entries(dismissed).filter(([, at]) => Date.parse(at) >= now - KEEP_MS);
  const newest =
    kept.length > MAX_ENTRIES
      ? kept.toSorted((a, b) => Date.parse(b[1]) - Date.parse(a[1])).slice(0, MAX_ENTRIES)
      : kept;
  return Object.fromEntries(newest);
}

const sameList = (a: Dismissed, b: Dismissed) => {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
};

/** `dismissed` plus this failure; an older run never takes the place of a newer one already dismissed. The very same list when nothing changed. */
export function dismiss(dismissed: Dismissed, id: string, at: string, now: number): Dismissed {
  const seen = dismissed[id];
  const next = pruneDismissed(
    seen !== undefined && Date.parse(seen) >= Date.parse(at) ? dismissed : { ...dismissed, [id]: at },
    now,
  );
  return sameList(next, dismissed) ? dismissed : next;
}

export type Dismissal = { id: string; at: string };

/** A request body: one failed run. Anything else is refused. */
export function parseDismissal(
  input: unknown,
  now: number,
): { ok: true; value: Dismissal } | { ok: false; error: string } {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, error: "Expected an object." };
  const { id, at } = input as Record<string, unknown>;
  if (typeof id !== "string" || !id || id.length > MAX_ID) return { ok: false, error: "Bad thread id." };
  if (typeof at !== "string" || at.length > 40 || Number.isNaN(Date.parse(at)))
    return { ok: false, error: "Bad time." };
  if (Date.parse(at) > now + SKEW_MS) return { ok: false, error: "That run hasn't failed yet." };
  return { ok: true, value: { id, at } };
}

/** What a file or a response holds, kept only where it is a thread id and a time: a damaged file is an empty list. */
export function parseDismissed(input: unknown): Dismissed {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  return Object.fromEntries(
    Object.entries(input).filter(
      (entry): entry is [string, string] =>
        entry[0].length > 0 &&
        entry[0].length <= MAX_ID &&
        typeof entry[1] === "string" &&
        !Number.isNaN(Date.parse(entry[1])),
    ),
  );
}
