// fork: Settings › Appearance (delivery 8, then issue #118): the light/dark/system choice, the theme gallery (presets, your
// own, New theme, Import and Export), Shape and type, and the accent. Opening a theme in the editor replaces the page's
// body: the editor lives inside Settings, never over the chat. Every control saves where it stands.
import { useEffect, useState } from "react";
import { fullscreenSupported, fullscreenWanted, setFullscreen } from "../../lib/fullscreen";
import { newTheme, type KinbotTheme } from "../../../../shared/fork-theme.mts";
import { PRESET_IDS } from "../../../../shared/fork-theme-presets.mts";
import { startTheme } from "../../lib/fork/themeEditor";
import { themeById, useThemes } from "../../lib/fork/themeStore";
import { useThemeUi } from "../../lib/fork/themeUi";
import { useNarrow } from "../../lib/fork/useNarrow";
import type { Settings } from "../../lib/types";
import { saveSettings, setSidebarCompact, useApp } from "../../store";
import { FieldStatus, SegmentedSetting, SettingsCard, SwitchSetting } from "./SettingRows";
import { ThemeEditor } from "./ThemeEditor";
import { ThemeExport } from "./ThemeExport";
import { ThemeGallery } from "./ThemeGallery";
import { ThemeImport } from "./ThemeImport";
import { ShapeRows } from "./ThemeShape";
import { useFieldSave } from "./useFieldSave";

const THEMES: readonly [Settings["theme"], string, "split" | "dark" | "light"][] = [
  ["system", "System", "split"],
  ["dark", "Dark", "dark"],
  ["light", "Light", "light"],
];
const ACCENTS: readonly (readonly [Settings["accent"], string])[] = [
  ["bot", "Bot colour"],
  ["black", "Neutral"],
];

const previewWindow = (kind: "dark" | "light") => (
  <span className="kin-theme-win" data-mode={kind}>
    <span className="kin-theme-rail" />
    <span className="kin-theme-card">
      <i />
      <i />
    </span>
  </span>
);

/** A little window in the theme's colours: a rail with the bot dot, and a card with two lines. */
function ThemePreview({ mode }: { mode: "split" | "dark" | "light" }) {
  return (
    <span className="kin-theme-tile" aria-hidden="true">
      {mode === "split" ? (
        <>
          {previewWindow("dark")}
          {previewWindow("light")}
        </>
      ) : (
        previewWindow(mode)
      )}
    </span>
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

export function AppearanceSection({ settings }: { settings: Settings }) {
  const compact = useApp((state) => state.sidebarCompact);
  const [full, setFull] = useState(fullscreenWanted);
  const narrow = useNarrow();
  const items = useThemes((s) => s.items);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState<KinbotTheme | null>(null);
  const [arrived, setArrived] = useState<string | null>(null);
  const taken = (id: string) => items.some((t) => t.theme.id === id) || (PRESET_IDS as readonly string[]).includes(id);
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
      <SettingsCard id="appearance.theme" title="Theme">
        <div className="p-3.5">
          <Tiles
            label="Theme"
            className="grid grid-cols-3 gap-3 max-sm:gap-2"
            value={settings.theme}
            save={(theme) => saveSettings({ theme })}
          >
            {(pick, shown) =>
              THEMES.map(([theme, label, mode]) => (
                <button
                  key={theme}
                  type="button"
                  role="radio"
                  aria-checked={shown === theme}
                  data-picked={shown === theme}
                  onClick={() => pick(theme)}
                  className="kin-theme text-left"
                >
                  <ThemePreview mode={mode} />
                  <span className="kin-theme-pick">
                    <i />
                    {label}
                  </span>
                </button>
              ))
            }
          </Tiles>
        </div>
      </SettingsCard>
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
        <section aria-label="Shape and type" className="mb-7">
          <details className="kin-disclosure kin-shape-details">
            <summary>Interface size, corners and font</summary>
            <div className="settings-card mt-2 overflow-hidden rounded-[16px]">
              <ShapeRows settings={settings} />
            </div>
          </details>
        </section>
      ) : (
        <SettingsCard title="Shape and type" hint="Kept on this Kinbot for every device.">
          <ShapeRows settings={settings} />
        </SettingsCard>
      )}
      <SettingsCard title="Buttons and links">
        <SegmentedSetting
          id="appearance.accent"
          label="Accent"
          value={settings.accent}
          options={ACCENTS}
          save={(accent) => saveSettings({ accent })}
        />
      </SettingsCard>
      <SettingsCard title="This device" hint="Only on this browser.">
        <SegmentedSetting
          id="appearance.sidebar"
          label="Sidebar"
          value={compact ? "collapsed" : "expanded"}
          options={[
            ["collapsed", "Collapsed"],
            ["expanded", "Expanded"],
          ]}
          save={async (next) => setSidebarCompact(next === "collapsed")}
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
