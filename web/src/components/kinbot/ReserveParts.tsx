// The pieces the reserve model's screens share (#423; boards wQHxQ, kRZJr and the phones of section 52): the choice of when to
// switch, and the state card with its icon, its two sentences and what to do about it.
import type { ReactNode } from "react";
import { RESERVE_AT, type ReserveAt } from "../../../../shared/reserve.mts";
import { t } from "../../lib/i18n";
import { Card, Tile, type CardTone } from "./finish";

export const atLabel = (at: ReserveAt) => (at === 100 ? t("reserve.at.end") : `${at}%`);

/** 80%, 90%, 95% or only at the end: four buttons, the chosen one with its edge lit. */
export function AtChoices({
  value,
  onChange,
  busy,
}: {
  value: ReserveAt;
  onChange: (at: ReserveAt) => void;
  busy?: boolean;
}) {
  const move = (event: React.KeyboardEvent, index: number) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const next = (index + step + RESERVE_AT.length) % RESERVE_AT.length;
    onChange(RESERVE_AT[next]!);
    (event.currentTarget.parentElement?.children[next] as HTMLElement | undefined)?.focus();
  };
  return (
    <div role="radiogroup" aria-label={t("reserve.row.at")} aria-busy={busy || undefined} className="rsv-at">
      {RESERVE_AT.map((at, index) => (
        <button
          key={at}
          type="button"
          role="radio"
          aria-checked={at === value}
          tabIndex={at === value ? 0 : -1}
          onClick={() => at !== value && onChange(at)}
          onKeyDown={(event) => move(event, index)}
        >
          {atLabel(at)}
        </button>
      ))}
    </div>
  );
}

export function StateCard({
  icon,
  title,
  children,
  tone,
  actions,
  state,
}: {
  icon: ReactNode;
  title: string;
  children: ReactNode;
  tone?: Extract<CardTone, "warn" | "danger">;
  actions?: ReactNode;
  /** Which state it is, for the tests and the styles. */
  state: string;
}) {
  return (
    <Card tone={tone} className="rsv-state" data-reserve-state={state}>
      <Tile size={44} tint={tone}>
        {icon}
      </Tile>
      <div className="rsv-state-copy">
        <p className="rsv-state-title">{title}</p>
        <p className="rsv-state-text">{children}</p>
      </div>
      {actions && <div className="rsv-state-actions">{actions}</div>}
    </Card>
  );
}
