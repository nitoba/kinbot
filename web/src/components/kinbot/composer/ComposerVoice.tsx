// Dictating, inside the composer: the live wave in the field (the microphone's own loudness), the words as they are heard,
// and the time, Cancel and Done in the tray.
import { useEffect, useRef, useState } from "react";
import { CheckIcon, MicIcon, XIcon } from "../../../icons";
import { t } from "../../../lib/i18n";
import { reducedMotion } from "../../../lib/kinbot/faceMotion";
import { clock } from "../../../lib/kinbot/listen";
import { micLevel } from "../../../lib/kinbot/micLevel";
import type { useDictation } from "../../../lib/kinbot/useDictation";
import { useExit } from "../../../lib/kinbot/useExit";
import { IconButton } from "../../ui";
import { Chips, DictationNoticeBar } from "../DictationPanel";
import { ShimmerText } from "../Shimmer";
import { DictationModels } from "../DictationModels";
import { useDictationLanguage } from "../DictationModelParts";
import { DictationOffer } from "./DictationOffer";

type Dictation = ReturnType<typeof useDictation>;

const BARS = 64;
/** A figure every 55 ms: the wave runs from the right edge to the left in about three and a half seconds. */
const STEP_MS = 55;
/** Nobody measures the microphone (a phone's own recognition): the wave breathes, and promises nothing. */
const breath = (at: number, bar: number) =>
  0.16 + 0.1 * Math.sin(at / 420 + bar * 0.55) * Math.sin(at / 900 + bar * 0.2);

export function Wave() {
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const bars = Array.from(box.current?.children ?? []) as HTMLElement[];
    if (!bars.length || reducedMotion()) return;
    const heard: number[] = Array.from({ length: BARS }, () => 0);
    const shown: number[] = Array.from({ length: BARS }, () => 0);
    let frame = 0;
    let last = 0;
    let peak = 0;
    const draw = (at: number) => {
      frame = requestAnimationFrame(draw);
      const level = micLevel();
      peak = Math.max(peak, level ?? 0);
      if (at - last >= STEP_MS) {
        last = at;
        heard.shift();
        heard.push(peak);
        peak = 0;
      }
      for (let bar = 0; bar < bars.length; bar++) {
        const want = level === null ? breath(at, bar) : heard[bar];
        shown[bar] += (want - shown[bar]) * 0.3;
        bars[bar].style.transform = `scaleY(${(0.07 + 0.93 * shown[bar]).toFixed(3)})`;
      }
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, []);
  return (
    <span ref={box} className="kin-cmp-wave" aria-hidden="true">
      {Array.from({ length: BARS }, (_, bar) => (
        <i key={bar} />
      ))}
    </span>
  );
}

/** What was already in the draft, and the words being heard with the terms the bot knows marked. */
export function HeardWords({ text, dictation }: { text: string; dictation: Dictation }) {
  const live = dictation.live;
  if (!live?.text) return null;
  const before = text.endsWith(live.text) ? text.slice(0, -live.text.length) : "";
  return (
    <p className="kin-cmp-heard" aria-live="off">
      <span>
        {before}
        <Chips segments={live.segments} />
      </span>
    </p>
  );
}

/** The left of the tray while it listens: the dot, the time and what it is doing. */
export function DictationStatus({ dictation }: { dictation: Dictation }) {
  if (dictation.transcribing)
    return (
      <span className="kin-cmp-rec" role="status">
        <ShimmerText>
          {!dictation.live || dictation.live.engine === "t3" || dictation.live.engine === "local"
            ? t("dm.mic.writing")
            : t("words.transcribingMore")}
        </ShimmerText>
      </span>
    );
  if (dictation.preparing)
    return (
      <span className="kin-cmp-rec" role="status">
        <ShimmerText>{t("dm.mic.preparing")}</ShimmerText>
      </span>
    );
  const live = dictation.live;
  // Some ways of dictating write as they hear; the others only when it is over, and say so.
  const writes = live?.engine === "device" || live?.engine === "cloud";
  const words =
    live?.engine === "local" ? t("dm.mic.listening") : writes ? t("composer.hearing") : t("dictation.recording");
  return (
    <span className="kin-cmp-rec" role="group" aria-label={t("dictation.dictating")}>
      <i className="kin-rec-dot" aria-hidden="true" />
      <span className="tabular-nums">{clock(live?.seconds ?? 0)}</span>
      <span className="kin-cmp-rec-words">
        {words}
        {live?.label && <span className="kin-cmp-rec-lang"> · {live.label}</span>}
      </span>
    </span>
  );
}

/** The microphone. While it listens it is Done, beside Cancel. */
export function DictateButton({ dictation, label }: { dictation: Dictation; label?: string }) {
  const { listening, transcribing } = dictation;
  return (
    <>
      {listening && (
        <IconButton
          className="kin-cmp-tool"
          onClick={dictation.cancel}
          title={t("composer.dictateCancel")}
          aria-label={t("composer.dictateCancel")}
        >
          <XIcon size={18} />
        </IconButton>
      )}
      <IconButton
        onClick={() => void dictation.toggle()}
        aria-pressed={listening}
        aria-busy={transcribing}
        disabled={transcribing}
        className="composer-dictate"
        title={
          transcribing
            ? t("composer.transcribingMore")
            : listening
              ? t("composer.dictateDone")
              : t("composer.voiceInput")
        }
        aria-label={
          transcribing
            ? t("composer.transcribing")
            : listening
              ? t("composer.dictateDone")
              : (label ?? t("composer.voiceInput"))
        }
      >
        {listening ? <CheckIcon size={18} /> : <MicIcon size={17} />}
        {listening && <span className="kin-cmp-done">{t("words.done")}</span>}
      </IconButton>
    </>
  );
}

/** Over the composer: the offer of a local model, no microphone, nothing heard, a language the model doesn't speak, the
 * service that failed; and the models, when one of them asks for them. */
export function DictationNotes({ dictation }: { dictation: Dictation }) {
  const note = useExit(dictation.notice);
  const [models, setModels] = useState(false);
  const language = useDictationLanguage();
  return (
    <>
      {dictation.offer && (
        <DictationOffer
          language={language}
          onBrowser={dictation.useBrowser}
          onModels={() => setModels(true)}
          onTalk={dictation.talk}
        />
      )}
      {note.shown && (
        <DictationNoticeBar
          notice={note.shown}
          onDismiss={dictation.dismissNotice}
          onAction={
            note.shown.kind === "language"
              ? () => {
                  dictation.dismissNotice();
                  setModels(true);
                }
              : dictation.retry
          }
          leaving={note.leaving}
        />
      )}
      {models && <DictationModels language={language} onClose={() => setModels(false)} />}
    </>
  );
}
