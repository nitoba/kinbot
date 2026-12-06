// fork: the sidebar's footer (Guide · Sidebar): you, "T3 connected" with its dot, and the settings gear. The account menu
// is the one the sidebar always had (the mobile app, Usage, Settings, Log out). On the rail it is just your initial.
import { useState, type ReactNode } from "react";
import { clsx } from "clsx";
import { Gauge, LogOut, Settings as SettingsIcon, Smartphone } from "lucide-react";
import { api, signOutTarget } from "../../lib/api";
import { forgetDeviceCopy, openDialog, useApp } from "../../store";
import { Menu, RoundButton } from "../ui";
import { useUsagePeak } from "../UsagePanel";

const CONNECTION: Record<string, { text: string; dot: string }> = {
  open: { text: "T3 connected", dot: "bg-success" },
  connecting: { text: "T3 connecting…", dot: "bg-attention" },
  closed: { text: "T3 disconnected", dot: "bg-danger" },
};

export function SidebarFooter({ compact = false, update }: { compact?: boolean; update?: ReactNode }) {
  const settings = useApp((s) => s.settings);
  const connection = useApp((s) => s.connection);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const name = settings?.userName || "You";
  const status = CONNECTION[connection] ?? CONNECTION.closed;
  return (
    <div className={clsx("kin-footer flex h-[60px] shrink-0 items-center gap-2 px-3", compact && "justify-center")}>
      <button
        type="button"
        onClick={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          setMenu({ x: box.left, y: box.top - 150 });
        }}
        aria-label="Open account menu"
        className={clsx(
          "flex min-w-0 items-center gap-2.5 rounded-xl px-1.5 py-1.5 text-left hover:bg-hover",
          !compact && "flex-1",
        )}
      >
        <span className="relative grid size-7 shrink-0 place-items-center rounded-full bg-pill-soft text-[12px] font-medium">
          {name[0]?.toUpperCase()}
          {compact && (
            <span
              key={connection}
              className={clsx(
                "kin-count absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-[var(--bg-sidebar)]",
                status.dot,
              )}
              title={status.text}
            />
          )}
        </span>
        {!compact && (
          <span className="min-w-0">
            <span className="block truncate text-[13.5px] leading-4 font-medium">{name}</span>
            <span className="flex items-center gap-1.5 text-[11.5px] leading-4 text-text-subtle">
              <span
                key={connection}
                className={clsx("kin-count kin-conn-dot size-1.5 shrink-0 rounded-full", status.dot)}
                aria-hidden="true"
              />
              <span key={status.text} className="kin-swap truncate">
                {status.text}
              </span>
            </span>
          </span>
        )}
      </button>
      {!compact && (
        <RoundButton
          className="kin-gear border-0 bg-transparent"
          onClick={() => openDialog("settings")}
          title="Settings"
          aria-label="Settings"
        >
          <SettingsIcon size={15} aria-hidden="true" />
        </RoundButton>
      )}
      {!compact && update}
      {menu && <AccountMenu {...menu} onClose={() => setMenu(null)} />}
    </div>
  );
}

/** Mounted only while open, so usage is read when asked for rather than for the whole session. */
function AccountMenu({ x, y, onClose }: { x: number; y: number; onClose: () => void }) {
  const usagePeak = useUsagePeak();
  return (
    <Menu
      x={x}
      y={y}
      onClose={onClose}
      items={[
        { label: "Get Threebot for mobile", icon: <Smartphone size={14} />, onSelect: () => openDialog("mobile") },
        {
          label: "Usage",
          icon: <Gauge size={14} />,
          detail: usagePeak === null ? undefined : `${usagePeak}% used`,
          chevron: true,
          onSelect: () => {
            useApp.setState({ settingsPane: "usage" });
            openDialog("settings");
          },
        },
        { label: "Settings", icon: <SettingsIcon size={14} />, onSelect: () => openDialog("settings") },
        "divider",
        {
          label: "Log out",
          icon: <LogOut size={14} />,
          onSelect: async () => {
            const target = await signOutTarget();
            // What this device kept is readable without a password: forget it before the session goes.
            await forgetDeviceCopy();
            await api.logout();
            location.href = target;
          },
        },
      ]}
    />
  );
}
