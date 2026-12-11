// The way back from a theme that makes the app hard to use (issue #118). Opened with `?safe` on the address, the app
// ignores the chosen theme and its CSS for that load and says so; "Use default" stops using the theme everywhere.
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
      className="kin-swap fixed top-2 left-1/2 z-[80] flex w-max max-w-[calc(100vw-24px)] -translate-x-1/2 items-center gap-3 rounded-xl bg-warn-bg px-3.5 py-2 text-[13px] text-warn-text shadow-[var(--shadow-pop)] backdrop-blur"
    >
      <span className="min-w-0">{t("themeSafe.off")}</span>
      <button
        type="button"
        onClick={useDefault}
        className="shrink-0 rounded-lg bg-fill-2 px-2.5 py-1 font-medium text-fg hover:bg-fill-1"
      >
        {t("themeSafe.useDefault")}
      </button>
    </div>
  );
}
