// "New version · Reload" (docs/design/ROUND-APP.md, R4). Shown when the app has been updated underneath the open
// window: a newer service worker took over (lib/kinbot/appUpdate.ts). One button reloads, the cross says later. It is a
// `role="status"` that is `.pop-in.fixed`, so it arrives with the app's overlays and leaves through overlayExit's ghost.
import { RefreshCwIcon, XIcon } from "../../icons";
import { useAppUpdate } from "../../lib/kinbot/appUpdate";
import { Pill, RoundButton } from "../ui";
import { t } from "../../lib/i18n";

export function UpdateNotice() {
  const { ready, dismissed, reloading, reload, dismiss } = useAppUpdate();
  if (!ready || dismissed) return null;
  return (
    <div
      role="status"
      className="kin-update-notice pop-in fixed z-[70] flex items-center gap-2.5 rounded-full border border-line bg-elevated py-1.5 pr-1.5 pl-3.5 text-fg shadow-[var(--shadow-pop)]"
    >
      <RefreshCwIcon
        className="kin-update-icon text-muted"
        data-spinning={reloading || undefined}
        size={15}
        aria-hidden="true"
      />
      <span className="text-[13px] font-medium">{t("updateNotice.newVersion")}</span>
      <span aria-hidden="true" className="text-text-subtle">
        ·
      </span>
      <Pill onClick={reload} disabled={reloading}>
        <span key={String(reloading)} className="kin-swap">
          {reloading ? t("words.reloading") : t("words.reload")}
        </span>
      </Pill>
      <RoundButton
        className="size-7 border-0 bg-transparent"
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
