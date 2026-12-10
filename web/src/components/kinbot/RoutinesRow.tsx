// The sidebar's way to the Routines page ("Routines Nav" in docs/design), beside All chats.
import { CalendarClockIcon } from "../../icons";
import { openRoutines } from "../../store";
import { NavRow } from "./NavRow";
import { useRoutineCount } from "./useSidebarCounts";
import { t } from "../../lib/i18n";

export function RoutinesRow({ large, compact, current }: { large?: boolean; compact?: boolean; current: boolean }) {
  const count = useRoutineCount();
  return (
    <NavRow
      icon={CalendarClockIcon}
      label={t("sidebar.routines")}
      large={large}
      compact={compact}
      current={current}
      onClick={() => openRoutines()}
      count={{ value: count, tone: "neutral" }}
      description={count ? `${count} ${count === 1 ? "routine" : "routines"}` : undefined}
    />
  );
}
