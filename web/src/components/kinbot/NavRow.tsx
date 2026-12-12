// One item of the sidebar's navigation (Guide · Sidebar): an icon, its name and a count on the right; on the rail
// only the icon, with the count as a badge when it is something waiting on you. A new number pops (`key` + `kin-count`).
import { clsx } from "clsx";
import type { IconComponent } from "../../icons";
import { enterOnce } from "../../lib/kinbot/enter";
import { t } from "../../lib/i18n";

export type NavCount = { value: number; tone: "warn" | "neutral" };

export function NavRow({
  icon: Icon,
  label,
  count,
  warn,
  compact,
  large,
  current,
  onClick,
  description,
  fresh,
}: {
  icon: IconComponent;
  label: string;
  count?: NavCount | null;
  /** The icon is amber while something waits (the Needs you hand), as the design draws it; desktop rows only. */
  warn?: boolean;
  compact?: boolean;
  large?: boolean;
  current: boolean;
  onClick: () => void;
  /** What a screen reader hears besides the name ("6 waiting for you"). */
  description?: string;
  /** The item joined the sidebar and its page has not been opened yet: "New" where the count goes (issue #294). */
  fresh?: boolean;
}) {
  // Amber icon beside a label; the rail has its badge.
  const amber = warn && !compact;
  const shown = count && count.value > 0 ? count : null;
  // The rail keeps only what is waiting: a neutral total would be noise on a 36 px tile.
  const badge = fresh || (compact && shown?.tone !== "warn") ? null : shown;
  return (
    <button
      type="button"
      ref={fresh ? enterOnce : undefined}
      onClick={onClick}
      aria-label={label}
      aria-description={
        [fresh ? t("sidebar.newItem") : "", description ?? (shown ? `${shown.value}` : "")]
          .filter(Boolean)
          .join(", ") || undefined
      }
      title={compact ? (shown ? `${label} · ${shown.value}` : label) : undefined}
      aria-current={current ? "page" : undefined}
      className={clsx(
        "kin-nav-row relative flex min-w-0 items-center text-left",
        // The rail's tile and the phone's tall row keep their own sizes; the desktop row is the design board's (38 px).
        compact && "size-9 justify-center rounded-[10px]",
        large && !compact && "kin-nav-tile",
        !large && !compact && "col-span-full h-[38px] w-full gap-3.5 rounded-xl pr-2.5 pl-4",
        !(large && !compact) && (current ? "bg-active" : "hover:bg-hover"),
        // The desktop label is muted until the row is current or hovered; the phone's rows keep their colour.
        !large && !compact && (current ? "text-fg" : "text-muted hover:text-fg"),
      )}
      data-current={current || undefined}
      data-tone={amber ? "warn" : undefined}
      data-fresh={fresh || undefined}
    >
      <span
        className={clsx(
          "kin-nav-icon grid shrink-0 place-items-center",
          large && !compact ? "kf-tile" : compact ? "size-9 rounded-[12px]" : "size-6 rounded-[8px]",
          amber ? "text-warn-text" : current ? "text-fg" : "text-muted",
        )}
      >
        <Icon size={large || !compact ? 20 : 17} aria-hidden="true" />
      </span>
      {!compact && (
        <span className={clsx("min-w-0 flex-1 truncate text-[13.5px]", !large && "font-medium")}>{label}</span>
      )}
      {fresh && (
        <span
          className={clsx("kin-nav-new", compact ? "kin-nav-new-dot" : "kin-bubble kin-nav-count")}
          data-tone="fresh"
          aria-hidden="true"
        >
          {!compact && t("sidebar.new")}
        </span>
      )}
      {badge && (
        <span
          key={badge.value}
          className={clsx(
            "kin-count kin-bubble tabular",
            compact && "absolute -top-1.5 -right-1.5",
            !compact && "kin-nav-count",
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
