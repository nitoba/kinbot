import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { DEFAULT_PALETTE, PALETTES, paletteLabel } from "../lib/themes";
import clsx from "clsx";
import {
  ActivityIcon,
  BellIcon,
  BlocksIcon,
  BotIcon,
  ChevronRightIcon,
  DownloadIcon,
  FlaskConicalIcon,
  FolderGit2Icon,
  GlobeIcon,
  MonitorIcon,
  MoonIcon,
  NetworkIcon,
  PaletteIcon,
  PencilIcon,
  PlugIcon,
  SettingsIcon as Gear,
  ShieldIcon,
  SunIcon,
  TrashIcon,
  UploadIcon,
  VaultIcon,
} from "../icons";
import { Avatar } from "./Avatar";
import { UsagePanel, useUsagePeak } from "./UsagePanel";
import { SkillsDialog } from "./SkillsDialog";
import { ModelPicker } from "./ModelPicker";
import { VaultPane } from "./Vault";
import { ConnectApps } from "./ConnectApps";
import { IconButton, Modal, Pill, Spinner, Switch } from "./ui";
import { Group, Row, Select } from "./SettingsParts";
import { AccessPerBot } from "./kinbot/AccessLevel";
import { RemoteAccessPane, UpdatesPane, useUpdateNotice } from "./RemoteAccess";
import { UsageStatsPane } from "./UsageStats";
import { MachinesPane } from "./MachinesPane";
import { BotImportPreview } from "./BotArchive";
import { McpServersPane } from "./McpServers";
import { setSquareCorners, squareCorners } from "../lib/corners";
import { fullscreenSupported, fullscreenWanted, setFullscreen } from "../lib/fullscreen";
import { fastDrawingModel } from "../lib/avatarDrawing";
import { signOutOfKinbot } from "../lib/kinbot/account/sessionActions";
import { defaultModel, openDialog, saveFallbackModel, saveSettings, toast, useApp } from "../store";
import {
  disablePushNotifications,
  enablePushNotifications,
  pushDeviceStatus,
  type PushDeviceStatus,
} from "../lib/push";
import { t3http } from "../lib/t3";
import type { ModelSelection, Settings } from "../lib/types";
import { saveVoiceSettings } from "../lib/voiceChat";
import {
  cloudTranscription,
  PROVIDER_LABELS,
  saveCloudTranscription,
  type CloudProvider,
  type CloudTranscription,
  type CloudTranscriptionPatch,
} from "../lib/cloudSpeech";
import { useVoiceSettings, voiceLanguageOptions } from "./VoiceDock";
import { t } from "../lib/i18n";
import { manyOrganizations, useOrganizations } from "../lib/kinbot/organizations";

const PANES = [
  {
    id: "general",
    get label() {
      return t("words.general");
    },
    icon: <Gear size={16} />,
  },
  {
    id: "bots",
    get label() {
      return t("words.bots");
    },
    icon: <BotIcon size={16} />,
  },
  {
    id: "appearance",
    get label() {
      return t("words.appearance");
    },
    icon: <PaletteIcon size={16} />,
  },
  {
    id: "computer",
    get label() {
      return t("words.computer");
    },
    icon: <MonitorIcon size={16} />,
  },
  {
    id: "machines",
    get label() {
      return t("words.machines");
    },
    icon: <NetworkIcon size={16} />,
  },
  {
    id: "mcp",
    get label() {
      return t("oldSettings.mcp");
    },
    icon: <BlocksIcon size={16} />,
  },
  {
    id: "permissions",
    get label() {
      return t("words.permissions");
    },
    icon: <ShieldIcon size={16} />,
  },
  {
    id: "notifications",
    get label() {
      return t("words.notifications");
    },
    icon: <BellIcon size={16} />,
  },
  {
    id: "vault",
    get label() {
      return t("words.vault");
    },
    icon: <VaultIcon size={16} />,
  },
  {
    id: "access",
    get label() {
      return t("words.remoteAccess");
    },
    icon: <GlobeIcon size={16} />,
  },
  {
    id: "updates",
    get label() {
      return t("words.updates");
    },
    icon: <DownloadIcon size={16} />,
  },
  {
    id: "beta",
    get label() {
      return t("words.beta");
    },
    icon: <FlaskConicalIcon size={16} />,
  },
  {
    id: "usage-stats",
    get label() {
      return t("oldSettings.usageStats");
    },
    icon: <ActivityIcon size={16} />,
  },
];

type SaveSettings = (patch: Partial<Settings>) => Promise<boolean>;
const SettingsSave = createContext<SaveSettings>(async () => false);

export function SettingsDialog() {
  const pane = useApp((s) => s.settingsPane);
  const settings = useApp((s) => s.settings);
  const content = useRef<HTMLDivElement>(null);
  const overviewScroll = useRef(0);
  const previousPane = useRef(pane);
  const navigatePane = (settingsPane: string) => {
    if (pane === "overview") overviewScroll.current = content.current?.scrollTop ?? 0;
    useApp.setState({ settingsPane });
  };
  useLayoutEffect(() => {
    if (pane === "overview" && previousPane.current !== "overview" && content.current)
      content.current.scrollTop = overviewScroll.current;
    previousPane.current = pane;
  }, [pane]);
  const [apps, setApps] = useState(false);
  const [skills, setSkills] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const save: SaveSettings = async (patch) => {
    setPending(true);
    setError("");
    try {
      await saveSettings(patch);
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : t("oldSettings.saveSettingsFailed");
      setError(message);
      toast(message);
      return false;
    } finally {
      setPending(false);
    }
  };
  return (
    <SettingsSave.Provider value={save}>
      <Modal
        onClose={() => openDialog(null)}
        title={
          pane === "overview" ? (
            <span className="sr-only">{t("words.settings")}</span>
          ) : pane === "vault" ? (
            t("words.vault")
          ) : pane === "usage" ? (
            t("words.usage")
          ) : pane === "appearance" ? (
            t("words.appearance")
          ) : pane === "account" ? (
            t("words.account")
          ) : pane === "timezone" ? (
            t("oldSettings.timeZone")
          ) : pane === "models" ? (
            t("words.models")
          ) : (
            (PANES.find((p) => p.id === pane)?.label ?? t("words.settings"))
          )
        }
        onBack={pane !== "overview" ? () => navigatePane("overview") : undefined}
        className={`settings-modal h-[min(640px,calc(var(--screen-h)*0.88))] w-[min(880px,calc(var(--screen-w)*0.94))] ${pane === "appearance" ? "settings-appearance" : ""}`}
      >
        <div className="relative flex h-full min-h-0 flex-col sm:flex-row">
          <nav
            aria-label={t("oldSettings.categories")}
            className="settings-nav scroll-thin flex shrink-0 gap-1 overflow-x-auto border-b border-line p-2 pr-12 sm:block sm:w-[200px] sm:overflow-visible sm:border-r sm:border-b-0 sm:p-3"
          >
            {PANES.map((p) => (
              <button
                key={p.id}
                onClick={() => navigatePane(p.id)}
                aria-current={pane === p.id ? "page" : undefined}
                className={clsx(
                  "flex h-9 shrink-0 items-center gap-2.5 rounded-[10px] px-2.5 text-[14px] sm:w-full",
                  pane === p.id ? "bg-active" : "hover:bg-hover",
                )}
              >
                <span className="text-muted">{p.icon}</span>
                {p.label}
              </button>
            ))}
            <button
              onClick={() => setApps(true)}
              className="flex h-9 items-center gap-2.5 rounded-[10px] px-2.5 text-[14px] hover:bg-hover sm:w-full"
            >
              <PlugIcon size={16} className="text-muted" />
              {t("words.connectApps")}
            </button>
          </nav>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {pending && (
              <div role="status" className="shrink-0 px-4 py-2 text-[13px] text-muted">
                {t("words.saving")}
              </div>
            )}
            {error && (
              <div role="alert" className="shrink-0 px-4 py-2 text-[13px] text-danger">
                {t("oldSettings.couldntSave", { error })}
              </div>
            )}
            <div
              ref={content}
              key={pane}
              className="settings-content scroll-thin min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-5 sm:px-8 sm:py-6"
            >
              {!settings ? (
                <div role="status" className="grid h-32 place-items-center">
                  <Spinner />
                </div>
              ) : (
                <fieldset disabled={pending} className="min-w-0">
                  {pane === "overview" && (
                    <SettingsHome
                      s={settings}
                      onPane={navigatePane}
                      onApps={() => setApps(true)}
                      onSkills={() => setSkills(true)}
                    />
                  )}
                  {pane === "general" && <General s={settings} />}
                  {pane === "account" && <General s={settings} accountOnly />}
                  {pane === "timezone" && <TimeZoneSettings s={settings} />}
                  {pane === "models" && (
                    <Group>
                      <ModelRows s={settings} />
                    </Group>
                  )}
                  {pane === "computer" && <Computer s={settings} />}
                  {pane === "bots" && <BotsPane />}
                  {pane === "machines" && <MachinesPane save={save} />}
                  {pane === "mcp" && <McpServersPane />}
                  {pane === "permissions" && <Permissions s={settings} />}
                  {pane === "notifications" && <NotificationsPane />}
                  {pane === "vault" && <VaultPane />}
                  {pane === "access" && <RemoteAccessPane />}
                  {pane === "updates" && <UpdatesPane t3={<T3Version />} />}
                  {pane === "beta" && <Beta s={settings} />}
                  {pane === "usage-stats" && <UsageStatsPane />}
                  {pane === "usage" && <UsagePanel />}
                  {pane === "appearance" && <Appearance s={settings} />}
                </fieldset>
              )}
            </div>
          </div>
        </div>
      </Modal>
      {skills && <SkillsDialog onClose={() => setSkills(false)} />}
      {apps && <ConnectApps onClose={() => setApps(false)} onBack={() => setApps(false)} />}
    </SettingsSave.Provider>
  );
}

function SettingsHome({
  s,
  onApps,
  onSkills,
  onPane: pane,
}: {
  s: Settings;
  onApps: () => void;
  onSkills: () => void;
  onPane: (pane: string) => void;
}) {
  const save = useContext(SettingsSave);
  const timezone = s.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const rules = s.rules.alwaysAsk.length + s.rules.allowWithoutAsking.length;
  const [signingOut, setSigningOut] = useState(false);
  const voiceSettings = useVoiceSettings();
  const usagePeak = useUsagePeak();
  const update = useUpdateNotice();
  const signOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await signOutOfKinbot();
    } catch {
      setSigningOut(false);
      toast(t("oldSettings.signOutFailed"));
    }
  };
  return (
    <div className="settings-home pt-16">
      <Group>
        <button
          onClick={() => pane("account")}
          className="settings-home-row flex w-full items-center gap-3 px-5 py-4 text-left"
        >
          <span className="grid size-10 shrink-0 place-items-center rounded-full border border-line-strong bg-app text-[18px] font-semibold">
            {(s.userName || t("words.you"))[0].toUpperCase()}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[14.5px]">{s.userName || t("words.you")}</span>
            <span className="mt-0.5 block text-[13px] text-muted">{t("words.account")}</span>
          </span>
          <ChevronRightIcon size={20} className="shrink-0 text-muted" />
        </button>
        <SettingsHomeLink
          title={t("words.usage")}
          detail={usagePeak === null ? undefined : `${usagePeak}%`}
          onClick={() => pane("usage")}
        />
        <SettingsHomeLink
          title={t("words.vault")}
          description={t("oldSettings.vaultSub")}
          onClick={() => pane("vault")}
        />
      </Group>
      <Group>
        <SettingsHomeLink
          title={t("words.connectApps")}
          description={t("oldSettings.searchPlugins")}
          onClick={onApps}
        />
      </Group>
      <Group title={t("words.bot")}>
        <SettingsHomeLink
          title={t("words.permissions")}
          description={t("oldSettings.rulesSummary", {
            mode: s.autoReview !== false ? "Auto-review" : t("words.fullAccess"),
            rules,
          })}
          onClick={() => pane("permissions")}
        />
        <Row title={t("oldSettings.autoTimeZone")} desc={t("oldSettings.autoTimeZoneHint")}>
          <Switch
            checked={!s.timezone}
            onChange={(auto) => save({ timezone: auto ? "" : timezone })}
            label={t("oldSettings.autoTimeZone")}
          />
        </Row>
        <SettingsHomeLink
          title={t("oldSettings.timeZone")}
          detail={timezone}
          disabled={!s.timezone}
          onClick={() => pane("timezone")}
        />
        <SettingsHomeLink
          title={t("words.models")}
          description={t("oldSettings.modelsSub")}
          onClick={() => pane("models")}
        />
        <SettingsHomeLink title={t("words.bots")} description={t("oldSettings.botsSub")} onClick={() => pane("bots")} />
        <SettingsHomeLink title={t("oldSettings.botComputer")} onClick={() => pane("computer")} />
        <SettingsHomeLink
          title={t("words.machines")}
          description={t("oldSettings.machinesSub")}
          onClick={() => pane("machines")}
        />
        <SettingsHomeLink
          title={t("oldSettings.mcp")}
          description={t("oldSettings.mcpSub")}
          onClick={() => pane("mcp")}
        />
      </Group>
      <Group title={t("words.voice")}>
        <Row title={t("oldSettings.voiceLanguage")} desc={t("oldSettings.voiceLanguageHint")}>
          <Select
            label={t("oldSettings.voiceLanguage")}
            value={voiceSettings.lang}
            onChange={(lang) => saveVoiceSettings({ lang, voice: null })}
            options={voiceLanguageOptions()}
          />
        </Row>
        <T3DictationRow />
      </Group>
      <Group>
        <SettingsHomeLink
          title={t("words.appearance")}
          detail={`${s.theme === "system" ? t("words.system") : s.theme === "dark" ? t("words.dark") : t("words.light")} · ${paletteLabel(s.palette)}`}
          onClick={() => pane("appearance")}
        />
      </Group>
      <Group>
        <SettingsHomeLink
          title={t("words.notifications")}
          description={t("oldSettings.notificationsSub")}
          onClick={() => pane("notifications")}
        />
      </Group>
      <Group>
        <SettingsHomeLink
          title={t("words.remoteAccess")}
          description={t("oldSettings.remoteSub")}
          onClick={() => pane("access")}
        />
      </Group>
      <Group>
        <SettingsHomeLink title={t("words.skills")} onClick={onSkills} />
        <SettingsHomeLink
          title={t("words.updates")}
          detail={update ? t("oldSettings.available", { version: update.version }) : undefined}
          onClick={() => pane("updates")}
        />
        <SettingsHomeLink title={t("words.beta")} description={t("oldSettings.betaSub")} onClick={() => pane("beta")} />
        <SettingsHomeLink
          title={t("oldSettings.usageStats")}
          description={t("oldSettings.usageStatsSub")}
          onClick={() => pane("usage-stats")}
        />
      </Group>
      <Group>
        <SettingsHomeLink
          title={signingOut ? t("words.signingOut") : t("words.signOut")}
          disabled={signingOut}
          onClick={() => void signOut()}
        />
      </Group>
    </div>
  );
}

function SettingsHomeLink({
  title,
  description,
  detail,
  onClick,
  disabled = false,
}: {
  title: string;
  description?: string;
  detail?: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      disabled={disabled}
      onClick={onClick}
      className="settings-home-row flex w-full items-center gap-3 px-5 py-3.5 text-left hover:bg-hover"
    >
      <span className="min-w-0 flex-1">
        <span className="block text-[14.5px]">{title}</span>
        {description && <span className="mt-0.5 block text-[13px] leading-5 text-muted">{description}</span>}
      </span>
      {detail && <span className="min-w-0 truncate text-[14px] text-muted">{detail}</span>}
      <ChevronRightIcon size={18} className="shrink-0 text-muted" />
    </button>
  );
}

function General({ s, accountOnly = false }: { s: Settings; accountOnly?: boolean }) {
  const save = useContext(SettingsSave);
  const [name, setName] = useState(s.userName);
  useEffect(() => setName(s.userName), [s.userName]);
  const voiceSettings = useVoiceSettings();
  const knownTimezones = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  const tzs = [
    ...new Set([s.timezone, Intl.DateTimeFormat().resolvedOptions().timeZone, "UTC", ...knownTimezones]),
  ].filter(Boolean);
  const saveName = async () => {
    if (name.trim() !== s.userName && !(await save({ userName: name.trim() }))) setName(s.userName);
    else setName(name.trim());
  };
  return (
    <>
      <Group title={t("words.account")}>
        <Row title={t("oldSettings.yourName")} desc={t("oldSettings.yourNameHint")}>
          <input
            aria-label={t("oldSettings.yourName")}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={saveName}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
              if (e.key === "Escape") {
                e.stopPropagation();
                setName(s.userName);
              }
            }}
            placeholder={t("oldSettings.enterName")}
            className="settings-input w-48"
          />
        </Row>
      </Group>
      {!accountOnly && (
        <Group title={t("words.bot")}>
          <Row title={t("oldSettings.timezone")} desc={t("oldSettings.timezoneHint")}>
            <Select
              label={t("oldSettings.timezone")}
              value={s.timezone || ""}
              onChange={(v) => save({ timezone: v })}
              options={[["", t("oldSettings.computerDefault")], ...tzs.map((z): [string, string] => [z, z])]}
            />
          </Row>
          <ModelRows s={s} />
        </Group>
      )}
      {!accountOnly && (
        <Group title={t("words.voice")}>
          <Row title={t("oldSettings.voiceLanguage")} desc={t("oldSettings.voiceLanguageHint")}>
            <Select
              label={t("oldSettings.voiceLanguage")}
              value={voiceSettings.lang}
              onChange={(lang) => saveVoiceSettings({ lang, voice: null })}
              options={voiceLanguageOptions()}
            />
          </Row>
          <T3DictationRow />
        </Group>
      )}
    </>
  );
}

/** In General on desktop, and on their own as Models from the Settings overview (the only way in on a phone). */
function ModelRows({ s }: { s: Settings }) {
  const save = useContext(SettingsSave);
  return (
    <>
      <Row title={t("oldSettings.defaultModel")} desc={t("oldSettings.defaultModelHint")}>
        <ModelPicker value={s.defaultModel ?? defaultModel()} onChange={(m) => save({ defaultModel: m })} />
      </Row>
      <BackupModelRow />
      <AvatarDrawingModelRow s={s} />
    </>
  );
}

// RuleList, NotificationsPane, useEnvironment, EnvironmentError, T3Version, BETA_FEATURES, onOtherProfile and MODEL_LABELS
// are exported for the Settings page (components/kinbot/SettingsPage.tsx), which reuses them. Nothing else here changed.
export const MODEL_LABELS: Record<string, string> = {
  "gpt-live-transcribe": "gpt-live-transcribe (recommended)",
  "gpt-4o-transcribe": "gpt-4o-transcribe (phrase by phrase)",
};

/** Dictation through OpenAI or Gemini. The gateway keeps the key encrypted and never sends it back. */
function CloudDictationRows() {
  const [state, setState] = useState<CloudTranscription | null>(null);
  const [failed, setFailed] = useState(false);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  // What the menu shows: a provider can be picked before its key is saved and it can be turned on.
  const [picked, setPicked] = useState<CloudProvider | null | undefined>(undefined);
  useEffect(() => {
    cloudTranscription().then(setState, () => setFailed(true));
  }, []);
  const apply = async (patch: CloudTranscriptionPatch) => {
    setBusy(true);
    try {
      setState(await saveCloudTranscription(patch));
      return true;
    } catch (error) {
      toast(error instanceof Error ? error.message : t("words.couldntSave"));
      return false;
    } finally {
      setBusy(false);
    }
  };
  if (failed) return <Row title={t("oldSettings.cloud")} desc={t("oldSettings.cloudFailed")} />;
  if (!state) return null;
  const provider = picked === undefined ? state.provider : picked;
  return (
    <>
      <Row
        title={
          <span className="inline-flex items-center gap-2">
            {t("oldSettings.cloudRow")}
            <span className="rounded-full border border-line px-1.5 text-[11px] leading-[18px] text-muted">
              {t("words.beta")}
            </span>
          </span>
        }
        desc={t("oldSettings.cloudText")}
      >
        <Select<"" | CloudProvider>
          label={t("oldSettings.cloud")}
          value={provider ?? ""}
          onChange={(value) => {
            const next = value || null;
            setPicked(next);
            if (next === null || state.hasKey[next]) void apply({ provider: next });
          }}
          options={[
            ["", t("words.off")],
            ["openai", "OpenAI"],
            ["gemini", "Gemini"],
          ]}
        />
      </Row>
      {provider && (
        <Row
          title={t("oldSettings.apiKey", { provider: PROVIDER_LABELS[provider] })}
          desc={
            state.hasKey[provider]
              ? t("oldSettings.keySaved")
              : t("oldSettings.pasteKey", {
                  site: provider === "openai" ? "platform.openai.com" : "aistudio.google.com",
                })
          }
        >
          <form
            className="flex min-w-0 flex-wrap items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (!key.trim()) return;
              void apply({ apiKey: { provider, value: key }, provider }).then((ok) => {
                if (ok) setKey("");
              });
            }}
          >
            <input
              type="password"
              autoComplete="off"
              aria-label={t("oldSettings.apiKey", { provider: PROVIDER_LABELS[provider] })}
              value={key}
              onChange={(event) => setKey(event.target.value)}
              placeholder={state.hasKey[provider] ? "••••••••" : t("words.apiKey")}
              className="settings-input w-44"
            />
            <Pill type="submit" variant="soft" disabled={busy || !key.trim()}>
              {t("words.save")}
            </Pill>
            {state.hasKey[provider] && state.provider !== provider && (
              <Pill variant="ghost" disabled={busy} onClick={() => void apply({ apiKey: { provider, value: "" } })}>
                {t("words.remove")}
              </Pill>
            )}
          </form>
        </Row>
      )}
      {provider && state.provider === provider && (
        <Row
          title={t("oldSettings.transcriptionModel")}
          desc={provider === "openai" ? t("oldSettings.openaiModelText") : t("oldSettings.geminiModelText")}
        >
          <Select
            label={t("oldSettings.transcriptionModel")}
            value={state.models[provider]}
            onChange={(model) => void apply({ model })}
            options={state.options[provider].map((model) => [model, MODEL_LABELS[model] ?? model] as const)}
          />
        </Row>
      )}
    </>
  );
}

/** Only T3 Code servers that advertise transcription (0.1.8 nightly and later) offer this. */
function T3DictationRow() {
  const available = useApp((state) => state.runtimeFeatures.voiceTranscription);
  const voiceSettings = useVoiceSettings();
  if (!available) return null;
  return (
    <Row title={t("oldSettings.t3Transcribe")} desc={t("oldSettings.t3TranscribeText")}>
      <Switch
        checked={voiceSettings.t3}
        onChange={(t3) => saveVoiceSettings({ t3 })}
        label={t("oldSettings.t3Transcribe")}
      />
    </Row>
  );
}

function BackupModelRow() {
  const fallback = useApp((state) => state.fallbackModel);
  const many = useOrganizations((s) => manyOrganizations(s.list)); // (#306) off with two organizations or more
  const change = (selection: ModelSelection | null) =>
    saveFallbackModel(selection).catch((error) =>
      toast(error instanceof Error ? error.message : t("oldSettings.backupFailed")),
    );
  if (many) return null;
  return (
    <Row title={t("oldSettings.backupModel")} desc={t("oldSettings.backupText")}>
      <div className="backup-model-actions flex items-center gap-2">
        <ModelPicker value={fallback} onChange={(selection) => void change(selection)} />
        {fallback && (
          <Pill variant="ghost" onClick={() => void change(null)}>
            {t("words.turnOff")}
          </Pill>
        )}
      </div>
    </Row>
  );
}

/** Draws new avatar objects. Automatic is a fast model from what T3 offers; see lib/avatarDrawing. */
function AvatarDrawingModelRow({ s }: { s: Settings }) {
  const save = useContext(SettingsSave);
  const providers = useApp((state) => state.providers);
  const chosen = s.avatarDrawingModel ?? null;
  const automatic = fastDrawingModel(providers);
  const what = t("oldSettings.avatarWhat");
  return (
    <Row
      title={t("oldSettings.avatarModel")}
      desc={
        chosen
          ? t("oldSettings.avatarChosen", { what })
          : automatic
            ? t("oldSettings.avatarAuto", { what })
            : t("oldSettings.avatarNone", { what })
      }
    >
      <div className="backup-model-actions flex items-center gap-2">
        <ModelPicker value={chosen ?? automatic} onChange={(selection) => save({ avatarDrawingModel: selection })} />
        {chosen && (
          <Pill variant="ghost" onClick={() => save({ avatarDrawingModel: null })}>
            {t("words.automatic")}
          </Pill>
        )}
      </div>
    </Row>
  );
}

function TimeZoneSettings({ s }: { s: Settings }) {
  const save = useContext(SettingsSave);
  const zones = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : ["UTC"];
  const options = [...new Set([s.timezone, "UTC", ...zones])]
    .filter(Boolean)
    .map((zone): [string, string] => [zone, zone]);
  return (
    <Group>
      <Row title={t("oldSettings.timeZoneTitle")} desc={t("oldSettings.timezoneHint")}>
        <Select
          label={t("oldSettings.timeZone")}
          value={s.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone}
          onChange={(timezone) => save({ timezone })}
          options={options}
        />
      </Row>
    </Group>
  );
}

function Appearance({ s }: { s: Settings }) {
  const save = useContext(SettingsSave);
  const themes = [
    [
      "system",
      t("oldSettings.followSystem"),
      <svg width="28" height="28" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="2" />
        <path d="M12 3a9 9 0 0 1 0 18Z" fill="currentColor" />
      </svg>,
    ],
    ["light", t("words.light"), <SunIcon size={28} />],
    ["dark", t("words.dark"), <MoonIcon size={28} className="kin-icon-solid" />],
  ] satisfies [Settings["theme"], string, React.ReactNode][];
  const accents = [
    ["black", t("words.black")],
    ["bot", t("oldSettings.botColor")],
  ] satisfies [Settings["accent"], string][];
  const palette = s.palette ?? DEFAULT_PALETTE;
  return (
    <>
      <div className="appearance-panel">
        <div className="appearance-themes" role="radiogroup" aria-label={t("words.theme")}>
          {themes.map(([theme, label, icon]) => (
            <button key={theme} role="radio" aria-checked={s.theme === theme} onClick={() => save({ theme })}>
              <span className="appearance-tile">{icon}</span>
              <span>{label}</span>
            </button>
          ))}
        </div>
        <div className="appearance-palettes" role="radiogroup" aria-label={t("words.colors")}>
          {PALETTES.map((item) => {
            const dark = document.documentElement.classList.contains("dark");
            const [bg, accent] = (dark ? item.dark : item.light) ?? item.dark;
            return (
              <button
                key={item.id}
                role="radio"
                aria-checked={palette === item.id}
                onClick={() => save({ palette: item.id })}
              >
                <span className="appearance-tile appearance-swatch" style={{ background: bg }}>
                  <span style={{ background: accent }} />
                  {!item.light && <small>{t("oldSettings.darkOnly")}</small>}
                </span>
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
        <div className="appearance-accents" role="radiogroup" aria-label={t("words.accent")}>
          {accents.map(([accent, label]) => (
            <button key={accent} role="radio" aria-checked={s.accent === accent} onClick={() => save({ accent })}>
              <span className="appearance-tile">
                <span className={accent === "bot" ? "appearance-spectrum" : "appearance-black"} />
              </span>
              <span>{label}</span>
            </button>
          ))}
        </div>
      </div>
      <DeviceGroup />
    </>
  );
}

function DeviceGroup() {
  const [square, setSquare] = useState(squareCorners);
  const [full, setFull] = useState(fullscreenWanted);
  return (
    <Group title={t("words.thisDevice")}>
      <Row title={t("oldSettings.squareCorners")} desc={t("oldSettings.squareHint")}>
        <Switch
          checked={square}
          onChange={(next) => {
            setSquareCorners(next);
            setSquare(next);
          }}
          label={t("oldSettings.squareCorners")}
        />
      </Row>
      {fullscreenSupported() && (
        <Row title={t("oldSettings.fullScreen")} desc={t("oldSettings.fullScreenHint")}>
          <Switch
            checked={full}
            onChange={(next) => {
              setFullscreen(next);
              setFull(next);
            }}
            label={t("oldSettings.fullScreen")}
          />
        </Row>
      )}
    </Group>
  );
}

export function RuleList({
  title,
  desc,
  rules,
  onChange,
}: {
  title: string;
  desc: string;
  rules: string[];
  onChange: (r: string[]) => Promise<boolean>;
}) {
  const [editor, setEditor] = useState<"add" | number | null>(null);
  const [draft, setDraft] = useState("");
  const opener = useRef<HTMLButtonElement | null>(null);
  const placeholder =
    title === t("oldSettings.alwaysAsk") ? t("oldSettings.examplePurchases") : t("oldSettings.exampleEmails");
  const open = (button: HTMLButtonElement, index: "add" | number) => {
    opener.current = button;
    setDraft(index === "add" ? "" : rules[index]);
    setEditor(index);
  };
  const cancel = () => setEditor(null);
  useLayoutEffect(() => {
    if (editor !== null || !opener.current) return;
    opener.current.focus({ preventScroll: true });
    opener.current = null;
  }, [editor]);
  const commit = async () => {
    const value = draft.trim();
    if (editor === null || !value) return;
    const next = editor === "add" ? [...rules, value] : rules.map((rule, index) => (index === editor ? value : rule));
    if (await onChange(next)) setEditor(null);
  };
  const ruleEditor = (saveLabel: string) => (
    <RuleEditor
      draft={draft}
      setDraft={setDraft}
      commit={commit}
      cancel={cancel}
      placeholder={placeholder}
      saveLabel={saveLabel}
    />
  );
  return (
    <div className="mb-6">
      <div className="mb-2 flex items-end gap-3 pl-3.5">
        <div className="min-w-0 flex-1">
          <div className="text-[14.5px]">{title}</div>
          <div className="text-[13px] text-muted">{desc}</div>
        </div>
        <Pill
          variant="soft"
          onClick={(event) => open(event.currentTarget, "add")}
          disabled={editor !== null || rules.length >= 20}
        >
          {t("oldSettings.addRuleTitle")}
        </Pill>
      </div>
      <div className="settings-card overflow-hidden rounded-[18px]">
        {rules.length === 0 && editor !== "add" && (
          <p className="px-5 py-3.5 text-[14.5px] text-muted">{t("oldSettings.noRules")}</p>
        )}
        {rules.map((rule, index) => (
          <div key={index}>
            <div hidden={editor === index} className="group flex items-center gap-2 px-5 py-3.5 text-[14.5px]">
              <span className="settings-rule-text min-w-0 flex-1 whitespace-pre-wrap">{rule}</span>
              <IconButton
                className="settings-rule-actions"
                disabled={editor !== null}
                onClick={(event) => open(event.currentTarget, index)}
                aria-label={t("oldSettings.editRule")}
              >
                <PencilIcon size={14} />
              </IconButton>
              <IconButton
                className="settings-rule-actions"
                disabled={editor !== null}
                onClick={() => onChange(rules.filter((_, i) => i !== index))}
                aria-label={t("oldSettings.deleteRule")}
              >
                <TrashIcon size={14} />
              </IconButton>
            </div>
            {editor === index && ruleEditor(t("words.save"))}
          </div>
        ))}
        {editor === "add" && ruleEditor(t("words.addRule"))}
      </div>
    </div>
  );
}

function RuleEditor({
  draft,
  setDraft,
  commit,
  cancel,
  placeholder,
  saveLabel,
}: {
  placeholder: string;
  draft: string;
  setDraft: (v: string) => void;
  commit: () => void;
  cancel: () => void;
  saveLabel: string;
}) {
  const id = useId();
  return (
    <form
      className="settings-rule-editor flex flex-col gap-2.5 px-5 py-4"
      onSubmit={(event) => {
        event.preventDefault();
        commit();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        cancel();
      }}
    >
      <label htmlFor={id} className="text-[14.5px]">
        {t("oldSettings.appliesTo")}
      </label>
      <textarea
        id={id}
        aria-describedby={`${id}-hint`}
        autoFocus
        value={draft}
        maxLength={1000}
        onChange={(event) => setDraft(event.target.value)}
        placeholder={placeholder}
        rows={3}
        className="settings-input w-full resize-y py-2"
      />
      <p id={`${id}-hint`} className="text-[13px] text-muted">
        {t("oldSettings.ruleHint")}
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <Pill variant="soft" onClick={cancel}>
          {t("words.cancel")}
        </Pill>
        <Pill type="submit" disabled={!draft.trim()}>
          {saveLabel}
        </Pill>
      </div>
    </form>
  );
}

/** Why this device cannot enable push, in the order the browser hits the walls. */
function pushBlocker(status: PushDeviceStatus): string {
  if (!status.secure) return t("oldSettings.pushHttps");
  if (!status.supported) {
    const ios =
      /iPhone|iPad|iPod/.test(navigator.userAgent) ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    return ios ? t("oldSettings.pushIos") : t("oldSettings.pushUnsupported");
  }
  if (status.permission === "denied") return t("oldSettings.pushBlocked");
  return "";
}

export function NotificationsPane() {
  const [status, setStatus] = useState<PushDeviceStatus | null>(null);
  const [devices, setDevices] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const refresh = async () => {
    const device = await pushDeviceStatus();
    // On only when the gateway confirms it holds this endpoint: one it refused, forgot or can't be
    // asked about shows Off, and the switch can register it again.
    let registered = false;
    try {
      const response = await fetch(
        `/api/push${device.endpoint ? `?endpoint=${encodeURIComponent(device.endpoint)}` : ""}`,
        { cache: "no-store" },
      );
      if (response.ok) {
        const body = (await response.json()) as { devices?: unknown; registered?: unknown };
        if (typeof body.devices === "number") setDevices(body.devices);
        registered = body.registered === true;
      }
    } catch {
      /* the device count is informational */
    }
    setStatus({ ...device, subscribed: device.subscribed && registered });
  };
  useEffect(() => {
    void refresh();
  }, []);
  const enable = async () => {
    setBusy(true);
    setProblem("");
    const result = await enablePushNotifications();
    setBusy(false);
    if (!result.ok) setProblem(result.reason ?? t("oldSettings.pushEnableFailed"));
    await refresh();
  };
  const disable = async () => {
    setBusy(true);
    setProblem("");
    const result = await disablePushNotifications();
    setBusy(false);
    if (!result.ok) setProblem(result.reason ?? t("oldSettings.pushDisableFailed"));
    await refresh();
  };
  const test = async () => {
    setBusy(true);
    setProblem("");
    try {
      const response = await fetch("/api/push/test", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ endpoint: status?.endpoint }),
      });
      if (!response.ok) throw new Error(t("oldSettings.gatewayAnswered", { status: response.status }));
      const body = (await response.json()) as { sent?: unknown };
      toast(typeof body.sent === "number" && body.sent > 0 ? t("oldSettings.testSent") : t("oldSettings.testRefused"));
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };
  if (!status)
    return (
      <div role="status" className="grid h-32 place-items-center">
        <Spinner />
      </div>
    );
  const permission =
    status.permission === "granted"
      ? t("words.allowed")
      : status.permission === "denied"
        ? t("words.blocked")
        : status.permission === "default"
          ? t("oldSettings.notAsked")
          : t("words.notAvailable");
  const blocker = pushBlocker(status);
  return (
    <>
      <p className="mb-5 text-[13px] leading-6 text-muted">{t("oldSettings.pushIntro")}</p>
      {blocker && (
        <div role="status" className="mb-5 rounded-xl bg-active p-3.5 text-[13px] leading-5 text-muted">
          {blocker}
        </div>
      )}
      <Group title={t("words.thisDevice")}>
        <Row
          title={t("oldSettings.pushRow")}
          desc={
            !status.secure || !status.supported
              ? t("oldSettings.pushNo")
              : status.subscribed
                ? t("oldSettings.pushOn")
                : t("oldSettings.pushOff")
          }
        >
          <Switch
            checked={status.subscribed}
            disabled={busy || !status.supported || !status.secure || status.permission === "denied"}
            describedBy={problem ? "push-problem" : undefined}
            onChange={(on) => void (on ? enable() : disable())}
            label={t("oldSettings.pushToggle")}
          />
        </Row>
        <Row
          title={t("words.permission")}
          desc={status.permission === "denied" ? t("oldSettings.allowBrowser") : t("oldSettings.browserPermission")}
        >
          <span className="text-[13px] text-muted">{permission}</span>
        </Row>
        <Row title={t("words.devices")} desc={t("oldSettings.devicesHint")}>
          <span className="text-[13px] text-muted">{devices ?? "—"}</span>
        </Row>
        {status.subscribed && (
          <Row title={t("oldSettings.testNotification")} desc={t("oldSettings.testHint")}>
            <Pill
              variant="soft"
              disabled={busy || status.permission !== "granted"}
              aria-describedby={problem ? "push-problem" : undefined}
              onClick={() => void test()}
            >
              {t("oldSettings.sendTest")}
            </Pill>
          </Row>
        )}
      </Group>
      <div
        id="push-problem"
        role="alert"
        aria-live="assertive"
        className={problem ? "mb-5 rounded-xl bg-danger/10 p-3.5 text-[13px] leading-5 text-danger" : "sr-only"}
      >
        {problem}
      </div>
      {status.supported && status.secure && !status.subscribed && (
        <p className="text-[12.5px] leading-5 text-muted">{t("oldSettings.pushRefused")}</p>
      )}
    </>
  );
}

function Permissions({ s }: { s: Settings }) {
  const save = useContext(SettingsSave);
  const rules = s.rules ?? { alwaysAsk: [], allowWithoutAsking: [] };
  return (
    <>
      <Group>
        <Row title={t("oldSettings.approvals")} desc={t("oldSettings.approvalsHint")}>
          <Select
            label={t("oldSettings.approvals")}
            value={s.autoReview !== false ? "auto" : "full"}
            onChange={(v) => save({ autoReview: v === "auto" })}
            options={[
              ["auto", "Auto-review"],
              ["full", t("words.fullAccess")],
            ]}
          />
        </Row>
        <Row title={t("oldSettings.chatsPermissions")} desc={t("oldSettings.chatsPermissionsHint")}>
          <Switch
            checked={s.chatPermissions !== false}
            onChange={(v) => save({ chatPermissions: v })}
            label={t("oldSettings.chatsPermissions")}
          />
        </Row>
      </Group>
      <AccessPerBot />
      {/* Each bot's own level */}
      <RuleList
        title={t("oldSettings.alwaysAsk")}
        desc={t("oldSettings.alwaysAskHint")}
        rules={rules.alwaysAsk}
        onChange={(r) => save({ rules: { ...rules, alwaysAsk: r } })}
      />
      <RuleList
        title={t("oldSettings.allowWithout")}
        desc={t("oldSettings.allowWithoutHint")}
        rules={rules.allowWithoutAsking}
        onChange={(r) => save({ rules: { ...rules, allowWithoutAsking: r } })}
      />
      <p className="permissions-boundary">{t("oldSettings.rulesNote")}</p>
    </>
  );
}

/** Experimental features, each with its own switch. Saved on the server: they change what Bots get. */
export const BETA_FEATURES = [
  {
    key: "projects",
    get title() {
      return t("oldSettings.projectsBoard");
    },
    get desc() {
      return t("oldSettings.projectsBoardText");
    },
  },
  {
    key: "roomFolder",
    get title() {
      return t("settings.row.beta.roomFolder");
    },
    get desc() {
      return t("settings.row.beta.roomFolder.help");
    },
  },
  {
    key: "settleBotThreads",
    get title() {
      return t("oldSettings.settle");
    },
    get desc() {
      return t("oldSettings.settleText");
    },
  },
  {
    key: "profiles",
    get title() {
      return t("oldSettings.userProfiles");
    },
    get desc() {
      return t("oldSettings.userProfilesText");
    },
  },
] as const;
/** The other profiles answer at <id>.kinbot.localhost; only the default profile turns profiles on or off. */
export const onOtherProfile = () => location.hostname.endsWith(".kinbot.localhost");

function Beta({ s }: { s: Settings }) {
  const save = useContext(SettingsSave);
  const beta: Settings["beta"] = s.beta ?? { projects: false };
  return (
    <>
      <p className="mb-4 text-[13px] text-muted">{t("oldSettings.betaIntro")}</p>
      <Group>
        {BETA_FEATURES.filter((f) => f.key !== "profiles" || !onOtherProfile()).map((f) => (
          <Row
            key={f.key}
            title={
              <span className="inline-flex items-center gap-2">
                {f.title}
                <span className="rounded-full border border-line px-1.5 text-[11px] leading-[18px] text-muted">
                  {t("words.beta")}
                </span>
              </span>
            }
            desc={f.desc}
          >
            <Switch
              checked={beta[f.key] === true}
              onChange={(v) => save({ beta: { ...beta, [f.key]: v } })}
              label={f.title}
            />
          </Row>
        ))}
      </Group>
      <Group title={t("oldSettings.cloud")}>
        <CloudDictationRows />
      </Group>
    </>
  );
}

type Environment = { label: string; serverVersion: string; protocol: string };
type EnvironmentState = { kind: "loading" } | { kind: "ready"; value: Environment } | { kind: "error" };

export function useEnvironment() {
  const [state, setState] = useState<EnvironmentState>({ kind: "loading" });
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setState({ kind: "loading" });
    t3http<unknown>("/.well-known/t3/environment", { signal: controller.signal })
      .then((value) => {
        if (!value || typeof value !== "object") throw new Error(t("oldSettings.missingComputer"));
        const label = "label" in value && typeof value.label === "string" ? value.label : t("words.server");
        const serverVersion =
          "serverVersion" in value && typeof value.serverVersion === "string"
            ? value.serverVersion
            : t("words.notReported");
        const protocol =
          "orchestrationProtocolVersion" in value &&
          (typeof value.orchestrationProtocolVersion === "string" ||
            typeof value.orchestrationProtocolVersion === "number")
            ? String(value.orchestrationProtocolVersion)
            : t("words.notReported");
        if (!controller.signal.aborted) setState({ kind: "ready", value: { label, serverVersion, protocol } });
      })
      .catch(() => {
        if (!controller.signal.aborted) setState({ kind: "error" });
      });
    return () => controller.abort();
  }, [attempt]);
  return { state, retry: () => retry((n) => n + 1) };
}

export function EnvironmentError({ retry }: { retry: () => void }) {
  return (
    <div
      role="alert"
      className="mb-4 flex flex-wrap items-center gap-3 rounded-xl bg-danger/10 p-3.5 text-[13px] text-danger"
    >
      <span className="flex-1">{t("oldSettings.computerFailed")}</span>
      <Pill variant="soft" onClick={retry}>
        {t("words.retry")}
      </Pill>
    </div>
  );
}

function Computer({ s }: { s: Settings }) {
  const { state, retry } = useEnvironment();
  const botsRoot = useApp((s) => s.botsRoot);
  const connection = useApp((s) => s.connection);
  return (
    <>
      {state.kind === "error" && <EnvironmentError retry={retry} />}
      <Group title={t("oldSettings.botsComputer")}>
        <Row
          title={state.kind === "ready" ? state.value.label : t("words.server")}
          desc={t("oldSettings.sharedComputer")}
        >
          <span
            className={clsx(
              "shrink-0 rounded-full px-2.5 py-1 text-[12px]",
              connection === "open" ? "bg-success/15 text-success" : "bg-attention/15 text-attention",
            )}
          >
            {connection === "open"
              ? t("words.connected")
              : connection === "connecting"
                ? t("words.connecting")
                : t("words.disconnected")}
          </span>
        </Row>
        <Row title={t("oldSettings.botsFolder")} desc={botsRoot || t("words.notReported")} />
        <Row
          title={t("oldSettings.runtime")}
          desc={
            state.kind === "loading"
              ? t("words.loading")
              : state.kind === "ready"
                ? state.value.serverVersion
                : t("words.unavailable")
          }
        />
      </Group>
      <RemoteDesktop desktop={s.desktop ?? null} />
    </>
  );
}

/** A desktop the Bots share (for example noVNC), shown in the Computer view instead of T3's browser. */
function RemoteDesktop({ desktop }: { desktop: Settings["desktop"] }) {
  const save = useContext(SettingsSave);
  const [url, setUrl] = useState(desktop?.url ?? "");
  const [howTo, setHowTo] = useState(desktop?.howTo ?? "");
  useEffect(() => {
    setUrl(desktop?.url ?? "");
    setHowTo(desktop?.howTo ?? "");
  }, [desktop?.url, desktop?.howTo]);
  const changed = url.trim() !== (desktop?.url ?? "") || howTo.trim() !== (desktop?.howTo ?? "");
  return (
    <Group title={t("oldSettings.remoteDesktop")}>
      <div className="space-y-3 px-4 py-3.5 text-[13px]">
        <p className="text-muted">{t("oldSettings.remoteDesktopText")}</p>
        <input
          aria-label={t("oldSettings.remoteAddress")}
          type="url"
          inputMode="url"
          autoComplete="off"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://my-server.ts.net:6080/vnc.html?autoconnect=1&resize=scale" // i18n-ok
          className="h-9 w-full rounded-lg border border-line bg-elevated px-2.5 outline-none"
        />
        <textarea
          aria-label={t("oldSettings.remoteHow")}
          value={howTo}
          onChange={(e) => setHowTo(e.target.value)}
          rows={4}
          placeholder={t("oldSettings.remoteHowExample")}
          className="w-full rounded-lg border border-line bg-elevated px-2.5 py-2 outline-none"
        />
        <div className="flex gap-2">
          <Pill
            variant="soft"
            disabled={!url.trim() || !changed}
            onClick={() => void save({ desktop: { url: url.trim(), howTo: howTo.trim() } })}
          >
            {t("words.save")}
          </Pill>
          {desktop && (
            <Pill variant="soft" onClick={() => void save({ desktop: null })}>
              {t("oldSettings.useT3Browser")}
            </Pill>
          )}
        </div>
      </div>
    </Group>
  );
}

/** Settings → Bots: every Bot and its folder; projects can become Bots here, and Bots made from projects can turn back. */
function BotsPane() {
  const bots = useApp((s) => s.bots);
  const list = Object.values(bots).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const [importing, setImporting] = useState(false);
  // The ZIP dialog is a sibling modal; bring focus back to the row that opened it.
  const importTrigger = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const importDescription = useId();
  useEffect(() => {
    if (importing || !returnFocus.current) return;
    returnFocus.current = false;
    importTrigger.current?.focus({ preventScroll: true });
  }, [importing]);
  return (
    <>
      <Group>
        <button
          onClick={() => openDialog("adopt-project")}
          className="settings-adopt flex w-full items-center gap-3 px-5 py-3.5 text-left hover:bg-hover"
        >
          <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-active">
            <FolderGit2Icon size={17} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[14.5px]">{t("oldSettings.fromProject")}</span>
            <span className="mt-0.5 block text-[13px] text-muted">{t("oldSettings.fromProjectText")}</span>
          </span>
          <ChevronRightIcon size={18} className="shrink-0 text-muted" />
        </button>
        {/* Same ZIP flow as New Bot's Import Bot…, so both entry points share the dialog. */}
        <button
          ref={importTrigger}
          type="button"
          aria-label={t("oldSettings.importZip")}
          aria-describedby={importDescription}
          onClick={() => {
            returnFocus.current = true;
            setImporting(true);
          }}
          className="settings-import flex min-h-11 w-full items-center gap-3 border-t border-line px-5 py-3.5 text-left hover:bg-hover"
        >
          <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-xl bg-active">
            <UploadIcon size={17} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[14.5px]">{t("oldSettings.importBot")}</span>
            <span id={importDescription} className="mt-0.5 block text-[13px] leading-5 text-muted">
              {t("oldSettings.importText")}
            </span>
          </span>
          <ChevronRightIcon size={18} aria-hidden="true" className="shrink-0 text-muted" />
        </button>
      </Group>
      <Group title={t("oldSettings.yourBots")}>
        {list.length === 0 ? (
          <Row title={t("words.noBotsYet")} />
        ) : (
          list.map((bot) => (
            <div key={bot.slug} className="settings-bot-row flex items-center gap-3 px-5 py-3">
              <span className="grid size-8 shrink-0 place-items-center overflow-hidden">
                <Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={32} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 text-[14.5px]">
                  <span className="truncate">{bot.name}</span>
                  {bot.adopted && (
                    <span className="shrink-0 rounded-full bg-active px-2 py-0.5 text-[11.5px] text-muted">
                      {t("oldSettings.fromAProject")}
                    </span>
                  )}
                </div>
                <div className="mt-0.5 truncate font-mono text-[12px] text-muted" title={bot.workspaceRoot}>
                  {bot.workspaceRoot}
                </div>
              </div>
              {bot.adopted && (
                <Pill variant="soft" onClick={() => openDialog({ kind: "delete-bot", slug: bot.slug })}>
                  {t("oldSettings.plainProject")}
                </Pill>
              )}
            </div>
          ))
        )}
      </Group>
      {importing && <BotImportPreview onClose={() => setImporting(false)} onComplete={() => setImporting(false)} />}
    </>
  );
}

export function T3Version() {
  const { state, retry } = useEnvironment();
  return (
    <>
      {state.kind === "error" && <EnvironmentError retry={retry} />}
      <Row
        title={t("words.engine")}
        desc={
          state.kind === "loading"
            ? t("words.loading")
            : state.kind === "ready"
              ? t("oldSettings.serverProtocol", { version: state.value.serverVersion, protocol: state.value.protocol })
              : t("words.unavailable")
        }
      >
        <BotIcon size={15} className="shrink-0 text-muted" />
      </Row>
    </>
  );
}
