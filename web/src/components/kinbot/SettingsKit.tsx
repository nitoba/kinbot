// The pieces the designed Settings pages share (issue #92, front 4), on top of the finish's (finish/): a heading with its
// action, a card, a segmented control, a list row, a menu, and what a section shows while it waits for the gateway.
// `SettingRows.tsx` has the rows that read their words from `lib/kinbot/settingsModel.ts`; these are the layouts around them.
import { clsx } from "clsx";
import { EllipsisIcon } from "../../icons";
import { useRef, useState, type ReactNode, type RefObject } from "react";
import { BoneRows, Card, Chip, Note, Row, Section, Tile, type CardTone } from "./finish";
import { DrawnCheck } from "./OptionRow";
import { useThumb } from "./finish/useThumb";
import { Popup } from "./Popup";
import { t } from "../../lib/i18n";

/** A group's heading (and the one line under it) with an optional action on the right, then the group. */
export const Group = Section;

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
    <div data-tone={tone} className={clsx("kin-panel kf-rows settings-card", className)}>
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
    <Note role="status" tone={tone} icon={icon ?? null} title={title} className="mb-6">
      {children}
    </Note>
  );
}

/** The card a section opens with: a face or a drawing, what is going on in the display face, one line, one action. */
export function Hero({
  art,
  title,
  children,
  action,
  tint,
  tone,
  on,
  below,
  foot,
  className,
  ...rest
}: {
  art?: ReactNode;
  title: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  /** The corner glows in it. */
  tint?: string;
  tone?: CardTone;
  /** It is on, ready: the whole card wears its colour. */
  on?: boolean;
  /** Under the head, in the card. */
  below?: ReactNode;
  /** The line at its foot, with its icon first. */
  foot?: ReactNode;
} & Omit<React.HTMLAttributes<HTMLElement>, "title">) {
  return (
    <Card
      {...rest}
      tint={tint}
      tone={tone}
      selected={on}
      data-on={on || undefined}
      className={clsx("kin-hero", className)}
    >
      <div className="kin-hero-main">
        {art && <div className="kin-hero-art">{art}</div>}
        <div className="kin-hero-copy">
          <h3 className="kin-hero-title">{title}</h3>
          {children && <div className="kin-hero-text">{children}</div>}
        </div>
        {action}
      </div>
      {below}
      {foot && <div className="kin-hero-foot">{foot}</div>}
    </Card>
  );
}

/** The ring at the end of a choice; chosen, it fills and the check draws itself. */
export function RadioMark({ on }: { on: boolean }) {
  return (
    <span className="kin-radio" data-on={on ? "" : undefined} aria-hidden="true">
      {on && <DrawnCheck size={13} />}
    </span>
  );
}

/** One of a few ways to do something: a card that is a radio. It goes inside an element with `role="radiogroup"`. */
export function Choice({
  icon,
  title,
  children,
  checked,
  onSelect,
  badge,
  className,
  ...rest
}: {
  icon: ReactNode;
  title: ReactNode;
  children?: ReactNode;
  checked: boolean;
  onSelect: () => void;
  badge?: ReactNode;
  className?: string;
} & Omit<React.HTMLAttributes<HTMLElement>, "title" | "onSelect">) {
  return (
    <Card
      {...rest}
      role="radio"
      aria-checked={checked}
      selected={checked}
      onClick={onSelect}
      className={clsx("kin-choice", className)}
    >
      <Tile tint={checked ? "bot" : undefined}>{icon}</Tile>
      <span className="kin-choice-copy">
        <span className="kin-choice-title">
          {title}
          {badge}
        </span>
        {children && <span className="kin-choice-text block">{children}</span>}
      </span>
      <RadioMark on={checked} />
    </Card>
  );
}

/** A small set of text choices that is one answer (Bot colour / Neutral, Stable / Beta). Its thumb slides to the chosen one. */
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
  const row = useRef<HTMLDivElement>(null);
  const thumb = useThumb(row, value, options.length);
  return (
    <div
      ref={row}
      role="radiogroup"
      aria-label={label}
      className="kin-segmented kf-seg flex-wrap"
      onKeyDown={(event) => {
        const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
        if (!step || disabled) return;
        event.preventDefault();
        const at = options.findIndex(([id]) => id === value);
        const next = options[(at + step + options.length) % options.length][0];
        onChange(next);
        for (const option of row.current?.querySelectorAll<HTMLElement>("[data-id]") ?? [])
          if (option.dataset.id === next) option.focus();
      }}
    >
      {thumb && <span aria-hidden="true" className="kf-seg-thumb" style={thumb} />}
      {options.map(([id, text]) => (
        <button
          key={id}
          type="button"
          role="radio"
          data-id={id}
          aria-checked={value === id}
          disabled={disabled}
          onClick={() => onChange(id)}
          className="kf-seg-item"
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
  size,
  tone,
  className,
}: {
  children: ReactNode;
  size?: number;
  tone?: "on" | "off";
  className?: string;
}) {
  return (
    <Tile size={size} tint={tone === "on" ? "bot" : undefined} className={className}>
      {children}
    </Tile>
  );
}

export type PillTone = "ok" | "warn" | "off" | "wait" | "bad";

/** "● Online", "Waiting…": the state of a thing, in a pill. `dot` draws the leading dot. */
export function StatusPill({ tone, dot, children }: { tone: PillTone; dot?: boolean; children: ReactNode }) {
  return (
    <Chip tone={tone === "off" || tone === "wait" ? undefined : tone} dot={dot}>
      {children}
    </Chip>
  );
}

/** A row of a list card: an icon or avatar, two lines, and whatever goes on the right. */
export function ListRow({
  sub,
  ...rest
}: {
  lead?: ReactNode;
  title: ReactNode;
  sub?: ReactNode;
  end?: ReactNode;
  className?: string;
} & Omit<React.HTMLAttributes<HTMLElement>, "title" | "onClick">) {
  return <Row {...rest} detail={sub} />;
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
      <BoneRows rows={rows} lead={tile ? "tile" : "none"} end={56} />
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
      className="min-w-[190px] p-[5px]"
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
              "flex h-9 w-full items-center gap-2.5 rounded-[9px] px-2.5 text-left text-[13px] hover:bg-hover focus-visible:bg-hover",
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
        className="kf-icon-btn"
      >
        <EllipsisIcon size={16} aria-hidden="true" />
      </button>
      {open && <MenuPopup anchor={anchor} label={label} items={items} onClose={() => setOpen(false)} />}
    </>
  );
}
