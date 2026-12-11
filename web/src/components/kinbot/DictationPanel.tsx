// (#75) The pieces dictation says things with (board "23 · State sheet"): the English terms as chips in the words being heard,
// and the notices: no microphone permission (with "How to allow"), the service not used (a note) and an error. The wave, the
// clock, Cancel and Done are in the composer (composer/ComposerVoice.tsx).
import { CircleHelpIcon, InfoIcon, MicOffIcon, TriangleAlertIcon, XIcon } from "../../icons";
import { useState } from "react";
import { howToAllow, type DictationNotice } from "../../lib/kinbot/dictation";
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

export function DictationNoticeBar({
  notice,
  onDismiss,
  leaving,
}: {
  notice: DictationNotice;
  onDismiss: () => void;
  leaving?: boolean;
}) {
  const [help, setHelp] = useState(false);
  const Icon = notice.kind === "no-mic" ? MicOffIcon : notice.kind === "error" ? TriangleAlertIcon : InfoIcon;
  return (
    <div role="status" data-kind={notice.kind} className="kin-notice" data-leaving={leaving || undefined}>
      <Icon size={16} aria-hidden="true" className="mt-[7px] shrink-0" />
      <div className="kin-notice-text">
        {notice.text}
        {notice.kind === "no-mic" && help && <p className="mt-1.5 opacity-90">{howToAllow()}</p>}
      </div>
      {notice.kind === "no-mic" && (
        <button
          type="button"
          aria-expanded={help}
          onClick={() => setHelp((open) => !open)}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-fill-2 px-2.5 text-[12.5px] font-medium text-fg"
        >
          <CircleHelpIcon size={13} aria-hidden="true" />
          {t("words.howAllow")}
        </button>
      )}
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
