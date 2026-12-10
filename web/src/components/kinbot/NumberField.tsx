// a number field with the app's own stepper. The real <input type="number"> stays (typing, the arrow keys,
// min/max validity, the form's value), but the browser's spin arrows are hidden (controls.css) and two buttons of
// ours step it. The buttons are out of the tab order, since ArrowUp and ArrowDown already step the field.
import { clsx } from "clsx";
import { MinusIcon, PlusIcon } from "../../icons";
import type { InputHTMLAttributes } from "react";
import { t } from "../../lib/i18n";

/** The value after one step from `current` (a number's text, or ""), kept inside `min` and `max`. */
export function stepNumber(current: string, direction: 1 | -1, step = 1, min?: number, max?: number): string {
  const base = Number(current);
  const from =
    current.trim() === "" || !Number.isFinite(base) ? (direction === 1 ? (min ?? 0) - step : (max ?? 0) + step) : base;
  let next = from + direction * step;
  if (min !== undefined) next = Math.max(min, next);
  if (max !== undefined) next = Math.min(max, next);
  return String(next);
}

export function NumberField({
  value,
  onValue,
  min,
  max,
  step = 1,
  className,
  inputClassName,
  disabled,
  ...input
}: Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "value" | "onChange" | "min" | "max" | "step"> & {
  value: string;
  /** The field's new text, from typing or from a stepper button. */
  onValue: (value: string) => void;
  min?: number;
  max?: number;
  step?: number;
  inputClassName?: string;
}) {
  const stepper = (direction: 1 | -1) => (
    <button
      type="button"
      tabIndex={-1}
      disabled={disabled}
      aria-label={direction === 1 ? t("words.increase") : t("words.decrease")}
      onClick={() => onValue(stepNumber(value, direction, step, min, max))}
      className="kin-number-step"
    >
      {direction === 1 ? <PlusIcon size={14} aria-hidden="true" /> : <MinusIcon size={14} aria-hidden="true" />}
    </button>
  );
  return (
    <span className={clsx("kin-number", className)}>
      <input
        {...input}
        type="number"
        value={value}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        onChange={(event) => onValue(event.target.value)}
        className={clsx("kin-number-input", inputClassName)}
      />
      {stepper(-1)}
      {stepper(1)}
    </span>
  );
}
