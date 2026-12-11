// Settings › Appearance (delivery 8, then issue #118): the light/dark/system choice, the theme gallery (presets, your
// own, New theme, Import and Export), Shape and type, and the accent. Opening a theme in the editor replaces the page's
// body: the editor lives inside Settings, never over the chat. Every control saves where it stands.
import { useEffect, useState, useContext } from "react";
import { fullscreenSupported, fullscreenWanted, setFullscreen } from "../../lib/fullscreen";
import { newTheme, type KinbotTheme } from "../../../../shared/theme.mts";
import { PRESET_IDS } from "../../../../shared/theme-presets.mts";
import { startTheme } from "../../lib/kinbot/themeEditor";
import { themeById, useThemes } from "../../lib/kinbot/themeStore";
import { useThemeUi } from "../../lib/kinbot/themeUi";
import { useNarrow } from "../../lib/kinbot/useNarrow";
import type { Settings } from "../../lib/types";
import { saveSettings, setSidebarCompact, useApp } from "../../store";
import { CheckIcon, MonitorIcon, MoonIcon, SunIcon, type IconComponent } from "../../icons";
import { t } from "../../lib/i18n";
import { botTokens } from "../../lib/kinbot/botTokens";
import { Avatar } from "../Avatar";
import {
  entryOf,
  FieldStatus,
  SegmentedSetting,
  SettingsCard,
  SettingsView,
  SwitchSetting,
  useRowMatch,
} from "./SettingRows";
import { Highlight } from "./Highlight";
import { IconTile } from "./SettingsKit";
import { KinbotMark } from "./KinbotMark";
import { ThemeEditor } from "./ThemeEditor";
import { ThemeExport } from "./ThemeExport";
import { ThemeGallery } from "./ThemeGallery";
import { ThemeImport } from "./ThemeImport";
import { ShapeRows } from "./ThemeShape";
import { useFieldSave } from "./useFieldSave";

const themes = (): readonly [Settings["theme"], string, IconComponent][] => [
  ["system", t("settings.appearance.theme.system"), MonitorIcon],
  ["dark", t("settings.appearance.theme.dark"), MoonIcon],
  ["light", t("settings.appearance.theme.light"), SunIcon],
];
const accents = (): readonly (readonly [Settings["accent"], string])[] => [
  ["bot", t("settings.appearance.accent.bot")],
  ["black", t("settings.appearance.accent.neutral")],
];

/**
 * A small window in the colours the page wears right now ("34 · Settings · Appearance"): your bots' faces down the side, a
 * message, and a card with the page's two buttons. It reads the same tokens as the app, so a change shows in it at once.
 * Decoration only: its words are a sample, and the bots are yours.
 */
function AppearancePreview() {
  const bots = useApp((state) => state.bots);
  const shown = Object.values(bots)
    .filter((bot) => !bot.hidden)
    .slice(0, 3);
  const lead = shown[0];
  return (
    <div
      role="img"
      aria-label={t("settings.appearance.preview")}
      data-appearance-preview
      className="kin-look mb-5 flex overflow-hidden rounded-[20px] border border-line bg-surface-raised"
    >
      <div className="kin-look-rail flex w-[148px] shrink-0 flex-col gap-3 border-r border-line p-4 max-sm:hidden">
        {shown.length === 0 && <KinbotMark size={28} />}
        {shown.map((bot) => (
          <div key={bot.slug} className="flex items-center gap-2.5 text-[13px] font-medium">
            <Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={22} state="idle" />
            <span className="truncate">{bot.name}</span>
          </div>
        ))}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-3.5 p-4">
        <span className="kin-look-bubble self-end rounded-2xl bg-fill-2 px-4 py-2.5 text-[13px]">
          {t("settings.appearance.preview.question")}
        </span>
        <div className="flex items-start gap-3">
          {lead && <Avatar shape={lead.shape} color={lead.color} picture={lead.avatarImage} size={28} state="idle" />}
          <div className="min-w-0 flex-1">
            <p className="text-[13px]">{t("settings.appearance.preview.answer")}</p>
            <div className="mt-2 flex h-1.5 max-w-[240px] gap-1 overflow-hidden rounded-full">
              {(shown.length ? shown : [null, null, null]).map((bot, index) => (
                <span
                  key={bot?.slug ?? index}
                  className="h-full flex-1 rounded-full"
                  style={{ background: bot ? botTokens(bot.color)["--bot-fill"] : "var(--bot)" }}
                />
              ))}
            </div>
            <div className="mt-3 flex gap-2">
              <span className="kin-look-primary inline-flex h-8 items-center rounded-lg bg-bot px-3 text-[12.5px] font-semibold text-on-bot">
                {t("settings.appearance.preview.primary")}
              </span>
              <span className="inline-flex h-8 items-center rounded-lg border border-line-strong px-3 text-[12.5px]">
                {t("settings.appearance.preview.quiet")}
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** A group of picture buttons that is one choice: it shows the pick at once and saves it. */
function Tiles<T extends string>({
  label,
  className,
  value,
  save,
  children,
}: {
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
    <div className="relative">
      <div className={className} role="radiogroup" aria-label={label}>
        {children((next) => {
          setPicked(next);
          void field.run(() => save(next)).then((ok) => ok && setPicked(null));
        }, shown)}
      </div>
      {field.state.kind !== "idle" && (
        <div className="absolute -top-8 right-0">
          <FieldStatus field={field} />
        </div>
      )}
    </div>
  );
}

type Editing = { initial: KinbotTheme; saved: KinbotTheme | null };

function AccentSetting({ settings }: { settings: Settings }) {
  return (
    <SegmentedSetting
      id="appearance.accent"
      label={entryOf("appearance.accent").label}
      value={settings.accent}
      options={accents()}
      save={(accent) => saveSettings({ accent })}
    />
  );
}

export function AppearanceSection({ settings }: { settings: Settings }) {
  const { query } = useContext(SettingsView);
  const modeHit = useRowMatch("appearance.theme");
  const compact = useApp((state) => state.sidebarCompact);
  const [full, setFull] = useState(fullscreenWanted);
  const narrow = useNarrow();
  const items = useThemes((s) => s.items);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState<KinbotTheme | null>(null);
  const [arrived, setArrived] = useState<string | null>(null);
  const taken = (id: string) =>
    items.some((item) => item.theme.id === id) || (PRESET_IDS as readonly string[]).includes(id);
  const dark = document.documentElement.classList.contains("dark");

  // The page widens its column while the editor is open.
  useEffect(() => {
    useThemeUi.setState({ editing: !!editing });
    return () => useThemeUi.setState({ editing: false });
  }, [editing]);

  const close = () => setEditing(null);
  const edit = (initial: KinbotTheme, isNew: boolean) =>
    setEditing({ initial, saved: isNew ? null : (themeById(initial.id) ?? null) });

  if (editing)
    return (
      <>
        <ThemeEditor
          key={editing.initial.id}
          initial={editing.initial}
          saved={editing.saved}
          settings={settings}
          onClose={close}
          onExport={setExporting}
          onSaved={(theme) => {
            close();
            setArrived(theme.id);
            window.setTimeout(() => setArrived(null), 1200);
          }}
        />
        {exporting && <ThemeExport theme={exporting} onClose={() => setExporting(null)} />}
      </>
    );

  return (
    <>
      <AppearancePreview />
      <section
        data-setting="appearance.theme"
        data-match={modeHit || undefined}
        aria-label={entryOf("appearance.theme").label}
        className={modeHit ? "mb-7 rounded-[16px] bg-bot-bg p-2.5" : "mb-7"}
      >
        {/* The three cards speak for themselves; the row's name shows when a search lands on it. */}
        <div className={modeHit ? "mb-2 pl-1" : "sr-only"}>
          <h3 className="text-[15.5px] leading-6 font-semibold">
            <Highlight text={entryOf("appearance.theme").label} query={modeHit ? query : null} />
          </h3>
          <p className="text-[12.5px] text-text-subtle">
            <Highlight text={entryOf("appearance.theme").helper} query={modeHit ? query : null} />
          </p>
        </div>
        <Tiles
          label={entryOf("appearance.theme").label}
          className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] gap-3"
          value={settings.theme}
          save={(theme) => saveSettings({ theme })}
        >
          {(pick, shown) =>
            themes().map(([theme, label, Icon]) => (
              <button
                key={theme}
                type="button"
                role="radio"
                aria-checked={shown === theme}
                data-picked={shown === theme}
                onClick={() => pick(theme)}
                className="kin-mode-card flex min-h-14 items-center gap-3 rounded-2xl border border-line bg-surface-raised px-3.5 text-left"
              >
                <IconTile>
                  <Icon size={18} />
                </IconTile>
                <span className="min-w-0 flex-1 truncate text-[14px] font-medium">{label}</span>
                <span className="kin-mode-radio" aria-hidden="true">
                  {shown === theme && <CheckIcon size={13} />}
                </span>
              </button>
            ))
          }
        </Tiles>
      </section>
      <ThemeGallery
        settings={settings}
        actions={{
          onNew: () => edit(startTheme(settings.palette, dark ? "dark" : "light", taken), true),
          onImport: () => setImporting(true),
          onExport: setExporting,
          onEdit: edit,
          arrived,
        }}
      />
      {narrow ? (
        <>
          <section aria-label={t("settings.appearance.details")} className="mb-7">
            <details className="kin-disclosure kin-shape-details">
              <summary>{t("settings.appearance.details.phone")}</summary>
              <div className="settings-card mt-2 overflow-hidden rounded-[16px]">
                <ShapeRows settings={settings} />
              </div>
            </details>
          </section>
          <SettingsCard title={t("settings.appearance.buttons")}>
            <AccentSetting settings={settings} />
          </SettingsCard>
        </>
      ) : (
        <SettingsCard title={t("settings.appearance.details")} hint={t("settings.appearance.details.hint")}>
          <ShapeRows settings={settings} />
          <AccentSetting settings={settings} />
        </SettingsCard>
      )}
      <SettingsCard title={t("settings.appearance.device")} hint={t("settings.appearance.device.hint")}>
        <SegmentedSetting
          id="appearance.sidebar"
          label={entryOf("appearance.sidebar").label}
          value={compact ? "collapsed" : "expanded"}
          options={[
            ["collapsed", t("settings.appearance.sidebar.collapsed")],
            ["expanded", t("settings.appearance.sidebar.expanded")],
          ]}
          save={async (next) => setSidebarCompact(next === "collapsed")}
        />
        {fullscreenSupported() && (
          <SwitchSetting
            id="appearance.fullscreen"
            label={entryOf("appearance.fullscreen").label}
            checked={full}
            save={async (next) => {
              setFullscreen(next);
              setFull(next);
            }}
          />
        )}
      </SettingsCard>
      {importing && (
        <ThemeImport
          onClose={() => setImporting(false)}
          onAdded={(theme) => {
            setImporting(false);
            setArrived(theme.id);
            window.setTimeout(() => setArrived(null), 1200);
          }}
        />
      )}
      {exporting && <ThemeExport theme={exporting} onClose={() => setExporting(null)} />}
    </>
  );
}

export { newTheme };
