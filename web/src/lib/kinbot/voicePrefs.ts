// (#75) What this device remembers about voice that the older `bot.voice` settings don't: the dictation language
// (Português + English terms, English, Português) and whether new replies are read aloud. Kept in the browser, on this
// device only ("Other devices pick their own"); the voice and the speed stay in `bot.voice` (voiceChat.ts), which the
// voice call shares. A second key, so what that file saves keeps its shape.
// (#298) Also how a voice message is recorded (hold to talk, or hands-free), the microphone chosen on this device (its id,
// and its name to say it when it is unplugged) and what a voice message sends (the audio with its transcript, or only the text).
import { useEffect, useState } from "react";
import { defaultDictationMode, isDictationMode, type DictationMode } from "../../../../shared/voice.mts";

export const VOICE_PREFS_KEY = "kinbot.voice";
export const VOICE_PREFS_EVENT = "kinbot-voice-prefs-changed";

export type RecordMode = "hold" | "hands-free";
export type SendAs = "audio" | "text";
export type ChosenMic = { id: string; label: string };
export type VoicePrefs = {
  dictation: DictationMode;
  readAloud: boolean;
  record: RecordMode;
  sendAs: SendAs;
  /** Null: the system's default microphone. */
  mic: ChosenMic | null;
};

function micFrom(value: unknown): ChosenMic | null {
  if (!value || typeof value !== "object") return null;
  const { id, label } = value as Partial<ChosenMic>;
  return typeof id === "string" && id && id.length <= 512
    ? { id, label: typeof label === "string" ? label.slice(0, 120) : "" }
    : null;
}

const browserLanguage = () => (typeof navigator !== "undefined" ? navigator.language : undefined);

export function readVoicePrefs(): VoicePrefs {
  const fallback: VoicePrefs = {
    dictation: defaultDictationMode(browserLanguage()),
    readAloud: false,
    record: "hold",
    sendAs: "audio",
    mic: null,
  };
  try {
    const value: unknown = JSON.parse(localStorage.getItem(VOICE_PREFS_KEY) ?? "null");
    if (value && typeof value === "object") {
      const { dictation, readAloud, record, sendAs, mic } = value as Partial<VoicePrefs>;
      return {
        dictation: isDictationMode(dictation) ? dictation : fallback.dictation,
        readAloud: readAloud === true,
        record: record === "hands-free" ? "hands-free" : "hold",
        sendAs: sendAs === "text" ? "text" : "audio",
        mic: micFrom(mic),
      };
    }
  } catch {
    /* Storage may be unavailable or hold something older. */
  }
  return fallback;
}

export function saveVoicePrefs(patch: Partial<VoicePrefs>): VoicePrefs {
  const next = { ...readVoicePrefs(), ...patch };
  try {
    localStorage.setItem(VOICE_PREFS_KEY, JSON.stringify(next));
  } catch {
    /* Storage may be unavailable: the choice still holds until the page closes. */
  }
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(VOICE_PREFS_EVENT, { detail: next }));
  return next;
}

/** The saved prefs, kept current when they change in another view or tab. */
export function useVoicePrefs(): VoicePrefs {
  const [prefs, setPrefs] = useState<VoicePrefs>(readVoicePrefs);
  useEffect(() => {
    const changed = () => setPrefs(readVoicePrefs());
    window.addEventListener(VOICE_PREFS_EVENT, changed);
    window.addEventListener("storage", changed);
    return () => {
      window.removeEventListener(VOICE_PREFS_EVENT, changed);
      window.removeEventListener("storage", changed);
    };
  }, []);
  return prefs;
}
