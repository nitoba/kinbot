// The sidebar's way to the Bot map (the rail has it too: the guide's last item of the navigation), and (#307) to the dashboard,
// which joins the sidebar with the first pinned card.
import { LayoutGridIcon, NetworkIcon } from "../../icons";
import { openBotMap, openDashboard } from "../../store";
import { useGrowth } from "../../lib/kinbot/sidebarGrowth";
import { NavRow } from "./NavRow";
import { t } from "../../lib/i18n";

export function BotMapRow({ large, compact, current }: { large?: boolean; compact?: boolean; current: boolean }) {
  const { show, fresh } = useGrowth("map", current);
  if (!show) return null;
  return (
    <NavRow
      icon={NetworkIcon}
      label={t("sidebar.map")}
      large={large}
      compact={compact}
      current={current}
      fresh={fresh}
      onClick={openBotMap}
    />
  );
}

export function DashboardRow({ large, compact, current }: { large?: boolean; compact?: boolean; current: boolean }) {
  const { show, fresh } = useGrowth("dashboard", current);
  if (!show) return null;
  return (
    <NavRow
      icon={LayoutGridIcon}
      label={t("sidebar.dashboard")}
      large={large}
      compact={compact}
      current={current}
      fresh={fresh}
      onClick={() => openDashboard()}
    />
  );
}
