// Settings › Appearance › Text size (issue #305): P / M / G / GG (S / M / L / XL), the whole app, this device. It is a card
// of its own, right under the theme choice, so it is easy to find; a line of sample text sits under the row and is the
// text the page now wears. Kept in this browser (lib/kinbot/textSize.ts), so there is no save to wait for or to fail.
import { useState } from "react";
import { t } from "../../lib/i18n";
import {
  sizeOfScale,
  setDeviceTextSize,
  TEXT_SIZES,
  useDeviceTextSize,
  type TextSize,
} from "../../lib/kinbot/textSize";
import type { Settings } from "../../lib/types";
import { entryOf, Setting } from "./SettingRows";
import { Segmented } from "./SettingsKit";
import { useFieldSave } from "./useFieldSave";

export function TextSizeCard({ settings }: { settings: Settings }) {
  const device = useDeviceTextSize();
  // A device that has not chosen wears the old shared "Interface size" until it does.
  const size: TextSize = device ?? sizeOfScale(settings.uiScale);
  const field = useFieldSave();
  const [asked, setAsked] = useState(0);
  return (
    <section aria-label={entryOf("appearance.size").label} className="kf-section">
      <div className="kf-rows settings-card kin-textsize">
        <Setting id="appearance.size" field={field}>
          <Segmented
            label={entryOf("appearance.size").label}
            value={size}
            options={TEXT_SIZES.map((id) => [id, t(`settings.appearance.size.${id}`)] as const)}
            onChange={(next) => {
              setDeviceTextSize(next);
              setAsked((count) => count + 1);
              void field.run(async () => undefined);
            }}
          />
        </Setting>
        <div className="kin-textsize-sample" data-size={size}>
          <p key={asked} className={asked ? "kin-swap" : undefined}>
            {t("settings.appearance.size.sample")}
          </p>
        </div>
      </div>
    </section>
  );
}
