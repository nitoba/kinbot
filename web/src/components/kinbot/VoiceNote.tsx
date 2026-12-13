// (#298) A voice message in the conversation (board 42, "Áudio"): the audio, playable, with its words under it and who
// wrote them down ("Transcribed on this computer", or "Forwarded · transcribed here" for an audio the phone shared). On its
// way it says it is writing them down; when it couldn't, it says so with Try again, and nothing went to the bot.
import { useMemo, useRef, useState } from "react";
import { PauseIcon, PlayIcon, Share2Icon, TrashIcon, TriangleAlertIcon } from "../../icons";
import { assetUrl } from "../../store";
import { mediaDuration } from "../../lib/fileCards";
import { t } from "../../lib/i18n";
import { isAudioFile, type VoiceNote } from "../../lib/kinbot/voiceNote";
import { forget, retryVoice, usePendingVoices, type PendingVoice } from "../../lib/kinbot/voiceMessages";
import { waveBars } from "../MessageFileStack";
import { ShimmerText } from "./Shimmer";

const BARS = 34;

type Source = { attachmentId: string; environmentId?: string } | { url: string } | null;

/** The play button, the wave (a tap on it goes there) and the time: the whole length, or how far it has played. */
function Player({ source, seconds, seed }: { source: Source; seconds: number | null; seed: string }) {
  const audio = useRef<HTMLAudioElement>(null);
  const [url, setUrl] = useState<string | null>(source && "url" in source ? source.url : null);
  const [playing, setPlaying] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [length, setLength] = useState<number | null>(seconds);
  const [failed, setFailed] = useState(false);
  const bars = useMemo(() => waveBars(seed, BARS), [seed]);
  const progress = length ? Math.min(1, elapsed / length) : 0;

  /** T3 signs an attachment's address when it is asked for: only when the person presses play. */
  const ready = async () => {
    if (url) return url;
    if (!source || !("attachmentId" in source)) return null;
    const signed = await assetUrl(
      { _tag: "attachment", attachmentId: source.attachmentId, disposition: "inline" },
      source.environmentId,
    ).catch(() => null);
    // Only this page's own address: never somewhere else the answer could point.
    if (!signed?.startsWith("/") || signed.startsWith("//")) {
      setFailed(true);
      return null;
    }
    setUrl(signed);
    return signed;
  };
  const toggle = async () => {
    const element = audio.current;
    if (!element) return;
    if (!element.paused) return element.pause();
    const src = await ready();
    if (!src) return;
    if (element.getAttribute("src") !== src) element.src = src;
    void element.play().catch(() => setFailed(true));
  };
  const seek = (fraction: number) => {
    const element = audio.current;
    if (!element || !length) return;
    element.currentTime = fraction * length;
    setElapsed(element.currentTime);
  };
  return (
    <div className="kin-vn-player">
      <button
        type="button"
        className="kin-vn-play"
        onClick={() => void toggle()}
        disabled={!source || failed}
        aria-label={playing ? t("vn.pause") : t("vn.play")}
        title={failed ? t("vn.cantPlay") : undefined}
      >
        {playing ? (
          <PauseIcon size={15} className="kin-icon-solid" />
        ) : (
          <PlayIcon size={15} className="kin-icon-solid" />
        )}
      </button>
      <span
        className="kin-vn-wave"
        aria-hidden="true"
        onPointerDown={(event) => {
          if (!playing) return;
          const box = event.currentTarget.getBoundingClientRect();
          seek(Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)));
        }}
      >
        {bars.map((height, index) => (
          <i key={index} data-on={index / BARS < progress || undefined} style={{ height: height + 2 }} />
        ))}
      </span>
      <span className="kin-vn-time">{mediaDuration(playing || elapsed ? elapsed : (length ?? 0))}</span>
      <audio
        ref={audio}
        preload="none"
        hidden
        onLoadedMetadata={(event) => {
          const duration = event.currentTarget.duration;
          if (Number.isFinite(duration)) setLength(duration);
        }}
        onTimeUpdate={(event) => setElapsed(event.currentTarget.currentTime)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          setElapsed(0);
        }}
        onError={() => setFailed(true)}
      />
    </div>
  );
}

/** Who wrote the words down, over them. */
function Caption({ voice }: { voice: Pick<VoiceNote, "from" | "via"> }) {
  const shared = voice.from === "shared";
  const where =
    voice.via === "service"
      ? t("vn.byService")
      : voice.via === "cloud"
        ? t("vn.byCloud")
        : shared
          ? t("vn.hereShort")
          : t("vn.here");
  return (
    <p className="kin-vn-caption">
      {shared ? <Share2Icon size={12} aria-hidden="true" /> : <i className="kin-vn-dot" aria-hidden="true" />}
      {shared ? t("vn.forwarded", { where }) : t("vn.transcribed", { where })}
    </p>
  );
}

/** A voice message's audio among a message's attachments (the first audio file), and the rest, which show as files. */
export function voiceParts(voice: VoiceNote, attachments: readonly unknown[]) {
  const index = attachments.findIndex((value) => {
    if (!value || typeof value !== "object") return false;
    const { name, mimeType } = value as { name?: unknown; mimeType?: unknown };
    return isAudioFile(typeof name === "string" ? name : "", typeof mimeType === "string" ? mimeType : null);
  });
  const found = index >= 0 ? (attachments[index] as { id?: unknown; environmentId?: unknown }) : null;
  return {
    voice,
    audio:
      found && typeof found.id === "string"
        ? { id: found.id, environmentId: typeof found.environmentId === "string" ? found.environmentId : undefined }
        : null,
    others: attachments.filter((_, at) => at !== index),
  };
}

/** A voice message T3 keeps: the audio is its attachment, the words are in its text. */
export function VoiceNoteBubble({
  voice,
  attachment,
  seed,
}: {
  voice: VoiceNote;
  attachment: { id: string; environmentId?: string } | null;
  seed: string;
}) {
  return (
    <div className="kin-vn" data-from={voice.from}>
      <Player
        source={attachment ? { attachmentId: attachment.id, environmentId: attachment.environmentId } : null}
        seconds={voice.seconds}
        seed={seed}
      />
      {voice.transcript && (
        <div className="kin-vn-words">
          <Caption voice={voice} />
          <p className="kin-vn-text">{voice.transcript}</p>
        </div>
      )}
    </div>
  );
}

/** One on its way, or one that couldn't be written down. */
function PendingBubble({ voice }: { voice: PendingVoice }) {
  if (voice.sendAs === "text" && voice.phase !== "failed")
    return (
      <div className="bubble kin-vn-pending-text rounded-[18px] px-3.5 py-[7px] text-[14px] leading-[22px]">
        {voice.transcript ?? <ShimmerText>{t("dm.mic.writing")}</ShimmerText>}
      </div>
    );
  return (
    <div className="kin-vn" data-phase={voice.phase}>
      <Player source={{ url: voice.url }} seconds={voice.seconds} seed={voice.id} />
      {voice.phase === "failed" ? (
        <div className="kin-vn-failed" role="alert">
          <TriangleAlertIcon size={14} aria-hidden="true" />
          <span className="min-w-0 flex-1">
            {t("vn.couldnt")} ·{" "}
            <button type="button" className="kin-vn-retry" onClick={() => retryVoice(voice.id)}>
              {t("vn.tryAgain")}
            </button>
            {voice.problem && <span className="kin-vn-why">{voice.problem}</span>}
          </span>
          <button
            type="button"
            className="kf-icon-btn kin-vn-discard"
            data-danger=""
            onClick={() => forget(voice.id)}
            aria-label={t("vn.discard")}
            title={t("vn.discard")}
          >
            <TrashIcon size={14} />
          </button>
        </div>
      ) : voice.transcript ? (
        <div className="kin-vn-words">
          <Caption voice={{ from: "recorded", via: voice.via ?? "local" }} />
          <p className="kin-vn-text">{voice.transcript}</p>
        </div>
      ) : (
        <p className="kin-vn-caption" role="status">
          <ShimmerText>{t("dm.mic.writing")}</ShimmerText>
        </p>
      )}
    </div>
  );
}

/** This conversation's voice messages that T3 doesn't have yet, after its messages. */
export function PendingVoiceNotes({ threadId }: { threadId: string }) {
  const voices = usePendingVoices(threadId);
  if (!voices.length) return null;
  return (
    <>
      {voices.map((voice) => (
        <div key={voice.id} className="kin-vn-row chat-entry" data-pending-voice={voice.phase}>
          <PendingBubble voice={voice} />
        </div>
      ))}
    </>
  );
}
