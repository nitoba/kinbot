// fork: what Settings → Updates and the toast say when an update didn't stay (docs/self-hosting.md, "Updates that undo
// themselves"). The gateway keeps the last run of the guarded update; this turns it into one sentence the person can act on.
import type { LastUpdate, UpdateNotice } from "../api";

/** A reason ends in one full stop, whatever the gateway wrote. */
const sentence = (text: string) => `${text.trim().replace(/[.\s]+$/, "")}.`;

export type Outcome = { kind: "undone" | "waiting"; title: string; detail: string };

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
  if (last.phase === "deferred")
    return {
      kind: "waiting",
      title: `v${last.to} is waiting`,
      detail: `${reason} Kinbot stays on v${running} until then.`,
    };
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
