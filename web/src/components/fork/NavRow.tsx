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
  // The rail keeps only what is waiting: a neutral total would be noise on a 54 px tile.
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
        "kin-nav-row relative flex min-w-0 items-center rounded-[10px] text-left",
        compact ? "mt-2 size-[54px] justify-center" : "col-span-full w-full gap-3 px-2",
        !compact && (large ? "py-[9px]" : "py-[7px]"),
        current ? "bg-active" : "hover:bg-hover",
      )}
      data-current={current || undefined}
    >
      <span
        className={clsx(
          "kin-nav-icon grid shrink-0 place-items-center rounded-[12px]",
          large ? "size-11" : "size-9",
          current ? "text-fg" : "text-muted",
        )}
      >
        <Icon size={large ? 20 : 17} aria-hidden="true" />
      </span>
      {!compact && <span className="min-w-0 flex-1 truncate text-[13.5px]">{label}</span>}
      {badge && (
        <span
          key={badge.value}
          className={clsx("kin-count kin-bubble tabular", compact && "absolute top-1 right-1")}
          data-tone={badge.tone === "warn" ? "waiting" : "unread"}
          aria-hidden="true"
        >
          {badge.value}
        </span>
      )}
    </button>
  );
}
