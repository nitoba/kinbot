// The three buttons under a message of the person's own that waits in line: send it now, change it, or take it out (section 54).
import { useState } from "react";
import { PencilIcon, SendIcon, XIcon } from "../../icons";
import type { MessageKey } from "../../../../shared/i18n/index.mts";
import { t } from "../../lib/i18n";
import type { QueueResult } from "../../lib/kinbot/queueActions";
import { queueActions } from "../../lib/kinbot/queueT3";
import { keepEdit, useQueueEdits } from "../../lib/kinbot/queueEdits";
import { oneAtATime, usePressing } from "../../lib/kinbot/oneAtATime";
import { toast } from "../../store";
import { Pill } from "../ui";

const SAYS: Partial<Record<QueueResult, MessageKey>> = {
  gone: "queue.gone",
  left: "queue.left",
  refused: "queue.refused",
  paused: "queue.paused",
  unknown: "queue.unknown",
};

export function QueuedMessage({
  threadId,
  runId,
  messageId,
  text,
  label,
  editable,
}: {
  threadId: string;
  runId: string;
  messageId: string;
  text: string;
  /** "In line · Atlas reads it after this step". */
  label: React.ReactNode;
  /** The person's own words, whole: not a redo's block, nor a message that is only files. */
  editable: boolean;
}) {
  const [busy, setBusy] = useState<"now" | "save" | "remove" | null>(null);
  const draft = useQueueEdits((state) => state.edits[runId]?.draft ?? null);
  const setDraft = (words: string | null) =>
    keepEdit(runId, words === null ? null : { threadId, messageId, was: text, draft: words });
  const other = usePressing(threadId) && !busy; // "Go on" of an answer that was cut, just above, or another one in line
  const run = async (what: NonNullable<typeof busy>, work: () => Promise<QueueResult>, done: MessageKey) => {
    let result: QueueResult | undefined;
    await oneAtATime(threadId, async () => {
      setBusy(what);
      result = await work();
    });
    if (!result) return;
    setBusy(null);
    toast(t(result === "done" ? done : what === "save" && result === "gone" ? "queue.goneEdit" : SAYS[result]!));
    if (what === "save" && result === "done") setDraft(null);
  };
  const save = () => {
    const words = (draft ?? "").trim();
    if (!words) return;
    if (words === text.trim()) return setDraft(null);
    void run("save", () => queueActions.edit(threadId, runId, words), "queue.saved");
  };
  return (
    <div className="kin-waiting fade-up mt-3 flex flex-col items-end" data-waiting="queued" data-queued-run={runId}>
      {draft === null ? (
        <div
          className="kin-user-bubble bubble rounded-[18px] whitespace-pre-wrap [overflow-wrap:anywhere]"
          data-message-body="plain"
        >
          {text}
        </div>
      ) : (
        <div className="kin-queue-edit">
          <textarea
            autoFocus
            aria-label={t("queue.editLabel")}
            value={draft}
            rows={Math.min(8, Math.max(2, draft.split("\n").length))}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                setDraft(null);
              } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                save();
              }
            }}
          />
          <div className="flex justify-end gap-2">
            <Pill variant="ghost" disabled={busy !== null} onClick={() => setDraft(null)}>
              {t("queue.cancel")}
            </Pill>
            <Pill loading={busy === "save"} disabled={other || !draft.trim()} onClick={save}>
              {busy === "save" ? t("queue.saving") : t("queue.save")}
            </Pill>
          </div>
        </div>
      )}
      <p className="mt-1 flex items-center gap-1.5 px-1 text-[11.5px] text-muted">{label}</p>
      {draft === null && (
        <div className="kin-queue-actions" role="group">
          <Pill
            variant="tonal"
            loading={busy === "now"}
            disabled={other || (busy !== null && busy !== "now")}
            onClick={() => void run("now", () => queueActions.sendNow(threadId, runId), "queue.sent")}
          >
            <SendIcon size={14} aria-hidden="true" />
            {busy === "now" ? t("queue.sending") : t("queue.now")}
          </Pill>
          {editable && (
            <Pill variant="soft" disabled={busy !== null} onClick={() => setDraft(text)}>
              <PencilIcon size={14} aria-hidden="true" />
              {t("queue.edit")}
            </Pill>
          )}
          <Pill
            variant="soft"
            loading={busy === "remove"}
            disabled={other || (busy !== null && busy !== "remove")}
            onClick={() => void run("remove", () => queueActions.remove(threadId, runId), "queue.removed")}
          >
            <XIcon size={14} aria-hidden="true" />
            {t("queue.remove")}
          </Pill>
        </div>
      )}
    </div>
  );
}
