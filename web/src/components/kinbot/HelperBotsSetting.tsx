// Settings › Permissions › "Bots can make helper bots": Always, Ask me first (the default) or Never. The gateway keeps it in its
// settings; only this page, signed in as the owner, writes it.
import { useState } from "react";
import { HELPER_BOTS_MODES, parseHelperBotsMode, type HelperBotsMode } from "../../../../shared/helper-bots.mts";
import { saveSettings, useApp } from "../../store";
import { Setting } from "./SettingRows";
import { Segmented } from "./SettingsKit";
import { useFieldSave } from "./useFieldSave";
import { t } from "../../lib/i18n";

export function HelperBotsSetting() {
  const saved = parseHelperBotsMode(useApp((state) => state.settings?.helperBots));
  const field = useFieldSave();
  const [picked, setPicked] = useState<HelperBotsMode | null>(null);
  const shown = picked ?? saved;
  const [changed, setChanged] = useState(false);
  const choose = (next: HelperBotsMode) => {
    if (next === shown) return;
    setChanged(true);
    setPicked(next);
    void field.run(() => saveSettings({ helperBots: next })).then((ok) => ok && setPicked(null));
  };
  return (
    <Setting id="permissions.helper-bots" field={field}>
      <div className="flex w-full flex-col gap-2 md:w-auto md:items-end">
        <Segmented
          label={t("helperBots.label")}
          value={shown}
          options={HELPER_BOTS_MODES.map((mode) => [mode, t(`helperBots.option.${mode}`)] as const)}
          onChange={choose}
        />
        <p className="kin-hb-help" key={shown} data-fresh={changed ? "" : undefined} aria-live="polite">
          {t(`helperBots.help.${shown}`)}
        </p>
      </div>
    </Setting>
  );
}
