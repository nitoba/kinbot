// Settings › Appearance (delivery 8, then issue #118): the light/dark/system choice, the theme gallery (presets, your
// own, New theme, Import and Export), Shape and type, and the accent. Opening a theme in the editor replaces the page's
// body: the editor lives inside Settings, never over the chat. Every control saves where it stands.
import { useEffect, useState, useContext } from "react";
import { fullscreenSupported, fullscreenWanted, setFullscreen } from "../../lib/fullscreen";
import { newTheme, type KinbotTheme } from "../../../../shared/theme.mts";
import { PRESET_IDS } from "../../../../shared/theme-presets.mts";
import { setShowAll, useSidebarGrowth } from "../../lib/kinbot/sidebarGrowth";
import { forgetPreviews } from "../../lib/kinbot/linkPreviews";
import { startTheme } from "../../lib/kinbot/themeEditor";
import { themeById, useThemes } from "../../lib/kinbot/themeStore";
import { useThemeUi } from "../../lib/kinbot/themeUi";
import { useNarrow } from "../../lib/kinbot/useNarrow";
import type { Settings } from "../../lib/types";
import { saveSettings, setSidebarCompact, useApp } from "../../store";
import { MonitorIcon, MoonIcon, SunIcon, type IconComponent } from "../../icons";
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
import { Choice } from "./SettingsKit";
import { KinbotMark } from "./KinbotMark";
import { ThemeEditor } from "./ThemeEditor";
import { ThemeExport } from "./ThemeExport";
import { ThemeGallery } from "./ThemeGallery";
import { CHAT_WIDTHS, setChatWidth, useChatWidth } from "../../lib/kinbot/chatWidth";
import { TextSizeCard } from "./SettingsTextSize";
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
    <div role="img" aria-label={t("settings.appearance.preview")} data-appearance-preview className="kin-look">
      <div className="kin-look-rail">
        {shown.length === 0 && <KinbotMark size={28} />}
        {shown.map((bot, index) => (
          <div key={bot.slug} data-on={index === 0 || undefined} className="kin-look-bot">
            <Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={28} state="idle" />
            <span className="truncate">{bot.name}</span>
          </div>
        ))}
      </div>
      <div className="kin-look-chat">
        <span className="kin-look-bubble">{t("settings.appearance.preview.question")}</span>
        <div className="flex items-start gap-3.5">
          {lead && <Avatar shape={lead.shape} color={lead.color} picture={lead.avatarImage} size={34} state="happy" />}
          <div className="min-w-0 flex-1">
            <p className="text-[14px] leading-5">{t("settings.appearance.preview.answer")}</p>
            <div className="kin-look-bars">
              {(shown.length ? shown : [null, null, null]).map((bot, index) => (
                <span
                  key={bot?.slug ?? index}
                  style={{ flex: 3 - index, background: bot ? botTokens(bot.color)["--bot-fill"] : "var(--bot)" }}
                />
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              <span className="kin-look-primary kf-btn" data-pill="primary">
                {t("settings.appearance.preview.primary")}
              </span>
              <span className="kf-btn" data-pill="soft">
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

const sides = (): readonly (readonly [NonNullable<Settings["messageSides"]>, string])[] => [
  ["split", t("settings.appearance.sides.split")],
  ["left", t("settings.appearance.sides.left")],
  ["right", t("settings.appearance.sides.right")],
];
/** Whose messages sit on which side, in chats, rooms and topics. */
function MessageSidesSetting({ settings }: { settings: Settings }) {
  return (
    <SegmentedSetting
      id="appearance.sides"
      label={entryOf("appearance.sides").label}
      value={settings.messageSides ?? "split"}
      options={sides()}
      save={(messageSides) => saveSettings({ messageSides })}
    />
  );
}

function ChatWidthSetting() {
  return (
    <SegmentedSetting
      id="appearance.width"
      label={entryOf("appearance.width").label}
      value={useChatWidth()}
      options={CHAT_WIDTHS.map((id) => [id, t(`settings.appearance.width.${id}`)] as const)}
      save={async (width) => setChatWidth(width)}
    />
  );
}

/** (#302) For every device, like the rest of Details: off, the gateway fetches no page for a reply's links. */
function LinkPreviewsSetting({ settings }: { settings: Settings }) {
  return (
    <SwitchSetting
      id="appearance.link-previews"
      label={entryOf("appearance.link-previews").label}
      checked={settings.linkPreviews !== false}
      save={async (linkPreviews) => {
        await saveSettings({ linkPreviews });
        forgetPreviews();
      }}
    />
  );
}

export function AppearanceSection({ settings }: { settings: Settings }) {
  const { query } = useContext(SettingsView);
  const modeHit = useRowMatch("appearance.theme");
  const compact = useApp((state) => state.sidebarCompact);
  const showAll = useSidebarGrowth((state) => state.showAll);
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
        className={modeHit ? "-m-2.5 mb-[22px] rounded-[22px] bg-bot-bg p-2.5" : "mb-8"}
      >
        {/* The three cards speak for themselves; the row's name shows when a search lands on it. */}
        <div className={modeHit ? "mb-2 pl-1" : "sr-only"}>
          <h3 className="kf-section-title">
            <Highlight text={entryOf("appearance.theme").label} query={modeHit ? query : null} />
          </h3>
          <p className="kf-section-hint">
            <Highlight text={entryOf("appearance.theme").helper} query={modeHit ? query : null} />
          </p>
        </div>
        <Tiles
          label={entryOf("appearance.theme").label}
          className="kin-choices"
          value={settings.theme}
          save={(theme) => saveSettings({ theme })}
        >
          {(pick, shown) =>
            themes().map(([theme, label, Icon]) => (
              <Choice
                key={theme}
                data-picked={shown === theme}
                icon={<Icon size={19} />}
                title={label}
                checked={shown === theme}
                onSelect={() => pick(theme)}
              />
            ))
          }
        </Tiles>
      </section>
      <TextSizeCard settings={settings} />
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
          <section aria-label={t("settings.appearance.details")} className="mb-8">
            <details className="kin-disclosure kin-shape-details">
              <summary>{t("settings.appearance.details.phone")}</summary>
              <div className="kf-rows settings-card mt-2">
                <ShapeRows settings={settings} />
              </div>
            </details>
          </section>
          <SettingsCard title={t("settings.appearance.buttons")}>
            <AccentSetting settings={settings} />
            <MessageSidesSetting settings={settings} />
            <LinkPreviewsSetting settings={settings} />
          </SettingsCard>
        </>
      ) : (
        <SettingsCard title={t("settings.appearance.details")} hint={t("settings.appearance.details.hint")}>
          <ShapeRows settings={settings} />
          <AccentSetting settings={settings} />
          <MessageSidesSetting settings={settings} />
          <LinkPreviewsSetting settings={settings} />
        </SettingsCard>
      )}
      <SettingsCard title={t("settings.appearance.device")} hint={t("settings.appearance.device.hint")}>
        <ChatWidthSetting />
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
        <SwitchSetting
          id="appearance.sidebar-all"
          label={entryOf("appearance.sidebar-all").label}
          checked={showAll}
          save={async (next) => setShowAll(next)}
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
