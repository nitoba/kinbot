// fork: the stuck-task notice in Kinbot's look. The gateway's watchdog (server/watchdog.mts) says a task may be stuck;
// the notice sits where the work is, in the conversation: amber like an approval, the bot's face, the bot as the
// subject. It only observes, so the two things it offers are to dismiss it or to open the chat it is about. The live
// region stays mounted while the task runs, so a notice that arrives later is announced (one already drawn would not be).
import { clsx } from "clsx";
import { useState } from "react";
import { selectThread } from "../../store";
import { stuckSentence, stuckTitle, useStuckThreads, type StuckSignal } from "../../lib/fork/watchdog";
import type { Bot } from "../../lib/types";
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
  const signal: StuckSignal | undefined = useStuckThreads(active)[threadId];
  const [dismissed, setDismissed] = useState<string | null>(null);
  const key = signal ? `${signal.signal}:${signal.detail}` : null;
  // A notice that cleared may be announced again if the same signal comes back.
  if (!key && dismissed) setDismissed(null);
  if (!active) return null;
  const shown = signal && dismissed !== key ? signal : null;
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
            {here ? (
              <button type="button" className={button} onClick={() => setDismissed(key)}>
                Dismiss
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
                Open chat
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
  const signal = useStuckThreads()[threadId];
  if (!signal) return null;
  return (
    <span
      data-signal={signal.signal}
      title={stuckSentence(signal.detail)}
      className="kin-chip tabular inline-flex max-w-full items-center gap-1 truncate rounded-md bg-warn-bg px-2 py-0.5 text-[11.5px] font-medium text-warn-text"
    >
      {signal.signal === "card" ? "Waiting a long time" : "May be stuck"}
      <span className="truncate font-normal opacity-80">· {signal.detail}</span>
    </span>
  );
}
