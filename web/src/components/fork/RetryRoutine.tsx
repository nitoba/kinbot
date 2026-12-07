// fork: "Try again" on a failed routine run. It runs the routine again through T3's `scheduledTasks.runNow`, the same
// call as "Run now" in the Routines page. Only a run that came from a routine has one; the caller leaves it out otherwise.
import { clsx } from "clsx";
import { RotateCw } from "lucide-react";
import { useState } from "react";
import { runTaskNow, toast } from "../../store";

export function RetryRoutine({ taskId, botName, className }: { taskId: string; botName: string; className?: string }) {
  const [state, setState] = useState<"idle" | "running" | "started">("idle");
  const retry = async () => {
    if (state !== "idle") return;
    setState("running");
    try {
      await runTaskNow(taskId);
      setState("started");
      toast(`${botName} is running it again.`);
    } catch {
      setState("idle");
      toast("Couldn't run it again. Try again in a moment.");
    }
  };
  return (
    <button
      type="button"
      onClick={() => void retry()}
      disabled={state !== "idle"}
      aria-busy={state === "running" || undefined}
      className={clsx(
        "kin-state-btn inline-flex items-center gap-1.5 rounded-lg border border-danger/50 bg-danger-bg font-medium text-danger-text hover:border-danger focus-visible:outline-2 focus-visible:outline-focus disabled:opacity-60",
        className,
      )}
    >
      <RotateCw size={13} aria-hidden="true" className={clsx(state === "running" && "animate-spin")} />
      {state === "running" ? "Running…" : state === "started" ? "Running again" : "Try again"}
    </button>
  );
}
