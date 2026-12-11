// The pieces the designed Settings pages share (issue #92, front 4): a heading with its action, a segmented
// control, an icon tile, a status pill, a list row, and the skeleton a section shows while it waits for the gateway.
// `SettingRows.tsx` has the rows that read their words from `lib/kinbot/settingsModel.ts`; these are the layouts around them.
import { clsx } from "clsx";
import { EllipsisIcon } from "../../icons";
import { useRef, useState, type ReactNode, type RefObject } from "react";
import { Popup } from "./Popup";
import { Skeleton } from "./Shimmer";
import { t } from "../../lib/i18n";

/** A group's heading (and the one line under it) with an optional action on the right, then the group. */
export function Group({
  title,
  hint,
  action,
  children,
  className,
}: {
  title?: string;
  hint?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section aria-label={title} className={clsx("mb-7", className)}>
      {(title || action) && (
        <div className="mb-2.5 flex min-h-8 flex-wrap items-end gap-x-3 gap-y-2 pl-0.5">
          <div className="min-w-0 flex-[1_1_160px]">
            {title && <h3 className="text-[15.5px] leading-6 font-semibold">{title}</h3>}
            {hint && <p className="text-[12.5px] leading-[18px] text-text-subtle">{hint}</p>}
          </div>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

/** A card: the surface every group of rows sits on. */
export function Panel({
  children,
  className,
  tone,
}: {
  children: ReactNode;
  className?: string;
  tone?: "on" | "warn";
}) {
  return (
    <div data-tone={tone} className={clsx("kin-panel settings-card overflow-hidden rounded-[16px]", className)}>
      {children}
    </div>
  );
}

/** A line of the amber note (the blocked banner, the warning under Remote access). */
export function Notice({
  icon,
  title,
  children,
  tone = "warn",
}: {
  icon?: ReactNode;
  title?: string;
  children?: ReactNode;
  tone?: "warn" | "danger";
}) {
  return (
    <div
      role="status"
      className={clsx(
        "mb-6 flex items-start gap-3 rounded-[14px] px-4 py-3.5 text-[13px] leading-[18px]",
        tone === "warn" ? "bg-warn-bg text-warn-text" : "bg-danger-bg text-danger-text",
      )}
    >
      {icon && (
        <span aria-hidden="true" className="mt-px shrink-0">
          {icon}
        </span>
      )}
      <div className="min-w-0 flex-1">
        {title && <div className="font-semibold">{title}</div>}
        {children && <div className={clsx(title && "opacity-90")}>{children}</div>}
      </div>
    </div>
  );
}

/** A small set of text choices that is one answer (Bot colour / Neutral, Stable / Beta). */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="kin-segmented inline-flex max-w-full flex-wrap gap-0.5 rounded-lg bg-fill-1 p-[3px]"
    >
      {options.map(([id, text]) => (
        <button
          key={id}
          type="button"
          role="radio"
          aria-checked={value === id}
          disabled={disabled}
          onClick={() => onChange(id)}
          className={clsx(
            "h-8 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-colors disabled:opacity-50",
            value === id ? "bg-fill-2 text-fg" : "text-text-subtle hover:text-fg",
          )}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

/** The rounded square behind an icon at the start of a row. */
export function IconTile({
  children,
  size = 36,
  tone,
  className,
}: {
  children: ReactNode;
  size?: number;
  tone?: "on" | "off";
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      data-tone={tone}
      style={{ width: size, height: size }}
      className={clsx(
        "kin-icon-tile grid shrink-0 place-items-center rounded-[10px]",
        tone === "on" ? "bg-bot-bg text-bot-text" : "bg-fill-2 text-text-subtle",
        className,
      )}
    >
      {children}
    </span>
  );
}

export type PillTone = "ok" | "warn" | "off" | "wait" | "bad";

const PILL_TONE: Record<PillTone, string> = {
  ok: "bg-success-bg text-success-text",
  warn: "bg-warn-bg text-warn-text",
  off: "bg-fill-2 text-text-subtle",
  wait: "bg-fill-2 text-text-subtle",
  bad: "bg-danger-bg text-danger-text",
};

/** "● Online", "Waiting…": the state of a thing, in a pill. `dot` draws the leading dot. */
export function StatusPill({ tone, dot, children }: { tone: PillTone; dot?: boolean; children: ReactNode }) {
  return (
    <span
      data-tone={tone}
      className={clsx(
        "inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md px-2 text-[12px] font-medium whitespace-nowrap",
        PILL_TONE[tone],
      )}
    >
      {dot && <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />}
      {children}
    </span>
  );
}

/** A row of a list card: an icon or avatar, two lines, and whatever goes on the right. */
export function ListRow({
  lead,
  title,
  sub,
  end,
  className,
  ...rest
}: {
  lead?: ReactNode;
  title: ReactNode;
  sub?: ReactNode;
  end?: ReactNode;
  className?: string;
} & Omit<React.HTMLAttributes<HTMLDivElement>, "title">) {
  return (
    <div
      {...rest}
      className={clsx(
        "flex min-h-[66px] items-center gap-3.5 border-b border-line px-4 py-3 last:border-b-0",
        className,
      )}
    >
      {lead}
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[13.5px] leading-5 font-medium">
          {title}
        </div>
        {sub && (
          <div className="mt-px text-[12.5px] leading-[18px] text-text-subtle [overflow-wrap:anywhere]">{sub}</div>
        )}
      </div>
      {end && <div className="flex shrink-0 items-center gap-2">{end}</div>}
    </div>
  );
}

/** What a card shows while its data is on the way: rows in the final layout, sweeping together. */
export function RowsSkeleton({
  rows = 3,
  tile = true,
  label = t("words.loadingLabel"),
}: {
  rows?: number;
  tile?: boolean;
  label?: string;
}) {
  return (
    <div role="status" aria-label={label} className="shimmer-container">
      <Panel>
        {Array.from({ length: rows }, (_, index) => (
          <div
            key={index}
            className="flex min-h-[66px] items-center gap-3.5 border-b border-line px-4 py-3 last:border-b-0"
          >
            {tile && <Skeleton width={36} height={36} radius={10} />}
            <div className="flex flex-1 flex-col gap-2">
              <Skeleton width={index % 2 ? 140 : 180} height={11} radius={5} />
              <Skeleton width={index % 2 ? 230 : 280} height={9} radius={4} />
            </div>
            <Skeleton width={56} height={22} radius={7} />
          </div>
        ))}
      </Panel>
    </div>
  );
}

/** The same, for a section that is one card of rows with no leading tile (Usage stats, Updates). */
export function CardSkeleton({ label = t("words.loadingLabel") }: { label?: string }) {
  return <RowsSkeleton rows={2} tile={false} label={label} />;
}

export type MenuItem = {
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
  danger?: boolean;
  /** One of a set where one is the current: `menuitemradio`, with `aria-checked`. */
  checked?: boolean;
  /** A thin line above this item. */
  separated?: boolean;
};

/**
 * The list a "…" or an "Add item" opens, and the keys it answers to: the focus goes to its first item when it opens, the
 * arrows, Home and End move through the items, Escape closes it and puts the focus back on its trigger, Tab leaves (the
 * popup closes and the focus goes on from the trigger), and choosing an item hands the focus back to the trigger first, so
 * a dialog the item opens remembers a place that is still on the page when it closes.
 */
export function MenuPopup({
  anchor,
  label,
  items,
  onClose,
}: {
  anchor: RefObject<HTMLElement | null>;
  label: string;
  items: readonly MenuItem[];
  onClose: () => void;
}) {
  return (
    <Popup
      anchor={anchor}
      onClose={onClose}
      role="menu"
      label={label}
      autoFocus
      className="min-w-[190px] rounded-xl border border-line bg-elevated p-1 shadow-[var(--shadow-pop)]"
      onKeyDown={(event) => {
        // i18n-ok: key names
        const keys = ["ArrowDown", "ArrowUp", "Home", "End"];
        if (!keys.includes(event.key)) return;
        event.preventDefault();
        const all = [...event.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]')];
        const at = all.indexOf(document.activeElement as HTMLElement);
        const next =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? all.length - 1
              : (at + (event.key === "ArrowDown" ? 1 : -1) + all.length) % all.length;
        all[next]?.focus({ preventScroll: true });
      }}
    >
      {items.map((item) => (
        <div key={item.label}>
          {item.separated && <div className="my-1 h-px bg-line" />}
          <button
            type="button"
            role={item.checked === undefined ? "menuitem" : "menuitemradio"}
            aria-checked={item.checked}
            onClick={() => {
              anchor.current?.focus({ preventScroll: true });
              onClose();
              item.onSelect();
            }}
            className={clsx(
              "flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] hover:bg-hover focus-visible:bg-hover",
              item.danger && "text-danger-text",
            )}
          >
            {item.icon && <span className="grid w-4 place-items-center text-text-subtle">{item.icon}</span>}
            <span className="min-w-0 flex-1 truncate">{item.label}</span>
            {item.checked && <span aria-hidden="true">✓</span>}
          </button>
        </div>
      ))}
    </Popup>
  );
}

/** The "…" at the end of a row or a heading: a small menu of what can be done with it. */
export function MoreMenu({
  label,
  items,
  disabled,
}: {
  label: string;
  items: readonly MenuItem[];
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={anchor}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((value) => !value)}
        className="grid size-8 shrink-0 place-items-center rounded-lg text-text-subtle hover:bg-hover hover:text-fg disabled:opacity-50"
      >
        <EllipsisIcon size={16} aria-hidden="true" />
      </button>
      {open && <MenuPopup anchor={anchor} label={label} items={items} onClose={() => setOpen(false)} />}
    </>
  );
}
