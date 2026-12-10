// (#75) What dictation shows above the composer (board "23 · State sheet"): the live text with the English terms
// as chips, the red dot that breathes while the microphone is open, the clock and the language, Done; and the notices:
// no microphone permission (with "How to allow"), the service not used (a note) and an error.
import { CheckIcon, CircleHelpIcon, InfoIcon, MicOffIcon, TriangleAlertIcon, XIcon } from "../../icons";
import { useState } from "react";
import type { DictationLive } from "../../lib/kinbot/useDictation";
import { HOW_TO_ALLOW, type DictationNotice } from "../../lib/kinbot/dictation";
import { clock } from "../../lib/kinbot/listen";
import { useExit } from "../../lib/kinbot/useExit";
import { Spinner } from "../ui";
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
        {notice.kind === "no-mic" && help && <p className="mt-1.5 opacity-90">{HOW_TO_ALLOW}</p>}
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

export function DictationPanel({
  live,
  transcribing,
  notice,
  onDone,
  onDismiss,
}: {
  live: DictationLive | null;
  transcribing: boolean;
  notice: DictationNotice | null;
  onDone: () => void;
  onDismiss: () => void;
}) {
  // What goes away fades out before it is gone (reduced motion: a fade too).
  const note = useExit(notice);
  const words = useExit(live);
  const busy = useExit(transcribing ? true : null);
  return (
    <>
      {note.shown && <DictationNoticeBar notice={note.shown} onDismiss={onDismiss} leaving={note.leaving} />}
      {words.shown && (
        <div
          className="kin-dictation"
          role="group"
          aria-label={t("dictation.dictating")}
          data-leaving={words.leaving || undefined}
        >
          <p className="kin-dictation-text" aria-live="off">
            <Chips segments={words.shown.segments} />
            <span className="kin-dictation-hint">
              {words.shown.text
                ? " …"
                : words.shown.engine === "device" || words.shown.engine === "cloud"
                  ? t("words.listening")
                  : t("dictation.recording")}
            </span>
          </p>
          <div className="kin-dictation-bar">
            <span className="kin-rec-dot" aria-hidden="true" />
            <span>
              <span className="font-mono tabular-nums">{clock(words.shown.seconds)}</span> · {words.shown.label}
            </span>
            <button
              type="button"
              onClick={onDone}
              disabled={words.leaving}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-fill-2 px-2.5 text-[12.5px] font-medium text-fg"
            >
              <CheckIcon size={13} aria-hidden="true" />
              {t("words.done")}
            </button>
          </div>
        </div>
      )}
      {!words.shown && busy.shown && (
        <div className="kin-dictation" role="status" data-leaving={busy.leaving || undefined}>
          <p className="kin-dictation-text flex items-center gap-2">
            <Spinner /> {t("words.transcribingMore")}
          </p>
        </div>
      )}
    </>
  );
}
