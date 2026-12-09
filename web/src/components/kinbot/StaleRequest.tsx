// The line on an approval card that has gone stale or can't be answered (issue #63), with Dismiss. Dismiss hides the request from
// Needs you on every device (the gateway keeps it, like a dismissed failure); the card stays in the chat, and new activity in the
// thread brings it back to the list.
import { t } from "../../lib/i18n";
import { ClockIcon } from "../../icons";
import { dismissFailure } from "../../lib/kinbot/needsDismissedSync";
import { staleWords, type StaleKind } from "../../lib/kinbot/staleRequests";
import { toast } from "../../store";

export function StaleRequest({
  kind,
  botName,
  waitedMs,
  threadId,
  at,
}: {
  kind: StaleKind;
  botName: string;
  waitedMs: number;
  threadId: string;
  /** The thread's last update: the same time Needs you lists the request by, so a later update is a new item. */
  at: string | undefined;
}) {
  return (
    <div
      data-stale={kind}
      className="kin-stale flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-line bg-fill-1 px-3.5 py-2 text-[12.5px] text-muted"
    >
      <ClockIcon size={14} aria-hidden="true" className="shrink-0" />
      <span className="min-w-0 flex-1 basis-56">{staleWords(kind, botName, waitedMs)}</span>
      {at && (
        <button
          type="button"
          onClick={() => void dismissFailure(threadId, at).then((ok) => ok || toast(t("needs.dismissFailed")))}
          className="kin-state-btn inline-flex min-h-8 items-center rounded-lg border border-line-strong bg-card px-3 font-medium text-fg hover:bg-hover max-sm:min-h-11"
        >
          {t("needs.dismiss")}
        </button>
      )}
    </div>
  );
}
