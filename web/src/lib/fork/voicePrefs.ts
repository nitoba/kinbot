// fork (#75): what this device remembers about voice that the older `bot.voice` settings don't: the dictation language
// (Português + English terms, English, Português) and whether new replies are read aloud. Kept in the browser, on this
// device only ("Other devices pick their own"); the voice and the speed stay in `bot.voice` (voiceChat.ts), which the
// voice call shares. A second key, so what that file saves keeps its shape.
import { useEffect, useState } from "react";
import { defaultDictationMode, isDictationMode, type DictationMode } from "../../../../shared/fork-voice.mts";

export const VOICE_PREFS_KEY = "kinbot.voice";
export const VOICE_PREFS_EVENT = "kinbot-voice-prefs-changed";

export type VoicePrefs = { dictation: DictationMode; readAloud: boolean };

const browserLanguage = () => (typeof navigator !== "undefined" ? navigator.language : undefined);

export function readVoicePrefs(): VoicePrefs {
  const fallback: VoicePrefs = { dictation: defaultDictationMode(browserLanguage()), readAloud: false };
  try {
    const value: unknown = JSON.parse(localStorage.getItem(VOICE_PREFS_KEY) ?? "null");
    if (value && typeof value === "object") {
      const { dictation, readAloud } = value as Partial<VoicePrefs>;
      return { dictation: isDictationMode(dictation) ? dictation : fallback.dictation, readAloud: readAloud === true };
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
