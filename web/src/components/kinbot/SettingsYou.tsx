// The "You" sections of the Settings page: General, Appearance and Notifications. Every control saves where it
// stands: `saveSettings` is the store's queued writer, so two quick changes land in the order they were made.
import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { api, signOutTarget } from "../../lib/api";
import {
  cloudTranscription,
  PROVIDER_LABELS,
  saveCloudTranscription,
  type CloudProvider,
  type CloudTranscription,
  type CloudTranscriptionPatch,
} from "../../lib/cloudSpeech";
import { saveVoiceSettings } from "../../lib/voiceChat";
import type { Settings } from "../../lib/types";
import { forgetDeviceCopy, saveSettings, toast, useApp } from "../../store";
import { Select } from "../SettingsParts";
import { MODEL_LABELS } from "../SettingsDialog";
import { useVoiceSettings, voiceLanguageOptions } from "../VoiceDock";
import { Pill, Switch } from "../ui";
import { onboard } from "../../lib/kinbot/onboarding";
import { LANGUAGE_NAMES, type Locale } from "../../../../shared/i18n/index.mts";
import { t } from "../../lib/i18n";
import { chooseLanguage } from "../LanguagePicker";
import { entryOf, Setting, SelectSetting, SettingsCard, SwitchSetting } from "./SettingRows";
import { NameCard } from "./SettingsProfile";
import { useFieldSave } from "./useFieldSave";

export function GeneralSection({ settings }: { settings: Settings }) {
  const available = useApp((state) => state.runtimeFeatures.voiceTranscription);
  const voice = useVoiceSettings();
  return (
    <>
      <NameCard name={settings.userName} />
      <SettingsCard title={t("settings.general.group.language")}>
        <LanguageSetting settings={settings} />
        <TimeZoneSetting settings={settings} />
      </SettingsCard>
      <SettingsCard title={t("settings.general.group.dictation")} hint={t("settings.general.group.dictationHint")}>
        <VoiceLanguageSetting lang={voice.lang} />
        {available && (
          <SwitchSetting
            id="general.t3-transcription"
            label={entryOf("general.t3-transcription").label}
            checked={voice.t3}
            save={async (t3) => void saveVoiceSettings({ t3 })}
          />
        )}
        <CloudTranscriptionSettings />
      </SettingsCard>
      <SettingsCard title={t("settings.general.group.device")}>
        <SetupGuideSetting />
        <SignOutSetting />
      </SettingsCard>
    </>
  );
}

function LanguageSetting({ settings }: { settings: Settings }) {
  const options: readonly (readonly ["auto" | Locale, string])[] = [
    ["auto", t("language.auto")],
    ["pt-BR", LANGUAGE_NAMES["pt-BR"]],
    ["en", LANGUAGE_NAMES.en],
  ];
  return (
    <SelectSetting
      id="general.language"
      label={t("language.label")}
      value={settings.language ?? "auto"}
      options={options}
      save={chooseLanguage}
    />
  );
}

function TimeZoneSetting({ settings }: { settings: Settings }) {
  const field = useFieldSave();
  const device = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [picked, setPicked] = useState<string | null>(null);
  const timezone = picked ?? settings.timezone;
  const automatic = !timezone;
  const zone = timezone || device;
  const known = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  const options = [...new Set([zone, device, "UTC", ...known])]
    .filter(Boolean)
    .map((name): [string, string] => [name, name]);
  const change = (next: string) => {
    setPicked(next);
    void field.run(() => saveSettings({ timezone: next })).then((ok) => ok && setPicked(null));
  };
  return (
    <Setting id="general.timezone" field={field}>
      {automatic ? (
        <span className="text-[13px] text-text-subtle">{zone}</span>
      ) : (
        <Select label={t("settings.general.timezone.label")} value={zone} onChange={change} options={options} />
      )}
      <Switch
        checked={automatic}
        label={t("settings.general.timezone.auto")}
        onChange={(auto) => change(auto ? "" : zone)}
      />
    </Setting>
  );
}

function VoiceLanguageSetting({ lang }: { lang: string }) {
  return (
    <SelectSetting
      id="general.voice-language"
      label={entryOf("general.voice-language").label}
      value={lang}
      options={voiceLanguageOptions()}
      save={async (next) => void saveVoiceSettings({ lang: next, voice: null })}
    />
  );
}

/** "Set up again": the onboarding opens at the AI accounts, with T3 Code done and what is connected still connected. */
function SetupGuideSetting() {
  return (
    <Setting id="general.setup-guide">
      <Pill variant="soft" onClick={() => void onboard({ op: "restart" })}>
        {t("settings.general.setupStart")}
      </Pill>
    </Setting>
  );
}

function SignOutSetting() {
  const [signingOut, setSigningOut] = useState(false);
  const signOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      const target = await signOutTarget();
      await forgetDeviceCopy();
      await api.logout();
      location.href = target;
    } catch {
      setSigningOut(false);
      toast(t("settings.general.signOutFailed"));
    }
  };
  return (
    <Setting id="general.sign-out">
      <Pill
        variant="soft"
        disabled={signingOut}
        onClick={() => void signOut()}
        // i18n-ok: class names
        className="bg-danger-bg! text-danger-text!"
      >
        {signingOut ? t("settings.general.signingOut") : t("settings.general.signOut")}
      </Pill>
    </Setting>
  );
}

/** Dictation through OpenAI or Gemini. The gateway keeps the key encrypted and never sends it back. */
type CloudLoad = {
  state: CloudTranscription | null;
  failed: boolean;
  setState: (state: CloudTranscription) => void;
};

/** The gateway's cloud transcription setting, loaded once by the page: its search and General both read it. */
export const CloudState = createContext<CloudLoad>({ state: null, failed: false, setState: () => {} });

export function useCloudTranscription(): CloudLoad {
  const [state, setState] = useState<CloudTranscription | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    cloudTranscription().then(setState, () => setFailed(true));
  }, []);
  return useMemo(() => ({ state, failed, setState }), [state, failed]);
}

function CloudTranscriptionSettings() {
  const { state, failed, setState } = useContext(CloudState);
  // What the menu shows: a provider can be picked before its key is saved.
  const [picked, setPicked] = useState<CloudProvider | null | undefined>(undefined);
  const [key, setKey] = useState("");
  const provider = useFieldSave();
  const apiKey = useFieldSave();
  const model = useFieldSave();
  const apply = async (patch: CloudTranscriptionPatch) => setState(await saveCloudTranscription(patch));
  if (failed)
    return (
      <Setting id="general.cloud-transcription">
        <span className="text-[12.5px] text-danger-text">{t("settings.general.cloud.loadFailed")}</span>
      </Setting>
    );
  if (!state) return null;
  const chosen = picked === undefined ? state.provider : picked;
  // A secret saves only when asked to: blur and leaving the page drop what was typed.
  const saveKey = () => {
    if (!chosen || !key.trim()) return;
    const value = key;
    // Cleared inside the save, so Try again clears it too; a newer key typed meanwhile stays.
    void apiKey.run(async () => {
      await apply({ apiKey: { provider: chosen, value }, provider: chosen });
      setKey((current) => (current === value ? "" : current));
    });
  };
  return (
    <>
      <Setting id="general.cloud-transcription" field={provider}>
        <Select<"" | CloudProvider>
          label={entryOf("general.cloud-transcription").label}
          value={chosen ?? ""}
          options={[
            ["", t("settings.general.cloud.off")],
            ["openai", "OpenAI"],
            ["gemini", "Gemini"],
          ]}
          onChange={(value) => {
            const next = value || null;
            setPicked(next);
            if (next === null || state.hasKey[next]) void provider.run(() => apply({ provider: next }));
          }}
        />
      </Setting>
      {chosen && (
        <Setting id="general.cloud-key" field={apiKey}>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <input
              type="password"
              autoComplete="off"
              aria-label={t("settings.general.cloud.keyOf", { provider: PROVIDER_LABELS[chosen] })}
              value={key}
              onChange={(event) => setKey(event.target.value)}
              onKeyDown={(event) => event.key === "Enter" && saveKey()}
              placeholder={
                state.hasKey[chosen] ? t("settings.general.cloud.stored") : entryOf("general.cloud-key").label
              }
              className="settings-input w-44"
            />
            <Pill variant="soft" disabled={!key.trim() || apiKey.state.kind === "saving"} onClick={saveKey}>
              {t("settings.general.cloud.save")}
            </Pill>
            {state.hasKey[chosen] && state.provider !== chosen && (
              <Pill
                variant="ghost"
                onClick={() => void apiKey.run(() => apply({ apiKey: { provider: chosen, value: "" } }))}
              >
                {t("settings.general.cloud.remove")}
              </Pill>
            )}
          </div>
        </Setting>
      )}
      {chosen && state.provider === chosen && (
        <Setting id="general.cloud-model" field={model}>
          <Select
            label={entryOf("general.cloud-model").label}
            value={state.models[chosen]}
            onChange={(next) => void model.run(() => apply({ model: next }))}
            options={state.options[chosen].map((name) => [name, MODEL_LABELS[name] ?? name] as const)}
          />
        </Setting>
      )}
    </>
  );
}
