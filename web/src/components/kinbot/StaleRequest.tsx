// The line on an approval card that has gone stale or can't be answered (issue #63), with Dismiss. Dismiss hides the request from
// Needs you on every device (the gateway keeps it, like a dismissed failure); the card stays in the chat, and new activity in the
// thread brings it back to the list.
import { t } from "../../lib/i18n";
import { ClockIcon } from "../../icons";
import { dismissFailure } from "../../lib/kinbot/needsDismissedSync";
import { staleWords, type StaleKind } from "../../lib/kinbot/staleRequests";
import { toast } from "../../store";
import { Pill } from "../ui";
import { Strip } from "./Strip";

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
    <Strip
      data-stale={kind}
      className="kin-stale"
      tone="muted"
      role="status"
      icon={<ClockIcon size={14} />}
      action={
        at && (
          <Pill
            variant="soft"
            className="rich-outline shrink-0"
            onClick={() => void dismissFailure(threadId, at).then((ok) => ok || toast(t("needs.dismissFailed")))}
          >
            {t("needs.dismiss")}
          </Pill>
        )
      }
    >
      {staleWords(kind, botName, waitedMs)}
    </Strip>
  );
}
