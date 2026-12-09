// (#75) Settings › Voice (boards "23 · Voice · Settings" and the state sheet). Three cards: Dictation (the
// language and a Try it), Reading replies aloud (the device's voices, the speed, "Read new replies aloud" and a
// preview), and Transcription (this device, or an OpenAI-compatible service with Test & save). The voice, the speed and
// the choices live on this device; the service is the gateway's, and its key never reaches this page: it shows the dots
// and the last four characters.
import { clsx } from "clsx";
import {
  CheckIcon,
  InfoIcon,
  LockIcon,
  MicIcon,
  PlayIcon,
  RotateCwIcon,
  SquareIcon,
  TriangleAlertIcon,
} from "../../icons";
import { useCallback, useEffect, useRef, useState } from "react";
import { DICTATION_LABELS, DICTATION_MODES, type DictationMode } from "../../../../shared/voice.mts";
import { isPrivateAddress } from "../../../../shared/private-host.mts";
import { saveVoiceSettings } from "../../lib/voiceChat";
import { dictationSetup, liveSegments } from "../../lib/kinbot/dictation";
import { listen, useListen, voiceLanguage } from "../../lib/kinbot/listen";
import {
  clearServiceFailure,
  keyMask,
  voiceServiceApi,
  VoiceServiceFailure,
  type VoiceServiceView,
} from "../../lib/kinbot/voiceService";
import { saveVoicePrefs, useVoicePrefs } from "../../lib/kinbot/voicePrefs";
import { useDictation } from "../../lib/kinbot/useDictation";
import { Select } from "../SettingsParts";
import { useVoiceSettings } from "../VoiceDock";
import { Pill, Spinner, Switch } from "../ui";
import { Slider } from "./Slider";
import { Chips, DictationNoticeBar } from "./DictationPanel";
import { Setting, SettingsCard, Target } from "./SettingRows";
import { CardSkeleton, Segmented } from "./SettingsKit";

// ── Dictation ────────────────────────────────────────────────────────────────────────────────────────────────────

/** "Hold to talk": press and hold records, release stops; a keyboard's Space or Enter toggles. The result keeps the terms as chips. */
function TryIt() {
  const [text, setText] = useState("");
  const ref = useRef("");
  const prefs = useVoicePrefs();
  const mode = dictationSetup(prefs.dictation, useVoiceSettings().lang, navigator.language).mode;
  const dictation = useDictation({
    getText: () => ref.current,
    setText: (next) => {
      ref.current = next;
      setText(next);
    },
  });
  const held = useRef(false);
  const press = () => {
    held.current = true;
    if (!dictation.listening) {
      ref.current = "";
      setText("");
      void dictation.toggle();
    }
  };
  const release = () => {
    if (!held.current) return;
    held.current = false;
    if (dictation.listening) void dictation.toggle();
  };
  const shown = dictation.live?.text || text;
  const segments = liveSegments(shown, mode);
  return (
    <>
      <Setting id="voice.try">
        <button
          type="button"
          data-try="hold"
          aria-pressed={dictation.listening}
          disabled={dictation.transcribing}
          onPointerDown={(event) => {
            if (event.button === 0) press();
          }}
          onPointerUp={release}
          onPointerCancel={release}
          onPointerLeave={release}
          onContextMenu={(event) => event.preventDefault()}
          onKeyDown={(event) => {
            if ((event.key === " " || event.key === "Enter") && !event.repeat) {
              event.preventDefault();
              void dictation.toggle();
            }
          }}
          className={clsx(
            "inline-flex h-9 touch-none items-center gap-2 rounded-lg px-3.5 text-[13px] font-medium select-none max-md:h-11",
            dictation.listening ? "bg-danger text-white" : "bg-pill-soft text-fg",
          )}
        >
          {dictation.transcribing ? <Spinner /> : <MicIcon size={15} aria-hidden="true" />}
          {dictation.listening ? "Release to stop" : dictation.transcribing ? "Transcribing…" : "Hold to talk"}
        </button>
      </Setting>
      {dictation.notice && (
        <div className="px-4 pt-3">
          <DictationNoticeBar notice={dictation.notice} onDismiss={dictation.dismissNotice} />
        </div>
      )}
      <div className="kin-voice-try" role="status" aria-label="What was heard" data-heard={shown ? "" : undefined}>
        {shown ? (
          <>
            {!dictation.listening && <CheckIcon size={14} aria-hidden="true" className="mr-1.5 text-success-text" />}
            <Chips segments={segments} />
          </>
        ) : (
          <span className="text-text-subtle">What you say shows here, with the English words marked.</span>
        )}
      </div>
    </>
  );
}

function DictationCard() {
  const { dictation } = useVoicePrefs();
  const { other, label } = dictationSetup(dictation, useVoiceSettings().lang, navigator.language);
  return (
    <SettingsCard title="Dictation">
      <Setting id="voice.language">
        <Segmented
          label="Dictation language"
          value={dictation}
          options={DICTATION_MODES.map((mode) => [mode, DICTATION_LABELS[mode]] as const)}
          onChange={(next: DictationMode) => saveVoicePrefs({ dictation: next })}
        />
      </Setting>
      {other && (
        <p
          data-voice-override
          className="flex items-center gap-2 border-b border-line px-4 py-3 text-[12.5px] text-text-subtle"
        >
          <InfoIcon size={14} aria-hidden="true" className="shrink-0" />
          General › Voice language is set to {label}, so the microphone listens in it. Set that to Browser default to
          use the choice above.
        </p>
      )}
      <TryIt />
    </SettingsCard>
  );
}

// ── Reading replies aloud ────────────────────────────────────────────────────────────────────────────────────────

type DeviceVoice = { voiceURI: string; name: string; lang: string; default: boolean };

/** The browser's voices, kept current: they often arrive after the page. */
function useDeviceVoices(): DeviceVoice[] {
  const [voices, setVoices] = useState<DeviceVoice[]>([]);
  useEffect(() => {
    const synth = typeof window !== "undefined" ? window.speechSynthesis : undefined;
    if (!synth) return;
    const load = () => setVoices(synth.getVoices());
    load();
    synth.addEventListener?.("voiceschanged", load);
    return () => synth.removeEventListener?.("voiceschanged", load);
  }, []);
  return voices;
}

const languageBase = (lang: string) => lang.replace("_", "-").split("-")[0]!.toLowerCase();

/** The voices a person is likely to want first: the browser's language and Portuguese, then English, then the rest. */
export function sortVoices<T extends { lang: string; name: string }>(voices: readonly T[], browser: string): T[] {
  const rank = (voice: T) => {
    const language = languageBase(voice.lang);
    return language === languageBase(browser) ? 0 : language === "pt" ? 1 : language === "en" ? 2 : 3;
  };
  return voices.toSorted((a, b) => rank(a) - rank(b) || a.lang.localeCompare(b.lang) || a.name.localeCompare(b.name));
}

const SAMPLES = {
  pt: "Achei. O commit a3f9c21 reduziu o pool do Postgres de 20 para 5 conexões.",
  en: "Found it. Commit a3f9c21 dropped the Postgres pool from 20 to 5 connections.",
};
export const PREVIEW_ID = "voice-settings-preview";

function ReadingCard() {
  const settings = useVoiceSettings();
  const prefs = useVoicePrefs();
  const voices = useDeviceVoices();
  const preview = useListen(PREVIEW_ID);
  const playing = preview?.phase === "playing" || preview?.phase === "loading";
  const browser = typeof navigator !== "undefined" ? navigator.language : "en-US";
  const chosen = voices.find((voice) => voice.voiceURI === settings.voice);
  const options: (readonly [string, string])[] = [
    ["", "Automatic · by the reply's language"],
    ...sortVoices(voices, browser).map(
      (voice) => [voice.voiceURI, `${voice.name} · ${voiceLanguage(voice.lang)}`] as const,
    ),
  ];
  const listenToSample = () => {
    if (playing) return listen().stop();
    const pt = (chosen?.lang ?? browser).toLowerCase().startsWith("pt");
    void listen().play({ id: PREVIEW_ID, text: pt ? SAMPLES.pt : SAMPLES.en });
  };
  return (
    <SettingsCard title="Reading replies aloud">
      <Setting id="voice.voice">
        <Select
          label="Voice"
          value={settings.voice ?? ""}
          options={options}
          onChange={(voice) => saveVoiceSettings({ voice: voice || null })}
        />
      </Setting>
      <Setting id="voice.speed">
        <div className="flex items-center gap-3">
          <Slider
            aria-label="Speed"
            className="w-[min(220px,40vw)]"
            min={0.7}
            max={1.6}
            step={0.1}
            value={settings.rate}
            onChange={(event) => saveVoiceSettings({ rate: Math.round(Number(event.target.value) * 10) / 10 })}
          />
          <span className="w-9 text-right font-mono text-[12.5px] text-text-subtle">{settings.rate.toFixed(1)}×</span>
        </div>
      </Setting>
      <Setting id="voice.read-aloud">
        <Switch
          checked={prefs.readAloud}
          label="Read new replies aloud"
          onChange={(readAloud) => saveVoicePrefs({ readAloud })}
        />
      </Setting>
      <Setting id="voice.preview">
        <Pill variant="soft" onClick={listenToSample} className="max-md:h-11">
          {playing ? (
            <SquareIcon size={12} aria-hidden="true" className="kin-icon-solid" />
          ) : (
            <PlayIcon size={13} aria-hidden="true" />
          )}
          {playing ? "Stop" : "Listen to a sample"}
        </Pill>
      </Setting>
    </SettingsCard>
  );
}

// ── Transcription ────────────────────────────────────────────────────────────────────────────────────────────────

/** An address on this computer or the home network (the gateway's own rule): such a service may take no key. */
function onThisNetwork(address: string) {
  try {
    return isPrivateAddress(new URL(address.trim()).hostname);
  } catch {
    return false;
  }
}

function ServiceForm({ view, onChange }: { view: VoiceServiceView; onChange: (next: VoiceServiceView) => void }) {
  const [url, setUrl] = useState(view.url ?? "");
  const [model, setModel] = useState(view.model ?? "");
  const [key, setKey] = useState("");
  const [editingKey, setEditingKey] = useState(false);
  const [state, setState] = useState<"idle" | "testing" | "saved">("idle");
  const [problem, setProblem] = useState<string | null>(null);
  const saved = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(saved.current), []);
  const input = () => ({ url: url.trim(), model: model.trim(), ...(key.trim() ? { apiKey: key.trim() } : {}) });
  const ready = !!url.trim() && (!!key.trim() || !!view.keyLast4 || onThisNetwork(url));

  const testAndSave = async () => {
    if (state === "testing") return;
    setState("testing");
    setProblem(null);
    try {
      const answer = await voiceServiceApi.save(input());
      if (!answer.saved) {
        setState("idle");
        setProblem(answer.result.ok ? "The service didn't answer." : answer.result.message);
        return;
      }
      clearServiceFailure();
      onChange(answer.service);
      setKey("");
      setEditingKey(false);
      setUrl(answer.service.url ?? url);
      setModel(answer.service.model ?? model);
      setState("saved");
      saved.current = window.setTimeout(() => setState("idle"), 1600);
    } catch (error) {
      setState("idle");
      setProblem(error instanceof VoiceServiceFailure ? error.message : "Something went wrong. Try again.");
    }
  };
  const mask = keyMask(view.keyLast4);
  return (
    <div className="px-4 pb-4" data-voice-service-form>
      <div className="mt-1 flex flex-col gap-3 rounded-[14px] bg-fill-1 p-3.5">
        <label className="flex flex-col gap-1.5 text-[12.5px] text-text-subtle">
          Address
          <input
            className="settings-input w-full font-mono text-[13px] text-fg"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="https://api.example.com/v1"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1.5 text-[12.5px] text-text-subtle">
          Key
          <input
            className="settings-input w-full font-mono text-[13px] text-fg"
            type={editingKey || !mask ? "password" : "text"}
            autoComplete="off"
            spellCheck={false}
            placeholder={mask ? "Paste a new key to replace it" : "Paste the service's key"}
            value={editingKey || !mask ? key : mask}
            onFocus={() => {
              if (mask && !editingKey) {
                setEditingKey(true);
                setKey("");
              }
            }}
            onBlur={() => {
              if (!key) setEditingKey(false);
            }}
            onChange={(event) => setKey(event.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1.5 text-[12.5px] text-text-subtle">
          Model
          <input
            className="settings-input w-full font-mono text-[13px] text-fg"
            autoComplete="off"
            spellCheck={false}
            placeholder="whisper-1"
            value={model}
            onChange={(event) => setModel(event.target.value)}
          />
        </label>
        <div className="flex flex-wrap items-center gap-3">
          <span className="flex min-w-0 flex-1 items-center gap-1.5 text-[12.5px] text-text-subtle">
            <LockIcon size={13} aria-hidden="true" className="shrink-0" />
            The key stays in Kinbot's key folder
          </span>
          <button
            type="button"
            onClick={() => void testAndSave()}
            disabled={!ready || state === "testing"}
            data-test-save={state}
            className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-bot px-3.5 text-[13px] font-semibold text-on-bot disabled:cursor-default disabled:opacity-50 max-md:h-11"
          >
            {state === "testing" ? (
              <>
                <Spinner /> Testing…
              </>
            ) : state === "saved" ? (
              <>
                <CheckIcon size={14} aria-hidden="true" className="kin-saved-check" /> Saved
              </>
            ) : (
              <>
                <CheckIcon size={14} aria-hidden="true" /> Test &amp; save
              </>
            )}
          </button>
        </div>
      </div>
      <p data-voice-hint className="mt-2.5 px-1 text-[12.5px] leading-5 text-text-subtle">
        In Português + English terms mode, words from your bot's recent replies go to the service with the audio, as a
        hint.
      </p>
      {problem && (
        <div
          role="alert"
          data-voice-problem
          className="kin-swap mt-3 flex items-center gap-3 rounded-[12px] bg-danger-bg px-3.5 py-2.5 text-[13px] text-danger-text"
        >
          <TriangleAlertIcon size={15} aria-hidden="true" className="shrink-0" />
          <span className="min-w-0 flex-1">{problem} Nothing was saved.</span>
          <button
            type="button"
            onClick={() => void testAndSave()}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-fill-2 px-2.5 text-[12.5px] font-medium text-fg max-md:h-11"
          >
            <RotateCwIcon size={13} aria-hidden="true" /> Try again
          </button>
        </div>
      )}
      {(problem || !view.enabled) && (
        <p className="kin-swap mt-2.5 flex items-center gap-2 rounded-[10px] bg-fill-1 px-3.5 py-2.5 text-[12.5px] text-text-subtle">
          <InfoIcon size={14} aria-hidden="true" className="shrink-0" />
          Until it works, dictation keeps using this device.
        </p>
      )}
      {view.configured && view.enabled && !problem && (
        <p className="mt-2.5 flex items-center gap-2 px-1 text-[12.5px] text-text-subtle" data-voice-service-saved>
          <CheckIcon size={14} aria-hidden="true" className="text-success-text" />
          Saved{view.lastTest ? ` · answered in ${view.lastTest.ms} ms` : ""}.{" "}
          <button
            type="button"
            className="underline underline-offset-2"
            onClick={() => void voiceServiceApi.remove().then(onChange)}
          >
            Remove
          </button>
        </p>
      )}
    </div>
  );
}

function RadioRow({
  id,
  checked,
  title,
  helper,
  onSelect,
}: {
  id: string;
  checked: boolean;
  title: string;
  helper: string;
  onSelect: () => void;
}) {
  return (
    <Target id={id} className="border-b border-line last:border-b-0">
      <button type="button" role="radio" aria-checked={checked} onClick={onSelect} className="kin-radio-row">
        <span className="kin-radio-dot" aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="block text-[13.5px] font-medium">{title}</span>
          <span className="mt-0.5 block text-[12.5px] leading-[18px] text-text-subtle">{helper}</span>
        </span>
      </button>
    </Target>
  );
}

function TranscriptionCard() {
  const [view, setView] = useState<VoiceServiceView | null>(null);
  const [failed, setFailed] = useState(false);
  const [opened, setOpened] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    voiceServiceApi.get().then(setView, () => setFailed(true));
  }, []);
  const select = useCallback(
    async (service: boolean) => {
      if (!view) return;
      setProblem(null);
      if (!service) {
        setOpened(false);
        if (view.enabled) {
          try {
            setView(await voiceServiceApi.setEnabled(false));
          } catch (error) {
            setProblem(error instanceof VoiceServiceFailure ? error.message : "Couldn't switch. Try again.");
          }
        }
        return;
      }
      if (view.configured && !view.enabled) {
        try {
          setView(await voiceServiceApi.setEnabled(true));
        } catch (error) {
          setProblem(error instanceof VoiceServiceFailure ? error.message : "Couldn't switch. Try again.");
        }
      }
      setOpened(true);
    },
    [view],
  );
  if (failed)
    return (
      <SettingsCard title="Transcription">
        <p role="alert" className="px-4 py-3.5 text-[12.5px] text-danger-text">
          Couldn't load this setting from the gateway.
        </p>
      </SettingsCard>
    );
  if (!view) return <CardSkeleton label="Loading transcription" />;
  const service = view.enabled || opened;
  return (
    <SettingsCard title="Transcription">
      <div role="radiogroup" aria-label="Transcription">
        <RadioRow
          id="voice.device"
          checked={!service}
          title="This device"
          helper="Free, private, works offline. Good for most people."
          onSelect={() => void select(false)}
        />
        <RadioRow
          id="voice.service"
          checked={service}
          title="An OpenAI-compatible service"
          helper="Better with mixed languages. Your audio goes to that service."
          onSelect={() => void select(true)}
        />
      </div>
      {problem && (
        <p role="alert" className="px-4 pb-3 text-[12.5px] text-danger-text">
          {problem}
        </p>
      )}
      {service && (
        <ServiceForm
          key={view.configured ? `${view.url}|${view.model}|${view.keyLast4}` : "new"}
          view={view}
          onChange={setView}
        />
      )}
    </SettingsCard>
  );
}

export function VoiceSection() {
  return (
    <>
      <DictationCard />
      <ReadingCard />
      <TranscriptionCard />
    </>
  );
}
