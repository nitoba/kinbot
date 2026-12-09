// An answer row: the whole row is the button. A letter tile (or a box for "choose all"), the answer, one quiet line under
// it, and whatever sits at the right (a spinner while it goes out, the check once it is chosen). Chosen = the card's tint
// and a 1.5 px border in it; hover only darkens the border. The check draws itself in 160 ms (reduced motion: already drawn).
import { clsx } from "clsx";
import type { ElementType, ReactNode } from "react";
import "./rich.css";

/** The tick, drawn as a stroke so it can draw itself. */
export function DrawnCheck({ size = 14, className }: { size?: number; className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={clsx("rich-check", className)}
    >
      <path d="M3.5 8.6 6.7 11.8 12.6 4.6" pathLength={1} />
    </svg>
  );
}

export function OptionRow({
  as: Tag = "button",
  lead,
  title,
  description,
  selected,
  checkbox,
  busy,
  trailing,
  className,
  ...rest
}: {
  as?: ElementType;
  /** What sits in the 28 px tile: a letter, an icon. For a checkbox row the tile is the box and this is ignored. */
  lead?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  selected?: boolean;
  /** "Choose all that apply": the tile is a box that fills with a drawn check. */
  checkbox?: boolean;
  /** The answer is on its way: a spinner at the right. */
  busy?: boolean;
  trailing?: ReactNode;
  className?: string;
  [key: string]: unknown;
}) {
  const isButton = Tag === "button";
  return (
    <Tag
      {...(isButton ? { type: "button" } : null)}
      {...rest}
      {...(isButton && selected !== undefined ? { "aria-pressed": selected } : null)}
      data-selected={selected ? "" : undefined}
      data-busy={busy ? "" : undefined}
      className={clsx("rich-option", className)}
    >
      <span className="rich-option-lead" data-box={checkbox ? "" : undefined} aria-hidden="true">
        {checkbox ? selected && <DrawnCheck size={14} /> : lead}
      </span>
      <span className="rich-option-copy">
        <span className="rich-option-title">{title}</span>
        {description && <span className="rich-option-desc">{description}</span>}
      </span>
      {busy ? (
        <span role="presentation" className="rich-busy" />
      ) : trailing ? (
        <span className="rich-option-trail">{trailing}</span>
      ) : (
        !checkbox && selected && <DrawnCheck size={16} className="rich-option-trail" />
      )}
    </Tag>
  );
}
