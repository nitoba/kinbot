// fork: the sidebar's way to the Needs you page, with the count of what is waiting. The count is amber and
// stays on screen until it reaches zero (docs/design: "a mão sempre significa algo parado esperando você").
import { clsx } from "clsx";
import { Hand } from "lucide-react";
import { openNeeds } from "../../store";
import { useNeedsItems } from "./useNeedsYou";

export function NeedsYouRow({ large, compact, current }: { large?: boolean; compact?: boolean; current: boolean }) {
  const count = useNeedsItems().length;
  return (
    <button
      type="button"
      onClick={openNeeds}
      aria-label="Needs you"
      aria-description={count ? `${count} waiting for you` : undefined}
      title={compact ? "Needs you" : undefined}
      aria-current={current ? "page" : undefined}
      className={clsx(
        "relative flex min-w-0 items-center rounded-[10px] text-left transition-colors",
        compact ? "mt-2 size-[54px] justify-center" : "col-span-full w-full gap-3 px-2",
        !compact && (large ? "py-[9px]" : "py-[7px]"),
        current ? "bg-active" : "hover:bg-hover",
      )}
    >
      <span
        className={clsx(
          "grid shrink-0 place-items-center rounded-[12px] text-muted",
          !compact && "border border-line",
          large ? "size-11" : "size-9",
        )}
      >
        <Hand size={large ? 20 : 17} aria-hidden="true" />
      </span>
      {!compact && <span className="min-w-0 flex-1 text-[13.5px]">Needs you</span>}
      {count > 0 && (
        <span
          key={count}
          className={clsx(
            "kin-count tabular min-w-5 rounded-full bg-warn px-1 py-0.5 text-center text-[11px] leading-4 font-semibold text-[var(--on-warn)]",
            compact && "absolute top-0 right-0",
          )}
          aria-hidden="true"
        >
          {count}
        </span>
      )}
    </button>
  );
}
