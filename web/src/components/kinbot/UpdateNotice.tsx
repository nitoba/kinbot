// "New version · Reload" (docs/design/ROUND-APP.md, R4). Shown when the app has been updated underneath the open
// window: a newer service worker took over (lib/kinbot/appUpdate.ts). One button reloads, the cross says later. It is a
// `role="status"` that is `.pop-in.fixed`, so it arrives with the app's overlays and leaves through overlayExit's ghost.
import { RefreshCwIcon, XIcon } from "../../icons";
import { useAppUpdate } from "../../lib/kinbot/appUpdate";
import { Pill, RoundButton } from "../ui";
import { Tile } from "./finish";
import { t } from "../../lib/i18n";

export function UpdateNotice() {
  const { ready, dismissed, reloading, reload, dismiss } = useAppUpdate();
  if (!ready || dismissed) return null;
  return (
    <div
      role="status"
      className="kin-update-notice kin-notice pop-in fixed z-[70]"
    >
      <Tile tint="var(--action)" size={36}>
        <RefreshCwIcon className="kin-update-icon" size={18} aria-hidden="true" />
      </Tile>
      <span className="mr-2 text-[13.5px] font-medium">{t("updateNotice.newVersion")}</span>
      <Pill onClick={reload} loading={reloading} disabled={reloading}>
        <span key={String(reloading)} className="kin-swap">
          {reloading ? t("words.reloading") : t("words.reload")}
        </span>
      </Pill>
      <RoundButton
        className="size-8 border-0 bg-transparent"
        title={t("words.later")}
        aria-label={t("words.later")}
        onClick={dismiss}
        disabled={reloading}
      >
        <XIcon size={14} aria-hidden="true" />
      </RoundButton>
    </div>
  );
}
