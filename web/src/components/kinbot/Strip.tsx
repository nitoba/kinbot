// A one-line notice inside a card: an amber warning, a red failure, a neutral note, with an action at its end when there
// is one (Dismiss, Take over). `role` is the caller's: "alert" for a failure, "status" for a note the person should hear.
import { clsx } from "clsx";
import type { ReactNode } from "react";
import "./rich.css";

export type StripTone = "warn" | "danger" | "info" | "muted";

export function Strip({
  tone = "muted",
  icon,
  action,
  role,
  className,
  children,
  ...rest
}: {
  tone?: StripTone;
  icon?: ReactNode;
  action?: ReactNode;
  role?: "status" | "alert";
  className?: string;
  children: ReactNode;
} & Omit<React.HTMLAttributes<HTMLDivElement>, "role">) {
  return (
    <div {...rest} role={role} data-tone={tone} className={clsx("rich-strip", className)}>
      {icon && (
        <span aria-hidden="true" className="rich-strip-icon">
          {icon}
        </span>
      )}
      <span className="rich-strip-text">{children}</span>
      {action}
    </div>
  );
}
