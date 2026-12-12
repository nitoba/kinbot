// The sidebar's way to the Routines page ("Routines Nav" in docs/design), beside All chats.
import { CalendarClockIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { openRoutines } from "../../store";
import { useGrowth } from "../../lib/kinbot/sidebarGrowth";
import { NavRow } from "./NavRow";
import { useRoutineCount } from "./useSidebarCounts";

export function RoutinesRow({ large, compact, current }: { large?: boolean; compact?: boolean; current: boolean }) {
  const { show, fresh } = useGrowth("routines", current);
  const count = useRoutineCount();
  if (!show) return null;
  return (
    <NavRow
      icon={CalendarClockIcon}
      label={t("routines.title")}
      large={large}
      compact={compact}
      current={current}
      fresh={fresh}
      onClick={() => openRoutines()}
      count={{ value: count, tone: "neutral" }}
      description={count ? t("routines.summary.count", { count }) : undefined}
    />
  );
}
