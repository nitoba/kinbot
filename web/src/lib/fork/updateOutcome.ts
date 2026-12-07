// fork: what Settings → Updates and the toast say when an update didn't stay (docs/self-hosting.md, "Updates that undo
// themselves"). The gateway keeps the last run of the guarded update; this turns it into one sentence the person can act on.
import type { LastUpdate, UpdateNotice } from "../api";

/** A reason ends in one full stop, whatever the gateway wrote. */
const sentence = (text: string) => `${text.trim().replace(/[.\s]+$/, "")}.`;
/** A reason that starts a sentence of its own starts with a capital, unless it starts with a version ("v0.3.0 didn't answer"). */
const capitalized = (text: string) => sentence(text).replace(/^(?!v\d)\p{L}/u, (letter) => letter.toUpperCase());

/** `undone`: rolled back. `waiting`: held back, and tried again by itself. `failed`: stopped for good, until the person updates again. */
export type Outcome = { kind: "undone" | "waiting" | "failed"; title: string; detail: string };

/**
 * The card for the last update, or null when there is nothing to say: it worked, it is still going, or it is old news
 * (this copy is no longer the one it left). `running` is the version this copy runs.
 */
export function updateOutcome(last: LastUpdate | null | undefined, running: string): Outcome | null {
  if (!last || last.from !== running || last.to === running) return null;
  const reason = sentence(last.reason ?? "it didn't work");
  if (last.phase === "rolledBack") {
    return {
      kind: "undone",
      title: "Update undone",
      detail: `${reason} Kinbot is on v${running} again${last.restored ? ", with your data as it was before the update" : ""}.`,
    };
  }
  if (last.phase === "deferred") {
    // Only the two reasons the app looks at again by itself (T3 Code changing, or answering) are "waiting".
    if (last.code === "t3-incompatible")
      return {
        kind: "waiting",
        title: `v${last.to} is waiting`,
        detail: `${reason} Kinbot stays on v${running} until then.`,
      };
    if (last.code === "t3-down")
      return {
        kind: "waiting",
        title: `v${last.to} is waiting`,
        detail: `${reason} Kinbot stays on v${running} and tries again when T3 Code answers.`,
      };
    return {
      kind: "failed",
      title: `v${last.to} wasn't installed`,
      detail: `${capitalized(last.reason ?? "it didn't work")} Kinbot stays on v${running} and won't try v${last.to} again on its own. Update from Settings → Updates when you want to try again.`,
    };
  }
  return null;
}

/** The toast after an automatic update that didn't stay. */
export function undoneToast(notice: UpdateNotice): string {
  const v = `v${notice.version}`;
  const reason = notice.reason ? sentence(notice.reason) : null;
  if (notice.kind === "rolledBack")
    return `Update undone: ${reason ?? `${v} didn't start.`} You're on v${notice.from}.`;
  if (notice.kind === "deferred")
    return `Update waiting: ${reason ?? `${v} isn't ready for this setup.`} You're on v${notice.from}.`;
  return `Couldn't update to ${v} automatically${reason ? `: ${reason}` : "."} You're on v${notice.from}.`;
}
