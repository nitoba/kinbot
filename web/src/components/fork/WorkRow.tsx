// fork: the sidebar's way to the Work board, with how many pieces of work are running now (the board's Working column).
import { LayoutGrid } from "lucide-react";
import { openWork } from "../../store";
import { NavRow } from "./NavRow";
import { useWorkingCount } from "./useSidebarCounts";

export function WorkRow({ large, compact, current }: { large?: boolean; compact?: boolean; current: boolean }) {
  const count = useWorkingCount();
  return (
    <NavRow
      icon={LayoutGrid}
      label="Work"
      large={large}
      compact={compact}
      current={current}
      onClick={openWork}
      count={{ value: count, tone: "neutral" }}
      description={count ? `${count} running` : undefined}
    />
  );
}
