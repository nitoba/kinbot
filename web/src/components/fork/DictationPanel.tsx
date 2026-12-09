// fork (#75): what dictation shows above the composer (board "23 · State sheet"): the live text with the English terms
// as chips, the red dot that breathes while the microphone is open, the clock and the language, Done; and the notices:
// no microphone permission (with "How to allow"), the service not used (a note) and an error.
import { Check, CircleHelp, Info, MicOff, TriangleAlert, X } from "lucide-react";
import { useState } from "react";
import type { DictationLive } from "../../lib/fork/useDictation";
import { HOW_TO_ALLOW, type DictationNotice } from "../../lib/fork/dictation";
import { clock } from "../../lib/fork/listen";
import { Spinner } from "../ui";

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

export function DictationNoticeBar({ notice, onDismiss }: { notice: DictationNotice; onDismiss: () => void }) {
  const [help, setHelp] = useState(false);
  const Icon = notice.kind === "no-mic" ? MicOff : notice.kind === "error" ? TriangleAlert : Info;
  return (
    <div role="status" data-kind={notice.kind} className="kin-notice">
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
          <CircleHelp size={13} aria-hidden="true" />
          How to allow
        </button>
      )}
      <button
        type="button"
        aria-label="Dismiss"
        onClick={onDismiss}
        className="grid size-8 shrink-0 place-items-center rounded-lg opacity-70 hover:opacity-100 max-md:size-11"
      >
        <X size={14} aria-hidden="true" />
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
  return (
    <>
      {notice && <DictationNoticeBar notice={notice} onDismiss={onDismiss} />}
      {live && (
        <div className="kin-dictation" role="group" aria-label="Dictating">
          <p className="kin-dictation-text" aria-live="off">
            <Chips segments={live.segments} />
            <span className="kin-dictation-hint">
              {live.text
                ? " …"
                : live.engine === "device" || live.engine === "cloud"
                  ? "Listening…"
                  : "Recording… the words appear when you finish"}
            </span>
          </p>
          <div className="kin-dictation-bar">
            <span className="kin-rec-dot" aria-hidden="true" />
            <span>
              <span className="font-mono tabular-nums">{clock(live.seconds)}</span> · {live.label}
            </span>
            <button
              type="button"
              onClick={onDone}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-fill-2 px-2.5 text-[12.5px] font-medium text-fg"
            >
              <Check size={13} aria-hidden="true" />
              Done
            </button>
          </div>
        </div>
      )}
      {!live && transcribing && (
        <div className="kin-dictation" role="status">
          <p className="kin-dictation-text flex items-center gap-2">
            <Spinner /> Transcribing…
          </p>
        </div>
      )}
    </>
  );
}
