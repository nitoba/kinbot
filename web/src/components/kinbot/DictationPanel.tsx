// (#75) The pieces dictation says things with (board "23 · State sheet"): the English terms as chips in the words being heard,
// and the notices: no microphone permission (with "I allowed it"), the service not used (a note) and an error. The wave, the
// clock, Cancel and Done are in the composer (composer/ComposerVoice.tsx).
import { InfoIcon, LanguagesIcon, MicOffIcon, TriangleAlertIcon, XIcon } from "../../icons";
import type { DictationNotice } from "../../lib/kinbot/dictation";
import { Pill } from "../ui";
import { t } from "../../lib/i18n";

export function Chips({ segments }: { segments: readonly { text: string; term: boolean }[] }) {
  return (
    <>
      {segments.map((segment, index) =>
        segment.term ? (
          <span key={`${index}-${segment.text}`} className="kin-term" data-term="">
            {segment.text}
          </span>
        ) : (
          <span key={index}>{segment.text}</span>
        ),
      )}
    </>
  );
}

/** What the microphone says over the composer (boards "23 · State sheet" and "40 · Dictation", 5). The local model's states
 * and a blocked microphone are a card with a title and one way on (`onAction`); a fallback or an error is a line with ×. */
export function DictationNoticeBar({
  notice,
  onDismiss,
  onAction,
  leaving,
}: {
  notice: DictationNotice;
  onDismiss: () => void;
  /** "Try again", "I allowed it", "See models". */
  onAction?: () => void;
  leaving?: boolean;
}) {
  const card = notice.kind === "no-mic" || notice.kind === "no-speech" || notice.kind === "language";
  if (card) {
    const Icon = notice.kind === "no-speech" ? MicOffIcon : notice.kind === "language" ? LanguagesIcon : MicOffIcon;
    const title = notice.kind === "no-mic" ? t("dm.mic.blocked") : notice.title;
    const text = notice.kind === "no-mic" ? t("dm.mic.blockedText") : notice.text;
    const action =
      notice.kind === "no-mic" ? t("dm.mic.allowed") : notice.kind === "language" ? t("dm.seeModels") : t("dm.retry");
    return (
      <div
        role={notice.kind === "no-mic" ? "alert" : "status"}
        data-kind={notice.kind}
        className="kin-notice kin-mic-note"
        data-leaving={leaving || undefined}
      >
        <span aria-hidden="true" className="kin-mic-note-icon">
          <Icon size={16} />
        </span>
        <div className="kin-notice-text">
          <strong>{title}</strong>
          <span>{text}</span>
        </div>
        <Pill variant="soft" onClick={onAction ?? onDismiss}>
          {action}
        </Pill>
      </div>
    );
  }
  const Icon = notice.kind === "error" ? TriangleAlertIcon : InfoIcon;
  return (
    <div role="status" data-kind={notice.kind} className="kin-notice" data-leaving={leaving || undefined}>
      <Icon size={16} aria-hidden="true" className="mt-[7px] shrink-0" />
      <div className="kin-notice-text">{notice.text}</div>
      <button
        type="button"
        aria-label={t("common.dismiss")}
        onClick={onDismiss}
        className="grid size-8 shrink-0 place-items-center rounded-lg opacity-70 hover:opacity-100 max-md:size-11"
      >
        <XIcon size={14} aria-hidden="true" />
      </button>
    </div>
  );
}
