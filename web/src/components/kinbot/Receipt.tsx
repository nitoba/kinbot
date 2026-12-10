// What is left of a request after it was answered: one row (a tile, what happened, one quiet line), and when there is
// something behind it (the command, what was asked) a "Show" that opens it under the row. The row is a card of its own
// (radius 20, padding 14 × 18). RowCard is the same row before the answer, for a request that is only one line (a sign-in).
import { clsx } from "clsx";
import type { ReactNode } from "react";
import { useState } from "react";
import { ChevronDownIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { botTokens } from "../../lib/kinbot/botTokens";
import { IconTile, usePanelId } from "./RichCard";

export function RowCard({
  tile,
  title,
  subtitle,
  aside,
  tone,
  color,
  style,
  className,
  children,
  ...rest
}: {
  color?: string;
  tile: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  aside?: ReactNode;
  tone?: "bot" | "warn" | "danger";
  className?: string;
  children?: ReactNode;
} & Omit<React.HTMLAttributes<HTMLElement>, "title">) {
  return (
    <section
      {...rest}
      style={{ ...(color ? botTokens(color) : null), ...style }}
      data-tone={tone ?? "bot"}
      className={clsx("rich-card rich-row fade-up", className)}
    >
      <div className="rich-row-main">
        {tile}
        <div className="rich-head-text">
          <p className="rich-row-title">{title}</p>
          {subtitle && <p className="rich-sub">{subtitle}</p>}
        </div>
        {aside && <div className="rich-row-aside">{aside}</div>}
      </div>
      {children}
    </section>
  );
}

export type ReceiptTone = "success" | "danger" | "neutral" | "tint";

export function Receipt({
  tone = "neutral",
  icon,
  tile,
  title,
  subtitle,
  details,
  note,
  color,
  labels,
  style,
  className,
  ...rest
}: {
  color?: string;
  /** What the disclosure says when it is closed and when it is open; "Show" and "Hide" without it. */
  labels?: { show: string; hide: string };
  /** A line under the row that stays visible (a request that can't be answered any more, with Dismiss). */
  note?: ReactNode;
  tone?: ReceiptTone;
  /** An icon for the tile; `tile` replaces the whole tile (a bot's face). */
  icon?: ReactNode;
  tile?: ReactNode;
  title: ReactNode;
  /** Plain text: it is also what names the Show button. */
  subtitle?: ReactNode;
  /** The command or the question and its answers: one click away. */
  details?: ReactNode;
  className?: string;
} & Omit<React.HTMLAttributes<HTMLElement>, "title">) {
  const [open, setOpen] = useState(false);
  const panel = usePanelId();
  const word = open ? (labels?.hide ?? t("request.hide")) : (labels?.show ?? t("request.show"));
  return (
    <section
      {...rest}
      style={{ ...(color ? botTokens(color) : null), ...style }}
      data-receipt=""
      data-open={open ? "" : undefined}
      className={clsx("rich-card rich-row fade-up", className)}
    >
      <div className="rich-row-main" data-has-details={details ? "" : undefined}>
        {tile ?? <IconTile tint={tone === "tint" ? "tint" : tone}>{icon}</IconTile>}
        <div className="rich-head-text">
          <p className="rich-row-title">{title}</p>
          {subtitle && <p className="rich-sub rich-sub-mono-clip">{subtitle}</p>}
        </div>
        {details && (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={open ? panel : undefined}
            aria-label={typeof title === "string" ? `${word}: ${title}` : word}
            onClick={() => setOpen((value) => !value)}
            className="rich-row-toggle"
          >
            {word}
            <ChevronDownIcon size={14} aria-hidden="true" className="rich-row-caret" />
          </button>
        )}
      </div>
      {note && <div className="rich-receipt-note">{note}</div>}
      {details && open && (
        <div id={panel} className="rich-receipt-detail">
          {details}
        </div>
      )}
    </section>
  );
}
