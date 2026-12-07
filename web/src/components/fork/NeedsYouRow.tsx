// fork: the sidebar's way to the Needs you page, with the count of what is waiting. The count is amber and
// stays on screen until it reaches zero (docs/design: "a mão sempre significa algo parado esperando você").
import { Hand } from "lucide-react";
import { openNeeds } from "../../store";
import { NavRow } from "./NavRow";
import { useNeedsItems } from "./useNeedsYou";

export function NeedsYouRow({ large, compact, current }: { large?: boolean; compact?: boolean; current: boolean }) {
  const count = useNeedsItems().length;
  return (
    <NavRow
      icon={Hand}
      warn={count > 0}
      label="Needs you"
      large={large}
      compact={compact}
      current={current}
      onClick={openNeeds}
      count={{ value: count, tone: "warn" }}
      description={count ? `${count} waiting for you` : undefined}
    />
  );
}
