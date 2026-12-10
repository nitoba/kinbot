// Settings › Appearance › Shape and type (issue #118): Interface size as a zoom (90 to 125 %), Corners (Sharp, Soft,
// Round) and Font (Geist, Inter, System). They are kept on the gateway with the rest of the look, so every device wears them.
// Also the "Shape and type" tab of the theme editor, which is these same rows.
import { useState } from "react";
import { useCountUp } from "../../lib/kinbot/themeMotion";
import type { Settings } from "../../lib/types";
import { saveSettings } from "../../store";
import { entryOf, Setting, SegmentedSetting, SettingsCard } from "./SettingRows";
import { t } from "../../lib/i18n";
import { Segmented } from "./SettingsKit";
import { useFieldSave } from "./useFieldSave";

const SIZES = [90, 100, 110, 125] as const;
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

/** Interface size: the page scales like a zoom, and the % beside the label counts to the new size. */
function InterfaceSize({ value }: { value: NonNullable<Settings["uiScale"]> }) {
  const field = useFieldSave();
  const [picked, setPicked] = useState<number | null>(null);
  const shown = picked ?? value;
  const count = useCountUp(shown);
  return (
    <Setting id="appearance.size" field={field}>
      {count !== shown && (
        <span className="kin-size-chip" aria-hidden="true">
          {count}%
        </span>
      )}
      <Segmented
        label={entryOf("appearance.size").label}
        value={String(shown)}
        options={SIZES.map((size) => [String(size), `${size}%`] as const)}
        onChange={(next) => {
          const size = Number(next) as (typeof SIZES)[number];
          setPicked(size);
          void field.run(() => saveSettings({ uiScale: size })).then((ok) => ok && setPicked(null));
        }}
      />
    </Setting>
  );
}

/** The three rows, without a card around them: the editor tab puts them in its own panel. */
export function ShapeRows({ settings }: { settings: Settings }) {
  return (
    <>
      <InterfaceSize value={settings.uiScale ?? 100} />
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
