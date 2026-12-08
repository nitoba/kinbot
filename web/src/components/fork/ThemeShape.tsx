// fork: Settings › Appearance › Shape and type (issue #118): Interface size as a zoom (90 to 125 %), Corners (Sharp, Soft,
// Round) and Font (Geist, Inter, System). They are kept on the gateway with the rest of the look, so every device wears them.
// Also the "Shape and type" tab of the theme editor, which is these same rows.
import { useState } from "react";
import { useCountUp } from "../../lib/fork/themeMotion";
import type { Settings } from "../../lib/types";
import { saveSettings } from "../../store";
import { Setting, SegmentedSetting, SettingsCard } from "./SettingRows";
import { Segmented } from "./SettingsKit";
import { useFieldSave } from "./useFieldSave";

const SIZES = [90, 100, 110, 125] as const;
const CORNERS: readonly (readonly [NonNullable<Settings["corners"]>, string])[] = [
  ["sharp", "Sharp"],
  ["soft", "Soft"],
  ["round", "Round"],
];
const FONTS: readonly (readonly [NonNullable<Settings["font"]>, string])[] = [
  ["geist", "Geist"],
  ["inter", "Inter"],
  ["system", "System"],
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
        label="Interface size"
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
        label="Corners"
        value={settings.corners ?? "soft"}
        options={CORNERS}
        save={(corners) => saveSettings({ corners })}
      />
      <SegmentedSetting
        id="appearance.font"
        label="Font"
        value={settings.font ?? "geist"}
        options={FONTS}
        save={(font) => saveSettings({ font })}
      />
    </>
  );
}

export function ShapeAndType({ settings }: { settings: Settings }) {
  return (
    <SettingsCard title="Shape and type" hint="Kept on this Kinbot for every device.">
      <ShapeRows settings={settings} />
    </SettingsCard>
  );
}
