// What a page says to the person: a banner, an error with its way out, a place with nothing in it yet.
import { clsx } from "clsx";
import type { HTMLAttributes, ReactNode } from "react";
import { CheckIcon, TriangleAlertIcon } from "../../../icons";
import { t } from "../../../lib/i18n";
import { Pill } from "../../ui";
import { KinbotMark } from "../KinbotMark";
import type { KinbotMood } from "../../../lib/kinbot/kinbotMood";

export type NoteTone = "warn" | "danger" | "success" | "info";

/** A banner: what happened in bold, one sentence, and one button. */
export function Note({
  tone = "info",
  icon,
  title,
  action,
  className,
  children,
  ...rest
}: Omit<HTMLAttributes<HTMLDivElement>, "title"> & {
  tone?: NoteTone;
  icon?: ReactNode;
  title?: ReactNode;
  action?: ReactNode;
}) {
  const own = tone === "success" ? <CheckIcon size={16} /> : tone === "info" ? null : <TriangleAlertIcon size={16} />;
  const shown = icon === undefined ? own : icon;
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      data-tone={tone}
      {...rest}
      className={clsx("kf-note kin-swap", className)}
    >
      {shown && (
        <span aria-hidden="true" className="kf-note-icon">
          {shown}
        </span>
      )}
      <div className="kf-note-copy">
        {title && <strong>{title}</strong>}
        {children}
      </div>
      {action}
    </div>
  );
}

/** Something didn't load or didn't save: plain words, and Try again. */
export function ErrorNote({
  title,
  onRetry,
  retry = t("field.tryAgain"),
  busy,
  children,
}: {
  title?: ReactNode;
  onRetry?: () => void;
  retry?: string;
  busy?: boolean;
  children?: ReactNode;
}) {
  return (
    <Note
      tone="danger"
      title={title}
      action={
        onRetry && (
          <Pill variant="soft" onClick={onRetry} loading={busy}>
            {retry}
          </Pill>
        )
      }
    >
      {children}
    </Note>
  );
}

/** Nothing here yet: a character, a title, one line, one action. It fits the card it is in. */
export function Empty({
  art,
  mood = "idle",
  title,
  children,
  action,
  className,
}: {
  /** A drawing of the subject's own; Kinbot's face when there is none. */
  art?: ReactNode;
  mood?: KinbotMood;
  title: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={clsx("kf-empty", className)}>
      <div className="kf-empty-art" aria-hidden="true">
        {art ?? <KinbotMark size={64} mood={mood} follow />}
      </div>
      <p className="kf-empty-title">{title}</p>
      {children && <p className="kf-empty-text">{children}</p>}
      {action}
    </div>
  );
}
