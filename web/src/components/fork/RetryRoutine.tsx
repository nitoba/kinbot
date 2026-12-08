// fork: what a failed run offers besides "Open". "Try again" runs the routine again through T3's `scheduledTasks.runNow`,
// the same call as "Run now" in the Routines page; only a run that came from a routine has one, and the caller leaves it
// out otherwise. "Dismiss" (from #95) tells the gateway the failure was seen. A missed run (#58) has the same three: its
// "Run now" is the same call under the word that fits a run that never started.
import { clsx } from "clsx";
import { RotateCw } from "lucide-react";
import { useState } from "react";
import { dismissFailure } from "../../lib/fork/needsDismissedSync";
import { runTaskNow, toast } from "../../store";
import { ShimmerText } from "./Shimmer";

export function RetryRoutine({
  taskId,
  botName,
  className,
  missed = false,
}: {
  taskId: string;
  botName: string;
  className?: string;
  /** A run that never started: "Run now" rather than "Try again". */
  missed?: boolean;
}) {
  const [state, setState] = useState<"idle" | "running" | "started">("idle");
  const retry = async () => {
    if (state !== "idle") return;
    setState("running");
    try {
      await runTaskNow(taskId);
      setState("started");
      toast(missed ? `${botName} is running it now.` : `${botName} is running it again.`);
    } catch {
      setState("idle");
      toast(missed ? "Couldn't run it. Try again in a moment." : "Couldn't run it again. Try again in a moment.");
    }
  };
  return (
    <button
      type="button"
      onClick={() => void retry()}
      disabled={state !== "idle"}
      aria-busy={state === "running" || undefined}
      className={clsx(
        "kin-state-btn inline-flex items-center gap-1.5 rounded-lg border font-medium focus-visible:outline-2 focus-visible:outline-focus disabled:opacity-60",
        // A failure is red; a run that never started is amber, like the card around it.
        missed
          ? "border-warn/50 bg-warn-bg text-warn-text hover:border-warn"
          : "border-danger/50 bg-danger-bg text-danger-text hover:border-danger",
        className,
      )}
    >
      <RotateCw size={13} aria-hidden="true" />
      {state === "running" ? (
        <ShimmerText>Running…</ShimmerText>
      ) : state === "started" ? (
        missed ? (
          "Running now"
        ) : (
          "Running again"
        )
      ) : missed ? (
        "Run now"
      ) : (
        "Try again"
      )}
    </button>
  );
}

/**
 * "Dismiss" on a failed run: the gateway keeps it, so it is gone on every device until the chat fails again. It leaves
 * Needs you (the page, the badges and Work's column); the run stays in the chat, and in Work's Done with its red badge.
 */
export function DismissFailure({ id, at, className }: { id: string; at: string; className?: string }) {
  return (
    <button
      type="button"
      onClick={() => void dismissFailure(id, at).then((ok) => ok || toast("Couldn't dismiss that. Try again."))}
      className={clsx(
        "kin-state-btn inline-flex items-center gap-1.5 rounded-lg px-2.5 font-medium text-muted hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-focus",
        className,
      )}
    >
      Dismiss
    </button>
  );
}
