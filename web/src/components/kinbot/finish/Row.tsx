// A group of rows, and one row: what it is at the left (a tile, a title, one quiet line) and what you do with it at the right.
// Inside a group the right column is as wide as its widest control, so the controls of every row line up (subgrid).
import { clsx } from "clsx";
import type { HTMLAttributes, ReactNode } from "react";
import { ChevronRightIcon } from "../../../icons";

export function Rows({ className, children, ...rest }: HTMLAttributes<HTMLDivElement> & { children: ReactNode }) {
  return (
    <div {...rest} className={clsx("kf-rows settings-card", className)}>
      {children}
    </div>
  );
}

export function Row({
  lead,
  title,
  detail,
  detailTone,
  status,
  end,
  onClick,
  disabled,
  stack,
  className,
  children,
  ...rest
}: Omit<HTMLAttributes<HTMLElement>, "title"> & {
  /** A `Tile`, a face. */
  lead?: ReactNode;
  title: ReactNode;
  detail?: ReactNode;
  detailTone?: "warn" | "danger";
  /** The state of a save (`Saved`): it floats beside the control, so nothing moves when it shows. */
  status?: ReactNode;
  /** The control, the chip, the menu. */
  end?: ReactNode;
  /** The whole row is one button, with a chevron at its end. */
  onClick?: () => void;
  disabled?: boolean;
  /** The control goes under the words, across the card. */
  stack?: boolean;
  /** Under the title and its line (an error, a list). */
  children?: ReactNode;
}) {
  const Tag = onClick ? "button" : "div";
  return (
    <Tag
      {...(onClick ? { type: "button" as const, onClick, disabled } : null)}
      {...rest}
      data-press={onClick ? "" : undefined}
      data-stack={stack ? "" : undefined}
      className={clsx("kf-row", className)}
    >
      <span className="kf-row-main">
        {lead}
        <span className="kf-row-copy">
          <span className="kf-row-title">{title}</span>
          {detail && (
            <span className="kf-row-detail block" data-tone={detailTone}>
              {detail}
            </span>
          )}
          {children}
        </span>
      </span>
      {(end !== undefined || status || onClick) && (
        <span className="kf-row-end">
          {status && <span className="kf-row-status">{status}</span>}
          {end}
          {onClick && <ChevronRightIcon size={18} aria-hidden="true" className="kf-row-chevron" />}
        </span>
      )}
    </Tag>
  );
}
