// The small marks: a state in a chip, a count in a badge, how much is left in a meter, "Saved" in a row.
import { clsx } from "clsx";
import type { ReactNode } from "react";
import { t } from "../../../lib/i18n";
import { DrawnCheck } from "../OptionRow";

export type ChipTone = "ok" | "warn" | "bad" | "bot";

/** "Ready", "Needs sign-in". `dot` leads it; `plain` drops the box (at the end of a row that already has a chevron). */
export function Chip({
  tone,
  dot,
  plain,
  className,
  children,
}: {
  tone?: ChipTone;
  dot?: boolean;
  plain?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span data-tone={tone} data-plain={plain ? "" : undefined} className={clsx("kf-chip", className)}>
      {dot && <i aria-hidden="true" />}
      {children}
    </span>
  );
}

/** A count. Keyed on its number, so a new one pops. */
export function Badge({ tone, children }: { tone?: "warn" | "action"; children: number | string }) {
  return (
    <span key={children} data-tone={tone} className="kf-badge kin-count">
      {children}
    </span>
  );
}

/** `value` of 100, drawn from 0 the first time and moved to each new value after. `label` and `end` are the words over it. */
export function Meter({
  value,
  tone,
  label,
  end,
  name,
  color,
}: {
  value: number;
  tone?: "warn" | "danger";
  label?: ReactNode;
  end?: ReactNode;
  /** What it measures, for a screen reader. */
  name: string;
  color?: string;
}) {
  const shown = Math.min(100, Math.max(0, value));
  return (
    <div data-warn={tone === "warn" || undefined}>
      {(label || end) && (
        <div className="kf-meter-words">
          <b data-tone={tone}>{label}</b>
          {end && <span className="min-w-0 truncate">{end}</span>}
        </div>
      )}
      <div
        role="meter"
        aria-label={name}
        aria-valuenow={Math.round(shown)}
        aria-valuemin={0}
        aria-valuemax={100}
        data-tone={tone}
        className="kf-meter"
      >
        <span style={{ ["--value" as string]: shown, ...(color ? { ["--tint" as string]: color } : null) }} />
      </div>
    </div>
  );
}

/** "✓ Saved", in the row that was saved. */
export function Saved({ leaving }: { leaving?: boolean }) {
  return (
    <span role="status" data-leaving={leaving || undefined} className="kf-saved kin-swap kin-field-status">
      <span aria-hidden="true" className="kin-count grid">
        <DrawnCheck size={14} />
      </span>
      {t("field.saved")}
    </span>
  );
}
