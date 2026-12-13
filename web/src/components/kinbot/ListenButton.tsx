// (#75) "Listen" under a bot's reply (board "23 · Voice · Listen under a reply", states in "23 · State sheet").
// One pill that widens into the player and folds back, never moving the reply above it: idle (Listen), loading (Getting
// ready…), playing (stop, the wave, 0:12 / 0:41) and failed. The browser's own voice reads it; only one reply plays at a
// time (lib/kinbot/listen.ts). A failure for a language with no voice points to Settings › Voice.
import { Settings2Icon, SquareIcon, Volume2Icon, VolumeXIcon } from "../../icons";
import { useEffect, useRef, useState } from "react";
import { clock, listen, useListen } from "../../lib/kinbot/listen";
import { useVoiceName } from "../../lib/kinbot/useReplyVoices";
import { openSettings } from "../../store";
import { t } from "../../lib/i18n";

const BARS = 7;

/** True for the length of the wave's settling to flat after Stop (180 ms), before the pill folds back. */
function useSettling(playing: boolean) {
  const was = useRef(false);
  const [settling, setSettling] = useState(false);
  useEffect(() => {
    if (was.current && !playing) {
      setSettling(true);
      const timer = window.setTimeout(() => setSettling(false), 180);
      was.current = false;
      return () => window.clearTimeout(timer);
    }
    was.current = playing;
  }, [playing]);
  return settling && !playing;
}

/** (#304) "with Dora's voice", beside the pill: on hover and focus while idle, and while it plays. */
function VoiceCaption({ name, shown }: { name: string | null; shown?: boolean }) {
  if (!name) return null;
  return (
    <span className="kin-listen-voice" data-shown={shown ? "" : undefined}>
      {t("listen.withVoice", { name })}
    </span>
  );
}

export function ListenButton({ id, text, label, bot }: { id: string; text: string; label?: string; bot?: string }) {
  const state = useListen(id);
  const phase = state?.phase ?? "idle";
  const settling = useSettling(phase === "playing");
  const voice = useVoiceName(bot ?? null, text);
  const play = () => void listen().play({ id, text, label: label ?? null, bot: bot ?? null });

  if (phase === "failed") {
    const noVoice = state?.failure === "no-voice";
    return (
      <div className="kin-listen-wrap">
        <button
          type="button"
          data-phase="failed"
          className="kin-listen"
          onClick={play}
          aria-label={t("listen.failedRetry")}
        >
          <VolumeXIcon size={14} aria-hidden="true" />
          {t("listen.failed")}
        </button>
        <div role="status" className="kin-listen-note">
          <span>
            {state?.failure === "unsupported"
              ? t("listen.noSupport")
              : noVoice
                ? t("listen.noVoice", { language: state?.language ?? t("listen.thisLanguage") })
                : t("listen.didntStart")}
          </span>
          {state?.failure !== "unsupported" && (
            <button
              type="button"
              onClick={() => {
                listen().clear();
                openSettings("voice");
              }}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-fill-2 px-2.5 text-[12.5px] font-medium text-fg"
            >
              <Settings2Icon size={13} aria-hidden="true" />
              {t("listen.openVoice")}
            </button>
          )}
        </div>
      </div>
    );
  }

  if (phase === "loading")
    return (
      <button
        type="button"
        data-phase="loading"
        className="kin-listen"
        aria-busy="true"
        aria-label={t("listen.preparingCancel")}
        onClick={() => listen().stop()}
      >
        <Volume2Icon size={14} aria-hidden="true" />
        <span>{t("listen.preparing")}</span>
      </button>
    );

  if (phase === "playing" || settling)
    return (
      <span className="kin-listen-line">
        <button
          type="button"
          data-phase="playing"
          data-settling={settling || undefined}
          className="kin-listen"
          aria-label={t("listen.stop")}
          onClick={() => listen().stop()}
        >
          <span className="kin-listen-stop">
            <SquareIcon size={9} aria-hidden="true" className="kin-icon-solid" />
          </span>
          <span className="kin-listen-wave" aria-hidden="true">
            {Array.from({ length: BARS }, (_, index) => (
              <span key={index} style={{ animationDelay: `${(index * 130) % 520}ms` }} />
            ))}
          </span>
          <span className="kin-listen-time">
            {clock(state?.elapsed ?? 0)} / {clock(state?.total ?? 0)}
          </span>
        </button>
        <VoiceCaption name={state?.voice ?? null} shown />
      </span>
    );

  return (
    <span className="kin-listen-line">
      <button type="button" data-phase="idle" className="kin-listen" aria-label={t("listen.listen")} onClick={play}>
        <Volume2Icon size={14} aria-hidden="true" />
        <span>{t("listen.short")}</span>
      </button>
      <VoiceCaption name={voice} />
    </span>
  );
}
