// The expanded sidebar's footer (Guide · Sidebar): you, "T3 connected" with its dot, What's new's icon once read and the settings gear. The
// account menu is Kinbot's own (Sidebar.tsx's AccountMenu), and the rail keeps Kinbot's AccountRow: your initial.
import { useState, type ReactNode } from "react";
import { clsx } from "clsx";
import { SettingsIcon } from "../../icons";
import { openDialog, useApp } from "../../store";
import { AccountMenu } from "../Sidebar";
import { RoundButton } from "../ui";
import { InstallApp } from "./InstallApp";
import { WhatsNewBadge, WhatsNewIconButton } from "./WhatsNewBadge";
import { t } from "../../lib/i18n";

const CONNECTION = {
  open: { text: "sidebar.t3.open", dot: "bg-success" },
  connecting: { text: "sidebar.t3.connecting", dot: "bg-attention" },
  closed: { text: "sidebar.t3.closed", dot: "bg-danger" },
} as const;

export function SidebarFooter({ update }: { update?: ReactNode }) {
  const settings = useApp((s) => s.settings);
  const connection = useApp((s) => s.connection);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const name = settings?.userName || t("sidebar.you");
  const status = CONNECTION[connection] ?? CONNECTION.closed;
  const text = t(status.text);
  return (
    <>
      <InstallApp variant="row" />
      {/* The corner above the footer: "Restart for X" while an update waits, else What's new until it is read (#200) */}
      <div className="wn-corner empty:hidden">
        {update}
        <WhatsNewBadge />
      </div>
      <div className="kin-footer flex h-[52px] shrink-0 items-center gap-3 pr-4 pl-[22px]">
        <button
          type="button"
          onClick={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            setMenu({ x: box.left, y: box.top - 150 });
          }}
          aria-label={t("sidebar.account")}
          className="-ml-3.5 flex h-full min-w-0 flex-1 items-center gap-3 rounded-xl pl-3.5 text-left hover:bg-hover"
        >
          <span className="relative grid size-7 shrink-0 place-items-center rounded-full bg-pill-soft text-[12px] font-medium">
            {name[0]?.toUpperCase()}
          </span>
          <span className="min-w-0">
            <span className="block truncate text-[13px] leading-4 font-semibold">{name}</span>
            <span className="flex items-center gap-1.5 text-[11.5px] leading-4 text-text-subtle">
              <span
                key={connection}
                className={clsx("kin-count kin-conn-dot size-1.5 shrink-0 rounded-full", status.dot)}
                aria-hidden="true"
              />
              <span key={status.text} className="kin-swap truncate">
                {text}
              </span>
            </span>
          </span>
        </button>
        <WhatsNewIconButton onlySeen />
        <RoundButton
          className="kin-gear rounded-[8px]! border-0 bg-transparent"
          onClick={() => openDialog("settings")}
          title={t("sidebar.settings")}
          aria-label={t("sidebar.settings")}
        >
          <SettingsIcon size={16} aria-hidden="true" />
        </RoundButton>
        {menu && <AccountMenu {...menu} onClose={() => setMenu(null)} />}
      </div>
    </>
  );
}
