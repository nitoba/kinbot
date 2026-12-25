// (#75) Settings › Voice (boards "23 · Voice · Settings", "40 · Dictation" and the state sheets). Three cards: Dictation
// (the language and a Try it), who writes what you say (this computer, with T3's local models; the browser; or an
// OpenAI-compatible service with Test & save), and Reading replies aloud (the device's voices, the speed, "Read new replies
// aloud" and a preview). The voice, the speed and the choices live on this device; the service is the gateway's, and its key
// never reaches this page: it shows the dots and the last four characters.
import { CheckIcon, CloudIcon, GlobeIcon, InfoIcon, LockIcon, MicIcon, MonitorIcon, PlayIcon } from "../../icons";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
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
import { Pill, Switch } from "../ui";
import { Bone, ErrorNote, Loading, Section } from "./finish";
import { Slider } from "./Slider";
import { Chips, DictationNoticeBar } from "./DictationPanel";
import { Setting, SettingsCard, Target } from "./SettingRows";
import { Choice, Segmented } from "./SettingsKit";
import { LocalModelPanel } from "./DictationLocal";
import { RecordSection } from "./VoiceRecording";
import { useDictationLanguage } from "./DictationModelParts";
import { useApp } from "../../store";
import { BotVoicesSection, ReplyVoicesSection } from "./ReplyVoices";
import { t } from "../../lib/i18n";

// ── Dictation ────────────────────────────────────────────────────────────────────────────────────────────────────

/** Five bars that move like a voice, while the microphone listens. */
function Wave() {
  return (
    <span aria-hidden="true" className="kin-wave">
      <i />
      <i />
      <i />
      <i />
      <i />
    </span>
  );
}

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
          aria-busy={dictation.transcribing || undefined}
          data-pill="tonal"
          className="kf-btn kin-hold touch-none select-none max-md:h-11"
        >
          {dictation.listening ? <Wave /> : <MicIcon size={16} aria-hidden="true" />}
          {dictation.listening
            ? t("voice.release")
            : dictation.transcribing
              ? t("voice.transcribing")
              : t("voice.hold")}
        </button>
      </Setting>
      {dictation.notice && (
        <div className="px-4 pb-3">
          <DictationNoticeBar notice={dictation.notice} onDismiss={dictation.dismissNotice} />
        </div>
      )}
      <div className="kin-voice-try" role="status" aria-label={t("voice.heard")} data-heard={shown ? "" : undefined}>
        {shown ? (
          <>
            {!dictation.listening && <CheckIcon size={14} aria-hidden="true" className="mr-1.5 text-success-text" />}
            <Chips segments={segments} />
          </>
        ) : (
          <span className="text-muted">{t("voice.heardHint")}</span>
        )}
      </div>
    </>
  );
}

function DictationCard() {
  const { dictation } = useVoicePrefs();
  const { other, label } = dictationSetup(dictation, useVoiceSettings().lang, navigator.language);
  return (
    <SettingsCard title={t("voice.dictation")}>
      <Setting id="voice.language">
        <Segmented
          label={t("voice.dictationLanguage")}
          value={dictation}
          options={DICTATION_MODES.map((mode) => [mode, DICTATION_LABELS[mode]] as const)}
          onChange={(next: DictationMode) => saveVoicePrefs({ dictation: next })}
        />
      </Setting>
      {other && (
        <p
          data-voice-override
          className="flex items-center gap-2 px-4 pb-3.5 pl-[68px] text-[12.5px] text-muted max-sm:pl-4"
        >
          <InfoIcon size={14} aria-hidden="true" className="shrink-0" />
          {t("voice.override", { language: label })}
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

// i18n-ok: each sample is spoken in its own language
const SAMPLES = {
  // i18n-ok: spoken in its own language
  pt: "Achei. O commit a3f9c21 reduziu o pool do Postgres de 20 para 5 conexões.",
  // i18n-ok: spoken in its own language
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
    ["", t("voice.automatic")],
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
    <SettingsCard title={t("voice.reading")}>
      <Setting id="voice.voice">
        <Select
          label={t("voice.voice")}
          value={settings.voice ?? ""}
          options={options}
          onChange={(voice) => saveVoiceSettings({ voice: voice || null })}
        />
      </Setting>
      <Setting id="voice.speed">
        <div className="flex items-center gap-3">
          <Slider
            aria-label={t("voice.speed")}
            className="w-[min(220px,calc(var(--screen-w)*0.4))]"
            min={0.7}
            max={1.6}
            step={0.1}
            value={settings.rate}
            onChange={(event) => saveVoiceSettings({ rate: Math.round(Number(event.target.value) * 10) / 10 })}
          />
          <span className="w-10 text-right text-[13px] font-medium text-fg tabular-nums">
            {settings.rate.toFixed(1)}×
          </span>
        </div>
      </Setting>
      <Setting id="voice.read-aloud">
        <Switch
          checked={prefs.readAloud}
          label={t("voice.readNew")}
          onChange={(readAloud) => saveVoicePrefs({ readAloud })}
        />
      </Setting>
      <Setting id="voice.preview">
        <Pill variant="soft" onClick={listenToSample} className="max-md:h-11">
          {playing ? <Wave /> : <PlayIcon size={13} aria-hidden="true" />}
          {playing ? t("voice.stop") : t("voice.listen")}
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
        setProblem(answer.result.ok ? t("voice.noAnswer") : answer.result.message);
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
      setProblem(error instanceof VoiceServiceFailure ? error.message : t("voice.wentWrong"));
    }
  };
  const mask = keyMask(view.keyLast4);
  return (
    <div className="kin-swap kf-card mt-3 p-4" data-voice-service-form>
      <div className="flex flex-col gap-3.5">
        <label className="flex flex-col gap-1.5 text-[13px] font-medium">
          {t("voice.address")}
          <input
            className="settings-input w-full font-mono text-[13px] font-normal"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            // i18n-ok: an example address
            placeholder="https://api.example.com/v1"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1.5 text-[13px] font-medium">
          {t("voice.key")}
          <input
            className="settings-input w-full font-mono text-[13px] font-normal"
            type={editingKey || !mask ? "password" : "text"}
            autoComplete="off"
            spellCheck={false}
            placeholder={mask ? t("voice.newKey") : t("voice.pasteKey")}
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
        <label className="flex flex-col gap-1.5 text-[13px] font-medium">
          {t("voice.model")}
          <input
            className="settings-input w-full font-mono text-[13px] font-normal"
            autoComplete="off"
            spellCheck={false}
            // i18n-ok: a model's id
            placeholder="whisper-1"
            value={model}
            onChange={(event) => setModel(event.target.value)}
          />
        </label>
        <div className="flex flex-wrap items-center gap-3">
          <span className="flex min-w-0 flex-1 items-center gap-1.5 text-[12.5px] text-muted">
            <LockIcon size={13} aria-hidden="true" className="shrink-0" />
            {t("voice.keyStays")}
          </span>
          <Pill
            onClick={() => void testAndSave()}
            disabled={!ready}
            loading={state === "testing"}
            data-test-save={state}
            className="max-md:h-11"
          >
            {state === "saved" ? (
              <>
                <CheckIcon size={14} aria-hidden="true" className="kin-saved-check" /> {t("voice.saved")}
              </>
            ) : (
              t(state === "testing" ? "voice.testing" : "voice.testSave")
            )}
          </Pill>
        </div>
      </div>
      <p data-voice-hint className="mt-3 text-[12.5px] leading-5 text-muted">
        {t("voice.hint")}
      </p>
      {problem && (
        <div data-voice-problem className="mt-3">
          <ErrorNote onRetry={() => void testAndSave()} retry={t("voice.tryAgain")}>
            {problem} {t("voice.nothingSaved")}{" "}
          </ErrorNote>
        </div>
      )}
      {(problem || !view.enabled) && (
        <p className="kin-swap kf-inset mt-3 flex items-center gap-2 text-[12.5px] text-muted">
          <InfoIcon size={14} aria-hidden="true" className="shrink-0" />
          {t("voice.until")}
        </p>
      )}
      {view.configured && view.enabled && !problem && (
        <p className="mt-3 flex items-center gap-2 text-[12.5px] text-muted" data-voice-service-saved>
          <CheckIcon size={14} aria-hidden="true" className="text-success-text" />
          {view.lastTest ? t("voice.savedIn", { ms: view.lastTest.ms }) : t("voice.savedDot")}{" "}
          <button
            type="button"
            className="underline underline-offset-2"
            onClick={() => void voiceServiceApi.remove().then(onChange)}
          >
            {t("voice.remove")}
          </button>
        </p>
      )}
    </div>
  );
}

type Way = "local" | "browser" | "service";

/** "Who writes what you say" (board "40 · Dictation", 1): this computer (T3's local model), the browser, or a service. */
function WhoWritesCard() {
  const local = useApp((state) => state.runtimeFeatures.voiceTranscription);
  const voice = useVoiceSettings();
  const language = useDictationLanguage();
  const [view, setView] = useState<VoiceServiceView | null>(null);
  const [failed, setFailed] = useState(false);
  const [opened, setOpened] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    voiceServiceApi.get().then(setView, () => setFailed(true));
  }, []);
  const select = useCallback(
    async (way: Way) => {
      if (!view) return;
      setProblem(null);
      if (way !== "service") {
        setOpened(false);
        saveVoiceSettings({ t3: way === "local", chosen: true });
        if (view.enabled) {
          try {
            setView(await voiceServiceApi.setEnabled(false));
          } catch (error) {
            setProblem(error instanceof VoiceServiceFailure ? error.message : t("voice.switchFailed"));
          }
        }
        return;
      }
      if (view.configured && !view.enabled) {
        try {
          setView(await voiceServiceApi.setEnabled(true));
        } catch (error) {
          setProblem(error instanceof VoiceServiceFailure ? error.message : t("voice.switchFailed"));
        }
      }
      setOpened(true);
    },
    [view],
  );
  const service = !!view && (view.enabled || opened);
  // Nothing chosen yet: this computer, as the microphone does (lib/kinbot/useDictation.ts).
  const way: Way = service ? "service" : local && (voice.t3 || !voice.chosen) ? "local" : "browser";
  const ways: { id: Way; icon: ReactNode; title: string; text: string }[] = [
    ...(local
      ? [
          {
            id: "local" as const,
            icon: <MonitorIcon size={19} />,
            title: t("dm.way.local"),
            text: t("dm.way.localText"),
          },
        ]
      : []),
    { id: "browser", icon: <GlobeIcon size={19} />, title: t("dm.way.browser"), text: t("dm.way.browserText") },
    { id: "service", icon: <CloudIcon size={19} />, title: t("dm.way.service"), text: t("dm.way.serviceText") },
  ];
  return (
    <Section title={t("dm.who")}>
      {failed ? (
        <ErrorNote>{t("voice.loadFailed")}</ErrorNote>
      ) : (
        <Loading
          loading={!view}
          label={t("voice.loading")}
          skeleton={
            <div className="kin-choices kin-dm-ways" data-count={ways.length}>
              {ways.map((entry) => (
                <div key={entry.id} className="kf-card kin-choice h-[66px]">
                  <Bone width={38} height={38} radius={11} className="shrink-0" />
                  <div className="kin-choice-copy flex flex-col gap-2">
                    <Bone width="52%" height={11} radius={6} />
                    <Bone width="86%" height={9} radius={5} />
                  </div>
                  <Bone width={22} height={22} radius={22} />
                </div>
              ))}
            </div>
          }
        >
          <div role="radiogroup" aria-label={t("dm.who")} className="kin-choices kin-dm-ways" data-count={ways.length}>
            {ways.map((entry) => (
              <Target key={entry.id} id={`voice.${entry.id}`}>
                <Choice
                  icon={entry.icon}
                  title={entry.title}
                  checked={way === entry.id}
                  onSelect={() => void select(entry.id)}
                  className="h-full w-full"
                >
                  {entry.text}
                </Choice>
              </Target>
            ))}
          </div>
          {problem && (
            <div className="mt-3">
              <ErrorNote>{problem}</ErrorNote>
            </div>
          )}
          {way === "local" && (
            <div className="mt-3">
              <LocalModelPanel language={language} />
            </div>
          )}
          {service && view && (
            <ServiceForm
              key={view.configured ? `${view.url}|${view.model}|${view.keyLast4}` : "new"}
              view={view}
              onChange={setView}
            />
          )}
        </Loading>
      )}
    </Section>
  );
}

export function VoiceSection() {
  return (
    <>
      <RecordSection />
      <DictationCard />
      <WhoWritesCard />
      <ReplyVoicesSection />
      <BotVoicesSection />
      <ReadingCard />
    </>
  );
}
