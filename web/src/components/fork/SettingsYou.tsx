// fork: the "You" sections of the Settings page: General, Appearance and Notifications. Every control saves where it
// stands: `saveSettings` is the store's queued writer, so two quick changes land in the order they were made.
import { Moon, Sun } from "lucide-react";
import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { DEFAULT_PALETTE, PALETTES } from "../../lib/themes";
import { setSquareCorners, squareCorners } from "../../lib/corners";
import { fullscreenSupported, fullscreenWanted, setFullscreen } from "../../lib/fullscreen";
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
import { forgetDeviceCopy, saveSettings, setSidebarCompact, toast, useApp } from "../../store";
import { Select } from "../SettingsParts";
import { MODEL_LABELS } from "../SettingsDialog";
import { useVoiceSettings, voiceLanguageOptions } from "../VoiceDock";
import { Pill, Switch } from "../ui";
import { onboard } from "../../lib/fork/onboarding";
import { NotificationsStep } from "./NotificationsStep";
import { Setting, SelectSetting, SettingBlock, SettingsCard, SwitchSetting, TextSetting } from "./SettingRows";
import { useFieldSave } from "./useFieldSave";

export function GeneralSection({ settings }: { settings: Settings }) {
  const available = useApp((state) => state.runtimeFeatures.voiceTranscription);
  const voice = useVoiceSettings();
  return (
    <>
      <SettingsCard title="You">
        <TextSetting
          id="general.name"
          label="Your name"
          value={settings.userName}
          placeholder="Enter your name"
          save={(userName) => saveSettings({ userName })}
        />
        <TimeZoneSetting settings={settings} />
      </SettingsCard>
      <SettingsCard title="Voice">
        <VoiceLanguageSetting lang={voice.lang} />
        {available && (
          <SwitchSetting
            id="general.t3-transcription"
            label="Transcribe on T3 Code"
            checked={voice.t3}
            save={async (t3) => void saveVoiceSettings({ t3 })}
          />
        )}
        <CloudTranscriptionSettings />
      </SettingsCard>
      <SettingsCard title="Setup">
        <SetupGuideSetting />
      </SettingsCard>
      <SettingsCard title="Account">
        <SignOutSetting />
      </SettingsCard>
    </>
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
        <Select label="Time Zone" value={zone} onChange={change} options={options} />
      )}
      <Switch checked={automatic} label="Set Time Zone Automatically" onChange={(auto) => change(auto ? "" : zone)} />
    </Setting>
  );
}

function VoiceLanguageSetting({ lang }: { lang: string }) {
  return (
    <SelectSetting
      id="general.voice-language"
      label="Voice language"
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
        Set up again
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
      toast("Couldn't sign out. Try again.");
    }
  };
  return (
    <Setting id="general.sign-out">
      <Pill variant="soft" disabled={signingOut} onClick={() => void signOut()}>
        {signingOut ? "Signing out…" : "Sign Out"}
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
        <span className="text-[12.5px] text-danger-text">Couldn't load this setting from the gateway.</span>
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
          label="Cloud transcription"
          value={chosen ?? ""}
          options={[
            ["", "Off"],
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
              aria-label={`${PROVIDER_LABELS[chosen]} API key`}
              value={key}
              onChange={(event) => setKey(event.target.value)}
              onKeyDown={(event) => event.key === "Enter" && saveKey()}
              placeholder={state.hasKey[chosen] ? "Stored" : "API key"}
              className="settings-input w-44"
            />
            <Pill variant="soft" disabled={!key.trim() || apiKey.state.kind === "saving"} onClick={saveKey}>
              Save
            </Pill>
            {state.hasKey[chosen] && state.provider !== chosen && (
              <Pill
                variant="ghost"
                onClick={() => void apiKey.run(() => apply({ apiKey: { provider: chosen, value: "" } }))}
              >
                Remove
              </Pill>
            )}
          </div>
        </Setting>
      )}
      {chosen && state.provider === chosen && (
        <Setting id="general.cloud-model" field={model}>
          <Select
            label="Transcription model"
            value={state.models[chosen]}
            onChange={(next) => void model.run(() => apply({ model: next }))}
            options={state.options[chosen].map((name) => [name, MODEL_LABELS[name] ?? name] as const)}
          />
        </Setting>
      )}
    </>
  );
}

const THEMES: readonly [Settings["theme"], string, React.ReactNode][] = [
  [
    "system",
    "Follow System",
    <svg key="s" width="28" height="28" viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M12 3a9 9 0 0 1 0 18Z" fill="currentColor" />
    </svg>,
  ],
  ["light", "Light", <Sun key="l" size={28} />],
  ["dark", "Dark", <Moon key="d" size={28} fill="currentColor" />],
];
const ACCENTS: readonly [Settings["accent"], string][] = [
  ["black", "Black"],
  ["bot", "Bot color"],
];

/** A row of picture buttons that is one choice: it shows the pick at once and saves it. */
function Tiles<T extends string>({
  id,
  label,
  className,
  value,
  save,
  children,
}: {
  id: string;
  label: string;
  className: string;
  value: T;
  save: (value: T) => Promise<unknown>;
  children: (pick: (value: T) => void, shown: T) => React.ReactNode;
}) {
  const field = useFieldSave();
  const [picked, setPicked] = useState<T | null>(null);
  const shown = picked ?? value;
  return (
    <Setting id={id} field={field} stack>
      <div className="appearance-panel w-full" style={{ paddingTop: 0 }}>
        <div className={className} role="radiogroup" aria-label={label}>
          {children((next) => {
            setPicked(next);
            void field.run(() => save(next)).then((ok) => ok && setPicked(null));
          }, shown)}
        </div>
      </div>
    </Setting>
  );
}

export function AppearanceSection({ settings }: { settings: Settings }) {
  const compact = useApp((state) => state.sidebarCompact);
  const [square, setSquare] = useState(squareCorners);
  const [full, setFull] = useState(fullscreenWanted);
  const dark = document.documentElement.classList.contains("dark");
  return (
    <>
      <SettingsCard>
        <Tiles
          id="appearance.theme"
          label="Theme"
          className="appearance-themes"
          value={settings.theme}
          save={(theme) => saveSettings({ theme })}
        >
          {(pick, shown) =>
            THEMES.map(([theme, label, icon]) => (
              <button key={theme} type="button" role="radio" aria-checked={shown === theme} onClick={() => pick(theme)}>
                <span className="appearance-tile">{icon}</span>
                <span>{label}</span>
              </button>
            ))
          }
        </Tiles>
        <Tiles
          id="appearance.colours"
          label="Colors"
          className="appearance-palettes"
          value={settings.palette ?? DEFAULT_PALETTE}
          save={(palette) => saveSettings({ palette })}
        >
          {(pick, shown) =>
            PALETTES.map((item) => {
              const [bg, accent] = (dark ? item.dark : item.light) ?? item.dark;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="radio"
                  aria-checked={shown === item.id}
                  onClick={() => pick(item.id)}
                >
                  <span className="appearance-tile appearance-swatch" style={{ background: bg }}>
                    <span style={{ background: accent }} />
                    {!item.light && <small>Dark only</small>}
                  </span>
                  <span>{item.label}</span>
                </button>
              );
            })
          }
        </Tiles>
        <Tiles
          id="appearance.accent"
          label="Accent"
          className="appearance-accents"
          value={settings.accent}
          save={(accent) => saveSettings({ accent })}
        >
          {(pick, shown) =>
            ACCENTS.map(([accent, label]) => (
              <button
                key={accent}
                type="button"
                role="radio"
                aria-checked={shown === accent}
                onClick={() => pick(accent)}
              >
                <span className="appearance-tile">
                  <span className={accent === "bot" ? "appearance-spectrum" : "appearance-black"} />
                </span>
                <span>{label}</span>
              </button>
            ))
          }
        </Tiles>
      </SettingsCard>
      <SettingsCard title="This device" hint="Only on this browser.">
        <SelectSetting
          id="appearance.sidebar"
          label="Sidebar"
          value={compact ? "collapsed" : "expanded"}
          options={[
            ["collapsed", "Collapsed"],
            ["expanded", "Expanded"],
          ]}
          save={async (next) => setSidebarCompact(next === "collapsed")}
        />
        <SwitchSetting
          id="appearance.square-corners"
          label="Square corners"
          checked={square}
          save={async (next) => {
            setSquareCorners(next);
            setSquare(next);
          }}
        />
        {fullscreenSupported() && (
          <SwitchSetting
            id="appearance.fullscreen"
            label="Full screen"
            checked={full}
            save={async (next) => {
              setFullscreen(next);
              setFull(next);
            }}
          />
        )}
      </SettingsCard>
    </>
  );
}

export function NotificationsSection() {
  return (
    <SettingBlock id="notifications.device">
      <NotificationsStep details />
    </SettingBlock>
  );
}
