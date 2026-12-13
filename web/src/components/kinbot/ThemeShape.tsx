// Settings › Appearance › Shape and type (issue #118): Corners (Sharp, Soft, Round) and Font (Geist, Inter, System). They are
// kept on the gateway with the rest of the look, so every device wears them. Also the "Shape and type" tab of the theme editor,
// which is these same rows. Text size moved out (issue #305): it is per device and has its own card (SettingsTextSize.tsx).
import type { Settings } from "../../lib/types";
import { saveSettings } from "../../store";
import { entryOf, SegmentedSetting, SettingsCard } from "./SettingRows";
import { t } from "../../lib/i18n";

const cornerOptions = (): readonly (readonly [NonNullable<Settings["corners"]>, string])[] => [
  ["sharp", t("settings.appearance.corners.sharp")],
  ["soft", t("settings.appearance.corners.soft")],
  ["round", t("settings.appearance.corners.round")],
];
const fonts = (): readonly (readonly [NonNullable<Settings["font"]>, string])[] => [
  ["geist", "Geist"],
  ["inter", "Inter"],
  ["system", t("settings.appearance.font.system")],
];

/** The two rows, without a card around them: the editor tab puts them in its own panel. */
export function ShapeRows({ settings }: { settings: Settings }) {
  return (
    <>
      <SegmentedSetting
        id="appearance.corners"
        label={entryOf("appearance.corners").label}
        value={settings.corners ?? "soft"}
        options={cornerOptions()}
        save={(corners) => saveSettings({ corners })}
      />
      <SegmentedSetting
        id="appearance.font"
        label={entryOf("appearance.font").label}
        value={settings.font ?? "geist"}
        options={fonts()}
        save={(font) => saveSettings({ font })}
      />
    </>
  );
}

export function ShapeAndType({ settings }: { settings: Settings }) {
  return (
    <SettingsCard title={t("settings.appearance.details")} hint={t("settings.appearance.details.hint")}>
      <ShapeRows settings={settings} />
    </SettingsCard>
  );
}
