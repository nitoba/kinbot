// The sidebar's way to the Needs you page, with the count of what is waiting. The count is amber and
// stays on screen until it reaches zero (docs/design: "a mão sempre significa algo parado esperando você").
import { t } from "../../lib/i18n";
import { HandIcon } from "../../icons";
import { openNeeds } from "../../store";
import { NavRow } from "./NavRow";
import { useNeedsCount } from "./useNeedsYou";

export function NeedsYouRow({ large, compact, current }: { large?: boolean; compact?: boolean; current: boolean }) {
  const count = useNeedsCount();
  return (
    <NavRow
      icon={HandIcon}
      warn={count > 0}
      label={t("needs.title")}
      large={large}
      compact={compact}
      current={current}
      onClick={() => openNeeds()}
      count={{ value: count, tone: "warn" }}
      description={count ? t("wd.waitingForYou", { count }) : undefined}
    />
  );
}
