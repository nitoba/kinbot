// fork: the pieces of "never fail silently" (#57) that a person presses or reads: the line a conversation shows when a
// turn ended with nothing to read, and the Try again and Stop buttons of a stuck or failed run. They reuse the notices
// the app already has (the watchdog's amber card, the red failed state), so a problem looks like a problem everywhere.
import { clsx } from "clsx";
import { OctagonX, RotateCw } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { interrupt, toast } from "../../store";
import { tryAgain } from "../../lib/fork/retryTurn";
import { silentTurn, type ResendableMessage } from "../../lib/fork/silentTurn";
import type { Bot, Run, TurnItem } from "../../lib/types";
import { ShimmerText } from "./Shimmer";
import { StatusFace } from "./StatusFace";

type Tone = "warn" | "danger";
const TONE: Record<Tone, string> = {
  warn: "border-warn bg-warn-bg text-warn-text hover:border-warn",
  danger: "border-danger/50 bg-danger-bg text-danger-text hover:border-danger",
};

/**
 * Sends the person's last message again, once. "Sent again" stays until the page moves on; asking twice is one message
 * (retryTurn), and a failure says so and leaves the button ready. `stop`: the run is still going, so it is stopped first.
 */
export function TryAgainButton({
  bot,
  threadId,
  stop = false,
  message,
  tone = "warn",
  className,
}: {
  bot: Pick<Bot, "slug" | "name">;
  threadId: string;
  stop?: boolean;
  /** What to send, when the page already holds it; otherwise it is read from the thread. */
  message?: ResendableMessage | null;
  tone?: Tone;
  className?: string;
}) {
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  // Two presses in one tick both see "idle" in their closure; the ref is what makes the second one nothing.
  const busy = useRef(false);
  const press = async () => {
    if (busy.current || state !== "idle") return;
    busy.current = true;
    setState("sending");
    try {
      const result = await tryAgain(bot, threadId, { stop, message });
      setState(result === "nothing" ? "idle" : "sent");
    } catch {
      setState("idle");
      toast("Couldn't send it again. Try again in a moment.");
    } finally {
      busy.current = false;
    }
  };
  return (
    <button
      type="button"
      onClick={() => void press()}
      disabled={state !== "idle"}
      aria-busy={state === "sending" || undefined}
      className={clsx(
        "kin-state-btn inline-flex items-center gap-1.5 rounded-lg border font-medium focus-visible:outline-2 focus-visible:outline-focus disabled:opacity-60",
        TONE[tone],
        className,
      )}
    >
      <RotateCw size={13} aria-hidden="true" />
      {state === "sending" ? <ShimmerText>Sending…</ShimmerText> : state === "sent" ? "Sent again" : "Try again"}
    </button>
  );
}

/** Stops a stuck run, the way Stop does in its chat. */
export function StopRunButton({ threadId, className }: { threadId: string; className?: string }) {
  const [state, setState] = useState<"idle" | "stopping" | "stopped">("idle");
  const busy = useRef(false);
  const press = async () => {
    if (busy.current || state !== "idle") return;
    busy.current = true;
    setState("stopping");
    try {
      await interrupt(threadId);
      setState("stopped");
    } catch {
      setState("idle");
      toast("Couldn't stop it. Try again in a moment.");
    } finally {
      busy.current = false;
    }
  };
  return (
    <button
      type="button"
      onClick={() => void press()}
      disabled={state !== "idle"}
      aria-busy={state === "stopping" || undefined}
      className={clsx(
        "kin-state-btn inline-flex items-center gap-1.5 rounded-lg border border-line-strong bg-fill-1 font-medium text-fg hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus disabled:opacity-60",
        className,
      )}
    >
      <OctagonX size={13} aria-hidden="true" />
      {state === "stopping" ? <ShimmerText>Stopping…</ShimmerText> : state === "stopped" ? "Stopped" : "Stop"}
    </button>
  );
}

/**
 * The system line a conversation shows when its latest turn completed with nothing to read: "Atlas finished without
 * replying", and Try again. It is read from the turn itself, so it is there whenever the chat is opened, however late.
 */
export function EmptyReplyNotice({
  bot,
  threadId,
  runs,
  items,
}: {
  bot: Bot;
  threadId: string;
  runs: readonly Run[];
  items: readonly TurnItem[];
}) {
  const turn = useMemo(() => silentTurn(runs, items), [runs, items]);
  if (!turn) return null;
  return (
    <div className="my-2" role="status" aria-atomic="true">
      <section
        data-run={turn.runId}
        aria-label={`${bot.name} finished without replying`}
        className="kin-silent fade-up w-full max-w-[560px] overflow-hidden rounded-[14px] border border-warn bg-card"
      >
        <header className="flex items-center gap-3 bg-warn-bg px-3.5 py-2.5">
          <StatusFace bot={bot} status="stuck" size={28} badge={false} />
          <div className="min-w-0 flex-1">
            <h3 className="truncate text-[14px] font-semibold text-fg">{bot.name} finished without replying</h3>
            <p className="text-[12.5px] text-muted">
              {turn.message
                ? "It ended its turn with nothing written. Send your message again."
                : "It ended its turn with nothing written."}
            </p>
          </div>
        </header>
        {turn.message && (
          <div className="flex flex-wrap items-center gap-2 px-3 py-2.5">
            <TryAgainButton
              bot={bot}
              threadId={threadId}
              message={turn.message}
              className="h-9 px-3.5 text-[13px] max-sm:min-h-11"
            />
          </div>
        )}
      </section>
    </div>
  );
}
