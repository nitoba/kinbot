// The pieces of "never fail silently" (#57) that a person presses or reads: the line a conversation shows when a
// turn ended with nothing to read, and the Try again and Stop buttons of a stuck or failed run. They reuse the notices
// the app already has (the watchdog's amber card, the red failed state), so a problem looks like a problem everywhere.
import { t } from "../../lib/i18n";
import { clsx } from "clsx";
import { OctagonXIcon, RotateCwIcon } from "../../icons";
import { useMemo, useRef, useState } from "react";
import { toast } from "../../store";
import { stopRun, tryAgain, type TryResult } from "../../lib/kinbot/retryTurn";
import { silentTurn } from "../../lib/kinbot/silentTurn";
import type { Bot, Run, TurnItem } from "../../lib/types";
import { richButton, type RichVariant } from "./richButton";
import { ShimmerText } from "./Shimmer";
import { StatusFace } from "./StatusFace";

type Tone = "warn" | "danger";
const TONE: Record<Tone, string> = {
  warn: "border-warn bg-warn-bg text-warn-text hover:border-warn",
  danger: "border-danger/50 bg-danger-bg text-danger-text hover:border-danger",
};

const after = (result: TryResult): string => (result === "nothing" ? t("retry.tryAgain") : t(`silent.${result}`));

/**
 * Sends the person's last message again, once, for the run `runId` (the one the notice is about). "Sent again" stays until the
 * page moves on; asking twice is one message (retryTurn), and a failure says so and leaves the button ready. `stop`: the run
 * is still going, so it is stopped first. If the run is not the latest any more, nothing is touched and the button says so.
 */
export function TryAgainButton({
  bot,
  threadId,
  runId,
  stop = false,
  tone = "warn",
  className,
  rich,
}: {
  bot: Pick<Bot, "slug" | "name">;
  threadId: string;
  runId?: string;
  stop?: boolean;
  tone?: Tone;
  className?: string;
  /** In a rich card's footer: the card's own button look. */
  rich?: RichVariant;
}) {
  const [state, setState] = useState<"idle" | "sending" | TryResult>("idle");
  // Two presses in one tick both see "idle" in their closure; the ref is what makes the second one nothing.
  const busy = useRef(false);
  const press = async () => {
    if (busy.current || state !== "idle") return;
    busy.current = true;
    setState("sending");
    try {
      const result = await tryAgain(bot, threadId, { stop, runId });
      setState(result === "nothing" ? "idle" : result);
    } catch {
      setState("idle");
      toast(t("silent.sendFailed"));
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
      className={
        rich
          ? richButton(rich, className)
          : clsx(
              "kin-state-btn inline-flex items-center gap-1.5 rounded-lg border font-medium focus-visible:outline-2 focus-visible:outline-focus disabled:opacity-60",
              TONE[tone],
              className,
            )
      }
    >
      <RotateCwIcon size={13} aria-hidden="true" />
      {state === "sending" ? (
        <ShimmerText>{t("silent.sending")}</ShimmerText>
      ) : state === "idle" ? (
        t("retry.tryAgain")
      ) : (
        after(state)
      )}
    </button>
  );
}

/** Stops a stuck run, the way Stop does in its chat: that run, and only while it is the one going. */
export function StopRunButton({
  threadId,
  runId,
  className,
  rich,
}: {
  threadId: string;
  runId?: string;
  className?: string;
  /** In a rich card's footer: the card's own button look. */
  rich?: RichVariant;
}) {
  const [state, setState] = useState<"idle" | "stopping" | "stopped" | "moved" | "finished">("idle");
  const busy = useRef(false);
  const press = async () => {
    if (busy.current || state !== "idle") return;
    busy.current = true;
    setState("stopping");
    try {
      setState(await stopRun(threadId, runId));
    } catch {
      setState("idle");
      toast(t("silent.stopFailed"));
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
      className={
        rich
          ? richButton(rich, className)
          : clsx(
              "kin-state-btn inline-flex items-center gap-1.5 rounded-lg border border-line-strong bg-fill-1 font-medium text-fg hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus disabled:opacity-60",
              className,
            )
      }
    >
      <OctagonXIcon size={13} aria-hidden="true" />
      {state === "stopping" ? (
        <ShimmerText>{t("silent.stopping")}</ShimmerText>
      ) : state === "stopped" ? (
        t("silent.stopped")
      ) : state === "moved" ? (
        t("silent.moved")
      ) : state === "finished" ? (
        t("silent.finished")
      ) : (
        t("silent.stop")
      )}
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
        aria-label={t("silent.title", { bot: bot.name })}
        className="kin-silent fade-up w-full max-w-[560px] overflow-hidden rounded-[14px] border border-warn bg-card"
      >
        <header className="flex items-center gap-3 bg-warn-bg px-3.5 py-2.5">
          <StatusFace bot={bot} status="stuck" size={28} badge={false} />
          <div className="min-w-0 flex-1">
            <h3 className="truncate text-[14px] font-semibold text-fg">{t("silent.title", { bot: bot.name })}</h3>
            <p className="text-[12.5px] text-muted">{turn.message ? t("silent.textWithMessage") : t("silent.text")}</p>
          </div>
        </header>
        {turn.message && (
          <div className="flex flex-wrap items-center gap-2 px-3 py-2.5">
            <TryAgainButton
              bot={bot}
              threadId={threadId}
              runId={turn.runId}
              className="h-9 px-3.5 text-[13px] max-sm:min-h-11"
            />
          </div>
        )}
      </section>
    </div>
  );
}
