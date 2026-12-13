// (#298) A voice message from the composer's microphone, recorded the way Settings › Voice says:
// - Hold to talk (the default): hold the microphone, release to send; slide left to give up, slide up to lock it, and then
//   the square sends and the bin gives up.
// - Hands-free: a tap starts and the square sends.
// A quick tap is still dictation (the words go into the draft, lib/kinbot/useDictation.ts); with hands-free, so is a tap
// while the draft has words in it. The keyboard taps. While it records the composer shows the wave, as dictation does.
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { ChevronLeftIcon, ChevronUpIcon, LockIcon, MicIcon, SquareIcon, TrashIcon } from "../../../icons";
import { t } from "../../../lib/i18n";
import { clock } from "../../../lib/kinbot/listen";
import { sendVoiceMessage } from "../../../lib/kinbot/voiceMessages";
import { useVoicePrefs } from "../../../lib/kinbot/voicePrefs";
import type { useDictation } from "../../../lib/kinbot/useDictation";
import { startRecording, type Recording } from "../../../lib/t3Speech";
import { toast } from "../../../store";
import type { Bot } from "../../../lib/types";
import { IconButton } from "../../ui";
import { DictateButton } from "./ComposerVoice";

type Dictation = ReturnType<typeof useDictation>;
export type RecordPhase = "idle" | "starting" | "holding" | "locked";

/** A press longer than this records; a shorter one is a tap. */
const HOLD_MS = 220;
/** How far left the finger goes to give up, and up to lock. */
export const CANCEL_PX = 110;
export const LOCK_PX = 70;
/** Shorter than this, a recording is a slip of the finger: it isn't sent. */
const SHORTEST_MS = 700;

/** Where a held finger is, from where it pressed: left gives up, up locks, the rest only moves the button. */
export function holdGesture(dx: number, dy: number): "cancel" | "lock" | "hold" {
  if (dx <= -CANCEL_PX) return "cancel";
  if (dy <= -LOCK_PX) return "lock";
  return "hold";
}

export function useVoiceRecorder({
  bot,
  threadId,
  dictation,
  hasText,
}: {
  bot: Bot;
  threadId: string | null;
  dictation: Dictation;
  hasText: boolean;
}) {
  const { record } = useVoicePrefs();
  const [phase, setPhase] = useState<RecordPhase>("idle");
  const [seconds, setSeconds] = useState(0);
  const [drag, setDrag] = useState({ dx: 0, dy: 0 });
  const recording = useRef<Recording | null>(null);
  const aborted = useRef(false);
  const began = useRef(0);
  const ticker = useRef<ReturnType<typeof setInterval> | null>(null);
  const gesture = useRef<{ x: number; y: number; held: boolean; timer: ReturnType<typeof setTimeout> } | null>(null);
  const swallowClick = useRef(false);
  const phaseNow = useRef<RecordPhase>("idle");
  const go = (next: RecordPhase) => {
    phaseNow.current = next;
    setPhase(next);
  };

  const stopClock = () => {
    if (ticker.current) clearInterval(ticker.current);
    ticker.current = null;
  };
  const finish = (send: boolean) => {
    stopClock();
    setDrag({ dx: 0, dy: 0 });
    const was = phaseNow.current;
    go("idle");
    const take = recording.current;
    recording.current = null;
    if (!take) {
      if (was === "starting") aborted.current = true;
      return;
    }
    if (!send) return take.cancel();
    const length = performance.now() - began.current;
    if (length < SHORTEST_MS) {
      take.cancel();
      toast(t("vn.holdLonger"));
      return;
    }
    void take.keep().then(
      (kept) => {
        try {
          sendVoiceMessage(bot, threadId, kept);
        } catch (error) {
          toast(error instanceof Error ? error.message : t("vn.failed"));
        }
      },
      () => toast(t("vn.failed")),
    );
  };
  const finishRef = useRef(finish);
  useEffect(() => {
    finishRef.current = finish;
  });

  const begin = (locked: boolean) => {
    if (!globalThis.MediaRecorder || !navigator.mediaDevices?.getUserMedia) return void dictation.toggle();
    aborted.current = false;
    go("starting");
    setSeconds(0);
    startRecording(() => finishRef.current(true)).then(
      (take) => {
        if (aborted.current) return take.cancel();
        recording.current = take;
        began.current = performance.now();
        if (take.fellBack) toast(t("vn.micGoneShort", { name: take.fellBack.label || t("vn.chosenMic") }));
        go(phaseNow.current === "locked" || locked ? "locked" : "holding");
        stopClock();
        ticker.current = setInterval(() => setSeconds(Math.floor((performance.now() - began.current) / 1000)), 250);
      },
      (error: unknown) => {
        go("idle");
        const name = error instanceof Error ? error.name : "";
        toast(
          name === "NotAllowedError" || name === "SecurityError"
            ? t("dm.mic.blocked")
            : t("dict.startFailed", { reason: error instanceof Error ? error.message : String(error) }),
        );
      },
    );
  };

  // Esc gives it up; leaving the conversation does too.
  const active = phase !== "idle";
  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      finishRef.current(false);
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [active]);
  useEffect(
    () => () => {
      if (gesture.current) clearTimeout(gesture.current.timer);
      if (ticker.current) clearInterval(ticker.current);
      recording.current?.cancel();
      recording.current = null;
      aborted.current = true;
    },
    [],
  );

  const dictating = dictation.listening || dictation.transcribing;
  const press = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || dictating || phaseNow.current !== "idle" || record !== "hold") return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const timer = setTimeout(() => {
      if (!gesture.current) return;
      gesture.current.held = true;
      begin(false);
    }, HOLD_MS);
    gesture.current = { x: event.clientX, y: event.clientY, held: false, timer };
  };
  const move = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const held = gesture.current;
    if (!held?.held) return;
    const now = phaseNow.current;
    if (now !== "holding" && now !== "starting") return;
    const dx = Math.min(0, event.clientX - held.x);
    const dy = Math.min(0, event.clientY - held.y);
    const where = holdGesture(dx, dy);
    if (where === "cancel") {
      gesture.current = null;
      finish(false);
    } else if (where === "lock") {
      gesture.current = null;
      setDrag({ dx: 0, dy: 0 });
      go("locked");
    } else setDrag({ dx, dy });
  };
  const release = (send: boolean) => {
    const held = gesture.current;
    gesture.current = null;
    if (!held) return;
    clearTimeout(held.timer);
    if (!held.held) return;
    swallowClick.current = true;
    const now = phaseNow.current;
    if (now === "holding" || now === "starting") finish(send);
  };
  const tap = () => {
    if (swallowClick.current) {
      swallowClick.current = false;
      return;
    }
    if (!dictating && record === "hands-free" && !hasText) return begin(true);
    void dictation.toggle();
  };

  return {
    phase,
    active,
    seconds,
    drag,
    record,
    hasText,
    send: () => finish(true),
    discard: () => finish(false),
    handlers: {
      onPointerDown: press,
      onPointerMove: move,
      onPointerUp: () => release(true),
      onPointerCancel: () => release(false),
      onClick: tap,
      onContextMenu: (event: { preventDefault: () => void }) => event.preventDefault(),
    },
  };
}

export type VoiceRecorder = ReturnType<typeof useVoiceRecorder>;

/** The left of the tray while it records: the dot, the time, and what to do. */
export function RecordStatus({ recorder }: { recorder: VoiceRecorder }) {
  const { phase, seconds, drag } = recorder;
  const near = Math.min(1, -drag.dx / CANCEL_PX);
  return (
    <span className="kin-cmp-rec kin-vrec" role="group" aria-label={t("vn.recording")} data-phase={phase}>
      <i className="kin-rec-dot" aria-hidden="true" />
      <span className="tabular-nums">{clock(seconds)}</span>
      {phase === "locked" ? (
        <span className="kin-cmp-rec-words">
          {recorder.record === "hands-free" ? t("vn.handsFreeHint") : t("vn.lockedHint")}
        </span>
      ) : (
        <span className="kin-vrec-slide">
          <span style={{ transform: `translateX(${drag.dx * 0.6}px)`, opacity: 1 - near * 0.7 }}>
            <ChevronLeftIcon size={14} aria-hidden="true" />
            {t("vn.slideCancel")}
          </span>
        </span>
      )}
    </span>
  );
}

/** The microphone: a tap dictates, a hold records a voice message. While it records, the bin and the square. */
export function VoiceButton({
  recorder,
  dictation,
  label,
}: {
  recorder: VoiceRecorder;
  dictation: Dictation;
  label: string;
}) {
  const { phase, drag } = recorder;
  if (dictation.listening || dictation.transcribing) return <DictateButton dictation={dictation} label={label} />;
  if (phase === "locked")
    return (
      <>
        <IconButton
          className="kin-cmp-tool kin-vrec-bin"
          onClick={recorder.discard}
          title={t("vn.discardRecording")}
          aria-label={t("vn.discardRecording")}
        >
          <TrashIcon size={17} />
        </IconButton>
        <IconButton
          className="composer-dictate kin-vrec-stop"
          onClick={recorder.send}
          title={t("vn.stopSend")}
          aria-label={t("vn.stopSend")}
        >
          <SquareIcon size={15} className="kin-icon-solid" />
        </IconButton>
      </>
    );
  const holding = phase === "holding" || phase === "starting";
  const near = Math.min(1, -drag.dy / LOCK_PX);
  return (
    <span className="kin-vrec-mic" data-holding={holding || undefined}>
      {holding && (
        <span className="kin-vrec-lock" aria-hidden="true" style={{ transform: `translateY(${-near * 14}px)` }}>
          <LockIcon size={14} />
          <ChevronUpIcon size={14} />
        </span>
      )}
      <IconButton
        {...recorder.handlers}
        className="composer-dictate kin-vrec-btn touch-none select-none"
        data-record={recorder.record}
        aria-pressed={holding}
        title={recorder.record === "hands-free" && !recorder.hasText ? t("vn.micTapTitle") : t("composer.voiceInput")}
        aria-label={label}
        style={holding ? { transform: `translate(${drag.dx * 0.6}px, ${drag.dy * 0.6}px)` } : undefined}
      >
        <MicIcon size={17} />
      </IconButton>
    </span>
  );
}

/** Under the wave while it records: how to send or give up. */
export function RecordHint({ recorder }: { recorder: VoiceRecorder }) {
  return (
    <p className="kin-vrec-hint" aria-live="polite" data-phase={recorder.phase}>
      {recorder.phase === "locked"
        ? recorder.record === "hands-free"
          ? t("vn.handsFreeFoot")
          : t("vn.lockedFoot")
        : t("vn.holdFoot")}
    </p>
  );
}
