// fork: the expanded sidebar's footer (Guide · Sidebar): you, "T3 connected" with its dot, and the settings gear. The
// account menu is Threebot's own (Sidebar.tsx's AccountMenu), and the rail keeps Threebot's AccountRow: your initial.
import { useState, type ReactNode } from "react";
import { clsx } from "clsx";
import { Settings as SettingsIcon } from "lucide-react";
import { openDialog, useApp } from "../../store";
import { AccountMenu } from "../Sidebar";
import { RoundButton } from "../ui";
import { InstallApp } from "./InstallApp";

const CONNECTION: Record<string, { text: string; dot: string }> = {
  open: { text: "T3 connected", dot: "bg-success" },
  connecting: { text: "T3 connecting…", dot: "bg-attention" },
  closed: { text: "T3 disconnected", dot: "bg-danger" },
};

export function SidebarFooter({ update }: { update?: ReactNode }) {
  const settings = useApp((s) => s.settings);
  const connection = useApp((s) => s.connection);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const name = settings?.userName || "You";
  const status = CONNECTION[connection] ?? CONNECTION.closed;
  return (
    <>
      <InstallApp variant="row" />
      <div className="kin-footer flex h-[60px] shrink-0 items-center gap-2 px-3">
        <button
          type="button"
          onClick={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            setMenu({ x: box.left, y: box.top - 150 });
          }}
          aria-label="Open account menu"
          className="flex min-w-0 flex-1 items-center gap-2.5 rounded-xl px-1.5 py-1.5 text-left hover:bg-hover"
        >
          <span className="relative grid size-7 shrink-0 place-items-center rounded-full bg-pill-soft text-[12px] font-medium">
            {name[0]?.toUpperCase()}
          </span>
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
        </button>
        <RoundButton
          className="kin-gear border-0 bg-transparent"
          onClick={() => openDialog("settings")}
          title="Settings"
          aria-label="Settings"
        >
          <SettingsIcon size={15} aria-hidden="true" />
        </RoundButton>
        {update}
        {menu && <AccountMenu {...menu} onClose={() => setMenu(null)} />}
      </div>
    </>
  );
}
