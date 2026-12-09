// The stuck-task notice in Kinbot's look. The gateway's watchdog (server/watchdog.mts) says a task may be stuck;
// the notice sits where the work is, in the conversation: amber like an approval, the bot's face, the bot as the
// subject. It offers to send the message again or stop the run (#57: the same safe actions as Needs you, which act on the
// run the notice is about and nothing else), to dismiss it (kept on the gateway like a failure's, so Needs you agrees) or to
// open the chat it is about. The live region stays mounted while the task runs, so a notice that arrives later is
// announced (one already drawn would not be).
import { t } from "../../lib/i18n";
import { clsx } from "clsx";
import { useEffect, useState } from "react";
import { selectThread } from "../../store";
import { isDismissed, useDismissed } from "../../lib/kinbot/needsDismissed";
import { loadDismissed, dismissFailure } from "../../lib/kinbot/needsDismissedSync";
import { stuckKey } from "../../lib/kinbot/needsYou";
import { useLiveStuck } from "../../lib/kinbot/useStuck";
import { isStuckSignal, stuckSentence, stuckTitle, type StuckSignal } from "../../lib/kinbot/watchdog";
import type { Bot } from "../../lib/types";
import { StopRunButton, TryAgainButton } from "./SilentTurn";
import { StatusFace } from "./StatusFace";

export function StuckNotice({
  bot,
  threadId,
  active,
  currentThreadId = threadId,
}: {
  bot: Bot;
  threadId: string;
  /** The task is running or waiting on a request: only then is the watchdog asked. */
  active: boolean;
  /** The chat on screen. Inside its own chat there is nowhere to open, so the notice offers Dismiss. */
  currentThreadId?: string | null;
}) {
  const signal: StuckSignal | undefined = useLiveStuck(active)[threadId];
  const [dismissed, setDismissed] = useState<string | null>(null);
  const kept = useDismissed((state) => state.dismissed);
  useEffect(() => void loadDismissed(), []); // what was dismissed on the gateway, on this device or another
  const key = signal ? `${signal.signal}:${signal.detail}` : null;
  // A notice that cleared may be announced again if the same signal comes back.
  if (!key && dismissed) setDismissed(null);
  if (!active) return null;
  // A stuck notice is dismissed on the gateway, for that run only; a long-waiting card is only this tab's.
  const stuck = isStuckSignal(signal);
  const away = stuck && !!signal.since && isDismissed(kept, stuckKey(threadId), signal.since);
  const shown = signal && dismissed !== key && !away ? signal : null;
  const dismiss = () => {
    if (stuck && signal.since) void dismissFailure(stuckKey(threadId), signal.since);
    else setDismissed(key);
  };
  const here = threadId === currentThreadId;
  const button =
    "kin-approval-btn inline-flex h-9 items-center rounded-lg border border-line-strong bg-fill-1 px-3.5 text-[13px] font-medium text-fg max-sm:min-h-11";
  return (
    <div className="my-2" role="status" aria-atomic="true">
      {shown && (
        <section
          data-signal={shown.signal}
          aria-label={stuckTitle(bot.name, shown.signal)}
          className={clsx(
            "kin-stuck fade-up w-full max-w-[560px] overflow-hidden rounded-[14px] border border-warn bg-card",
          )}
        >
          <header className="flex items-center gap-3 bg-warn-bg px-3.5 py-2.5">
            <StatusFace bot={bot} status="waiting" size={28} badge={false} />
            <div className="min-w-0 flex-1">
              <h3 className="truncate text-[14px] font-semibold text-fg">{stuckTitle(bot.name, shown.signal)}</h3>
              <p className="text-[12.5px] text-muted">{stuckSentence(shown.detail)}</p>
            </div>
          </header>
          <div className="flex flex-wrap items-center gap-2 px-3 py-2.5">
            {isStuckSignal(shown) && (
              <>
                <TryAgainButton
                  bot={bot}
                  threadId={threadId}
                  runId={shown.runId}
                  stop
                  className="h-9 px-3.5 text-[13px] max-sm:min-h-11"
                />
                <StopRunButton
                  threadId={threadId}
                  runId={shown.runId}
                  className="h-9 px-3.5 text-[13px] max-sm:min-h-11"
                />
              </>
            )}
            {here ? (
              <button type="button" className={button} onClick={dismiss}>
                {t("needs.dismiss")}
              </button>
            ) : (
              <a
                className={button}
                href={`?thread=${encodeURIComponent(threadId)}`}
                onClick={(event) => {
                  if (event.button === 0 && !event.metaKey && !event.ctrlKey) {
                    event.preventDefault();
                    selectThread(bot, threadId);
                  }
                }}
              >
                {t("needs.openChat")}
              </a>
            )}
          </div>
        </section>
      )}
    </div>
  );
}

/** A Work card's note: the same signal in one line. */
export function StuckChip({ threadId }: { threadId: string }) {
  const signal = useLiveStuck()[threadId];
  if (!signal) return null;
  return (
    <span
      data-signal={signal.signal}
      title={stuckSentence(signal.detail)}
      className="fade-up tabular inline-flex max-w-full items-center gap-1 truncate rounded-md bg-warn-bg px-2 py-0.5 text-[11.5px] font-medium text-warn-text"
    >
      {signal.signal === "card" ? t("stuck.long") : t("stuck.maybe")}
      <span className="truncate font-normal opacity-80">· {signal.detail}</span>
    </span>
  );
}
