// fork: one item of the sidebar's navigation (Guide · Sidebar): an icon, its name and a count on the right; on the rail
// only the icon, with the count as a badge when it is something waiting on you. A new number pops (`key` + `kin-count`).
import { clsx } from "clsx";
import type { LucideIcon } from "lucide-react";

export type NavCount = { value: number; tone: "warn" | "neutral" };

export function NavRow({
  icon: Icon,
  label,
  count,
  compact,
  large,
  current,
  onClick,
  description,
}: {
  icon: LucideIcon;
  label: string;
  count?: NavCount | null;
  compact?: boolean;
  large?: boolean;
  current: boolean;
  onClick: () => void;
  /** What a screen reader hears besides the name ("6 waiting for you"). */
  description?: string;
}) {
  const shown = count && count.value > 0 ? count : null;
  // The rail keeps only what is waiting: a neutral total would be noise on a 36 px tile.
  const badge = compact && shown?.tone !== "warn" ? null : shown;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      aria-description={description ?? (shown ? `${shown.value}` : undefined)}
      title={compact ? (shown ? `${label} · ${shown.value}` : label) : undefined}
      aria-current={current ? "page" : undefined}
      className={clsx(
        "kin-nav-row relative flex min-w-0 items-center text-left",
        // The rail's tile and the phone's tall row keep their own sizes; the desktop row is the design board's (38 px).
        compact && "size-9 justify-center rounded-[10px]",
        large && !compact && "col-span-full w-full gap-3 rounded-[10px] px-2.5 py-[9px]",
        !large && !compact && "col-span-full h-[38px] w-full gap-3.5 rounded-xl pr-2.5 pl-4",
        current ? "bg-active" : "hover:bg-hover",
      )}
      data-current={current || undefined}
    >
      <span
        className={clsx(
          "kin-nav-icon grid shrink-0 place-items-center",
          large ? "size-11 rounded-[12px]" : compact ? "size-9 rounded-[12px]" : "size-6 rounded-[8px]",
          current ? "text-fg" : "text-muted",
        )}
      >
        <Icon size={large || !compact ? 20 : 17} aria-hidden="true" />
      </span>
      {!compact && (
        <span className={clsx("min-w-0 flex-1 truncate text-[13.5px]", !large && "font-medium")}>{label}</span>
      )}
      {badge && (
        <span
          key={badge.value}
          className={clsx(
            "kin-count kin-bubble tabular",
            compact && "absolute -top-1.5 -right-1.5",
            !compact && !large && "kin-nav-count",
          )}
          data-tone={badge.tone === "warn" ? "waiting" : "unread"}
          aria-hidden="true"
        >
          {badge.value}
        </span>
      )}
    </button>
  );
}
