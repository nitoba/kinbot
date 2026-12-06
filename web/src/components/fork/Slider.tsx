// fork: a range slider in the app's colours. The real <input type="range"> stays (arrows, Home/End, PageUp/PageDown,
// touch dragging and the value a screen reader announces all come with it); fork-controls.css draws the track, the
// filled part and the thumb from the tokens. The filled part follows the value through `--kin-fill`.
import { clsx } from "clsx";
import type { CSSProperties, InputHTMLAttributes } from "react";

export function Slider({
  min = 0,
  max = 100,
  value,
  className,
  style,
  ...input
}: Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "min" | "max" | "value"> & {
  min?: number;
  max?: number;
  value: number;
}) {
  const span = Number(max) - Number(min);
  const fill = span > 0 ? Math.min(100, Math.max(0, ((value - Number(min)) / span) * 100)) : 0;
  return (
    <input
      {...input}
      type="range"
      min={min}
      max={max}
      value={value}
      className={clsx("kin-range", className)}
      style={{ ...style, "--kin-fill": `${fill}%` } as CSSProperties}
    />
  );
}
