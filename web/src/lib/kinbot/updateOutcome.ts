// What Settings → Updates and the toast say when an update didn't stay (docs/self-hosting.md, "Updates that undo
// themselves"). The gateway keeps the last run of the guarded update; this turns it into one sentence the person can act on.
import type { LastUpdate, UpdateNotice } from "../api";
import { t } from "../i18n.ts";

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
  const reason = sentence(last.reason ?? t("update.didntWork"));
  if (last.phase === "rolledBack") {
    return {
      kind: "undone",
      title: t("update.undone"),
      detail: t(last.restored ? "update.undone.restored" : "update.undone.detail", { reason, version: running }),
    };
  }
  if (last.phase === "deferred") {
    // Only the two reasons the app looks at again by itself (T3 Code changing, or answering) are "waiting".
    if (last.code === "t3-incompatible")
      return {
        kind: "waiting",
        title: t("update.waiting", { version: last.to }),
        detail: t("update.waiting.detail", { reason, version: running }),
      };
    if (last.code === "t3-down")
      return {
        kind: "waiting",
        title: t("update.waiting", { version: last.to }),
        detail: t("update.waiting.t3", { reason, version: running }),
      };
    return {
      kind: "failed",
      title: t("update.failed", { version: last.to }),
      detail: t("update.failed.detail", {
        reason: capitalized(last.reason ?? t("update.didntWork")),
        running,
        next: last.to,
      }),
    };
  }
  return null;
}

/** The toast after an automatic update that didn't stay. */
export function undoneToast(notice: UpdateNotice): string {
  const next = notice.version;
  const version = notice.from;
  const reason = notice.reason ? sentence(notice.reason) : null;
  if (notice.kind === "rolledBack")
    return t("update.toast.undone", { reason: reason ?? t("update.toast.didntStart", { version: next }), version });
  if (notice.kind === "deferred")
    return t("update.toast.waiting", { reason: reason ?? t("update.toast.notReady", { version: next }), version });
  return reason
    ? t("update.toast.failedBecause", { next, reason, version })
    : t("update.toast.failed", { next, version });
}
