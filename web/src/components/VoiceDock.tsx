import { useEffect, useRef, useState } from "react";
import { MicIcon, MicOffIcon, SettingsIcon, XIcon } from "../icons";
import { ActivityAvatar, useReportLocalActivity } from "./ActivityAvatar";
import type { LocalActivity } from "../lib/avatarActivity";
import { recordVoiceCall, sendMessage, toast } from "../store";
import {
  browserRecognition,
  defaultVoiceLang,
  readVoiceSettings,
  saveVoiceSettings,
  VOICE_SETTINGS_EVENT,
  VoiceSession,
  voiceLang,
  type VoiceObservation,
  type VoiceSettings,
  type VoiceState,
} from "../lib/voiceChat";
import type { Bot } from "../lib/types";
import { t } from "../lib/i18n";
import "./VoiceDock.css";
import { replySpeak } from "../lib/kinbot/replyVoicePlayer";
import { Select as ListSelect } from "./kinbot/Select"; // The app's list, not the browser's <select>

const VOICE_ACTIVITY: Partial<Record<VoiceState["phase"], LocalActivity>> = {
  listening: "voice-listening",
  sending: "voice-sending",
  thinking: "voice-thinking",
  speaking: "voice-speaking",
};

const STATUS: Record<VoiceState["phase"], () => string> = {
  listening: () => t("voiceDock.listening"),
  sending: () => t("voiceDock.sending"),
  thinking: () => t("voiceDock.thinking"),
  speaking: () => t("voiceDock.speaking"),
  muted: () => t("voiceDock.muted"),
  ended: () => t("voiceDock.ended"),
  error: () => t("voiceDock.error"),
};
const SPEEDS = [0.8, 1, 1.25, 1.5];
/** The saved voice settings, kept current when they change in another view or tab. */
export function useVoiceSettings(): VoiceSettings {
  const [settings, setSettings] = useState<VoiceSettings>(readVoiceSettings);
  useEffect(() => {
    const onSettings = () => setSettings(readVoiceSettings());
    window.addEventListener(VOICE_SETTINGS_EVENT, onSettings);
    window.addEventListener("storage", onSettings);
    return () => {
      window.removeEventListener(VOICE_SETTINGS_EVENT, onSettings);
      window.removeEventListener("storage", onSettings);
    };
  }, []);
  return settings;
}
/** "" follows the browser's language. */
export const voiceLanguageOptions = () => [
  ["", t("sidebar.voiceDefault", { language: defaultVoiceLang() })] as const,
  ...VOICE_LANGUAGES.map((l) => [l.code, l.label] as const),
];
export const VOICE_LANGUAGES = [
  { code: "es-419", label: "Español (Latinoamérica)" }, // i18n-ok
  { code: "es-ES", label: "Español (España)" }, // i18n-ok
  { code: "en-US", label: "English (US)" }, // i18n-ok
  { code: "en-GB", label: "English (UK)" }, // i18n-ok
];

export function VoiceDock({
  bot,
  threadId,
  observation,
  onEnd,
}: {
  bot: Bot;
  threadId: string;
  observation: VoiceObservation;
  onEnd: () => void;
}) {
  const [state, setState] = useState<VoiceState>({ phase: "listening", muted: false, heard: "", error: null });
  const [panel, setPanel] = useState(false);
  const settings = useVoiceSettings();
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const session = useRef<VoiceSession | null>(null);
  const latest = useRef(observation);
  latest.current = observation;

  useEffect(() => {
    const createRecognition = browserRecognition();
    if (!createRecognition) return;
    const call = new VoiceSession({
      createRecognition,
      speak: (text, done) => replySpeak(bot.slug, () => settingsRef.current, text, done), // (#304) the bot's own voice, else the browser's
      send: (text) => sendMessage(bot.slug, text, [], threadId),
      onChange: setState,
      lang: voiceLang(settingsRef.current),
    });
    session.current = call;
    call.start(latest.current.replyId);
    return () => {
      session.current = null;
      const seconds = call.end();
      if (call.spoke && seconds >= 1) recordVoiceCall(threadId, seconds).catch(() => {});
    };
  }, [bot.slug, threadId]);
  useEffect(() => {
    session.current?.observe(observation);
  }, [observation]);
  // Follows a language chosen here, in Settings, or in another tab.
  const lang = voiceLang(settings);
  useEffect(() => {
    session.current?.setLang(lang);
  }, [lang]);
  useEffect(() => {
    const synth = window.speechSynthesis;
    if (!synth) return;
    const load = () => setVoices(synth.getVoices());
    load();
    synth.addEventListener("voiceschanged", load);
    return () => synth.removeEventListener("voiceschanged", load);
  }, []);

  const change = (patch: Partial<VoiceSettings>) => {
    const next = saveVoiceSettings(patch);
    settingsRef.current = next;
  };
  const language = lang.split("-")[0].toLowerCase();
  const choices = voices.filter(
    (voice) => voice.lang.toLowerCase().startsWith(language) || voice.voiceURI === settings.voice,
  );
  useReportLocalActivity(threadId, VOICE_ACTIVITY[state.phase] ?? null);

  return (
    <div
      className="voice-dock"
      data-phase={state.phase}
      role="group"
      aria-label={t("voiceDock.label", { name: bot.name })}
    >
      <div className="voice-dock-bar">
        <ActivityAvatar
          threadId={threadId}
          status={null}
          shape={bot.shape}
          color={bot.color}
          picture={bot.avatarImage}
          size={34}
        />
        <button
          type="button"
          className="voice-dock-wave"
          aria-label={STATUS[state.phase]()}
          disabled={state.phase !== "speaking"}
          onClick={() => session.current?.skip()}
        >
          {Array.from({ length: 20 }, (_, index) => (
            <span key={index} style={{ animationDelay: `${index * 45}ms` }} aria-hidden="true" />
          ))}
        </button>
        <button
          type="button"
          className="voice-dock-button"
          aria-label={t("voiceDock.showSettings")}
          aria-expanded={panel}
          onClick={() => setPanel((open) => !open)}
        >
          <SettingsIcon size={20} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="voice-dock-button"
          aria-label={state.muted ? t("voiceDock.unmute") : t("voiceDock.mute")}
          aria-pressed={state.muted}
          onClick={() => session.current?.toggleMute()}
        >
          {state.muted ? <MicOffIcon size={20} aria-hidden="true" /> : <MicIcon size={20} aria-hidden="true" />}
        </button>
        <button type="button" className="voice-dock-hangup" aria-label={t("voiceDock.hangUp")} onClick={onEnd}>
          <XIcon size={22} aria-hidden="true" />
        </button>
      </div>
      <span className="sr-only" role="status">
        {state.error ?? STATUS[state.phase]()}
      </span>
      {(state.heard || state.error) && (
        <p className="voice-dock-heard" data-error={!!state.error}>
          {state.error ?? state.heard}
        </p>
      )}
      {panel && (
        <div className="voice-dock-panel">
          <label>
            {t("voiceDock.language")}
            <ListSelect
              value={settings.lang}
              onChange={(lang) => change({ lang, voice: null })}
              options={voiceLanguageOptions().map(([code, label]) => ({ value: code, label }))}
            />
          </label>
          <label>
            {t("voiceDock.voice")}
            <ListSelect
              value={settings.voice ?? ""}
              onChange={(voice) => change({ voice: voice || null })}
              options={[
                { value: "", label: t("voiceDock.default", { lang }) },
                ...choices.map((voice) => ({ value: voice.voiceURI, label: voice.name })),
              ]}
            />
          </label>
          <div role="group" aria-label={t("voiceDock.speed")}>
            {SPEEDS.map((rate) => (
              <button key={rate} type="button" aria-pressed={settings.rate === rate} onClick={() => change({ rate })}>
                {rate}×
              </button>
            ))}
          </div>
        </div>
      )}
      <span className="voice-dock-handle" aria-hidden="true" />
    </div>
  );
}

/** This browser can hear and speak: the "+" menu offers to talk. */
export const canTalk = () => !!browserRecognition() && "speechSynthesis" in window;

export function voiceChatSupported() {
  if (canTalk()) return true;
  toast(t("voiceDock.unsupported"));
  return false;
}
