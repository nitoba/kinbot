// The quiet strip above the composer (#65). Never a modal, never blocks typing, never moves the composer: it rises
// 6 px and fades in over 200 ms. One slot, four voices by priority: the summary failed (Try again), the summary is being
// written (the next message waits), the chat is past 80 % (Summarize / New chat / Dismiss), and past 90 % again after a
// Dismiss. Dismiss is remembered on this device and hides the strip until 90 %.
import { CircleAlertIcon, GaugeIcon, HourglassIcon, RotateCwIcon, XIcon } from "../../icons";
import { useEffect } from "react";
import {
  dismissStrip,
  forgetStripDismissal,
  startFreshFrom,
  summarizeChat,
  useContextInFlight,
  useStripDismissed,
} from "../../lib/kinbot/contextActions";
import { RED_AFTER, stripOf } from "../../lib/kinbot/contextUsage";
import { useChatContext } from "../../lib/kinbot/useChatContext";
import type { Bot } from "../../lib/types";
import { useApp } from "../../store";

export function ContextStrip({ bot, threadId }: { bot: Bot; threadId: string | null | undefined }) {
  const { reading, summarizing, busy, stale } = useChatContext(threadId);
  const offline = useApp((state) => state.offline) || stale;
  const dismissedAt = useStripDismissed((state) => (threadId ? (state.at[threadId] ?? null) : null));
  const pct = reading.kind === "ok" ? reading.pct : null;
  const asking = useContextInFlight((state) => (threadId ? !!state.summarize[threadId] : false));
  const making = useContextInFlight((state) => (threadId ? !!state.fresh[threadId] : false));
  useEffect(() => {
    // Back under the line (it was summarized): the next time it passes 80 % the strip is new again.
    if (threadId && pct !== null && pct <= RED_AFTER) forgetStripDismissal(threadId);
  }, [threadId, pct]);
  if (!threadId) return null;
  const strip = stripOf(reading, dismissedAt);

  let body: React.ReactNode = null;
  let tone: "warn" | "danger" | "quiet" = "danger";
  let key = "";
  if (summarizing.state === "failed") {
    key = "failed";
    body = (
      <>
        <CircleAlertIcon size={14} aria-hidden="true" />
        <span className="kin-ctx-strip-text">Couldn't summarize. Nothing was lost; the chat is as it was.</span>
        <button
          type="button"
          className="kin-ctx-strip-btn"
          disabled={busy || offline || asking}
          onClick={() => void summarizeChat(threadId)}
        >
          <RotateCwIcon size={13} aria-hidden="true" /> Try again
        </button>
      </>
    );
  } else if (summarizing.state === "running") {
    key = "running";
    tone = "quiet";
    body = (
      <>
        <HourglassIcon size={14} aria-hidden="true" />
        <span className="kin-ctx-strip-text">
          {summarizing.automatic
            ? "Tidying up this chat's memory. Your next message waits a moment."
            : "Your next message waits until the summary is done."}
        </span>
      </>
    );
  } else if (strip) {
    key = strip;
    body = (
      <>
        <GaugeIcon size={14} aria-hidden="true" />
        <span className="kin-ctx-strip-text">
          {strip === "ninety"
            ? `${pct}% full now. Summarize to keep going.`
            : "This chat is getting full. Summarize to keep going, or start a new chat."}
        </span>
        <button
          type="button"
          className="kin-ctx-strip-btn"
          disabled={busy || offline || asking}
          onClick={() => void summarizeChat(threadId)}
        >
          Summarize
        </button>
        {strip === "getting-full" && (
          <button
            type="button"
            className="kin-ctx-strip-btn"
            disabled={offline || making}
            aria-busy={making || undefined}
            onClick={() => void startFreshFrom(bot, threadId)}
          >
            New chat
          </button>
        )}
        <button
          type="button"
          className="kin-ctx-strip-x"
          aria-label="Dismiss"
          title="Dismiss until 90% full"
          onClick={() => pct !== null && dismissStrip(threadId, pct)}
        >
          <XIcon size={14} aria-hidden="true" />
        </button>
      </>
    );
  }
  if (!body) return null;
  return (
    <div className="kin-ctx-strip-slot shrink-0 px-5 pb-2">
      <div
        key={key}
        className="kin-ctx-strip mx-auto w-full max-w-[720px]"
        data-tone={tone}
        role="status"
        aria-live="polite"
      >
        {body}
      </div>
    </div>
  );
}
