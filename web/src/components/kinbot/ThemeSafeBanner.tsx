// The way back from a theme that makes the app hard to use (issue #118). Opened with `?safe` on the address, the app
// ignores the chosen theme and its CSS for that load and says so; "Use default" stops using the theme everywhere.
import { Pill } from "../ui";
import { useState } from "react";
import { leaveSafeMode, themeSafeMode } from "../../lib/kinbot/themeLook";
import { saveSettings, toast, useApp } from "../../store";
import { t } from "../../lib/i18n";

export function ThemeSafeBanner() {
  const themeId = useApp((state) => state.settings?.themeId);
  const [on, setOn] = useState(themeSafeMode);
  if (!on || !themeId) return null;
  const useDefault = () => {
    leaveSafeMode();
    setOn(false);
    void saveSettings({ themeId: "" }).catch(() => toast(t("themeSafe.changeFailed")));
  };
  return (
    <div
      role="status"
      data-kin-trusted=""
      className="kin-swap kin-notice fixed top-3 left-1/2 z-[80] w-max max-w-[calc(var(--screen-w)-24px)] -translate-x-1/2 kin-notice-warn text-[13px]"
    >
      <span className="min-w-0">{t("themeSafe.off")}</span>
      <Pill variant="soft" onClick={useDefault}>
        {t("themeSafe.useDefault")}
      </Pill>
    </div>
  );
}
