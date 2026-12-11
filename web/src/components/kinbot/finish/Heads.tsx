// The heading of a page and of a section in it. Their left edge is the cards' left edge, always.
import { clsx } from "clsx";
import type { HTMLAttributes, ReactNode } from "react";

export function PageHead({ title, subtitle, action }: { title: ReactNode; subtitle?: ReactNode; action?: ReactNode }) {
  return (
    <header className="kf-page-head">
      <div className="min-w-0 flex-1">
        <h1 className="kf-page-title">{title}</h1>
        {subtitle && <p className="kf-page-sub">{subtitle}</p>}
      </div>
      {action}
    </header>
  );
}

export function SectionHead({
  title,
  hint,
  badge,
  action,
  id,
  className,
}: {
  title: ReactNode;
  hint?: ReactNode;
  /** A count beside the title (`Badge`). */
  badge?: ReactNode;
  /** What sits at its right: a search, a button. */
  action?: ReactNode;
  id?: string;
  className?: string;
}) {
  return (
    <div className={clsx("kf-section-head", className)}>
      <div className="kf-section-copy">
        <h3 id={id} className="kf-section-title">
          {title}
          {badge}
        </h3>
        {hint && <p className="kf-section-hint">{hint}</p>}
      </div>
      {action}
    </div>
  );
}

/** A section: its heading, what it holds, and a note under it. */
export function Section({
  title,
  hint,
  badge,
  action,
  note,
  className,
  children,
  ...rest
}: Omit<HTMLAttributes<HTMLElement>, "title"> & {
  title?: ReactNode;
  hint?: ReactNode;
  badge?: ReactNode;
  action?: ReactNode;
  note?: ReactNode;
}) {
  return (
    <section
      aria-label={typeof title === "string" ? title : undefined}
      {...rest}
      className={clsx("kf-section", className)}
    >
      {(title || action) && <SectionHead title={title} hint={hint} badge={badge} action={action} />}
      {children}
      {note && <p className="kf-section-note">{note}</p>}
    </section>
  );
}
