// The colour picker of the theme editor (issue #118): a square for saturation and brightness, a hue slider, and the value
// in HEX, RGB or OKLCH. Dragging calls `onChange` every frame, so the live preview follows. A colour with transparency (a
// hover tint) keeps its transparency: the picker only changes the colour under it.
import { useEffect, useRef, useState } from "react";
import { parseColor, toHex, toOklchString, toRgbString, type Rgb } from "../../../../shared/theme-color.mts";
import { Segmented } from "./Segmented";
import { t } from "../../lib/i18n";

type Format = "hex" | "rgb" | "oklch";
type Hsv = { h: number; s: number; v: number };

const clamp = (n: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, n));

export function rgbToHsv({ r, g, b }: Rgb): Hsv {
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B);
  const d = max - Math.min(R, G, B);
  let h = 0;
  if (d) h = max === R ? ((G - B) / d) % 6 : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
  return { h: (h * 60 + 360) % 360, s: max ? d / max : 0, v: max };
}

export function hsvToRgb({ h, s, v }: Hsv, a = 1): Rgb {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return (v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255;
  };
  return { r: f(5), g: f(3), b: f(1), a };
}

const write = (rgb: Rgb, format: Format) =>
  format === "hex" ? toHex(rgb) : format === "rgb" ? toRgbString(rgb) : toOklchString(rgb);

const FORMATS = [
  { id: "hex", label: "HEX" },
  { id: "rgb", label: "RGB" },
  { id: "oklch", label: "OKLCH" },
] as const;

/** Runs `fn` at most once per animation frame with the latest argument, for a drag. */
function useFrame<T>(fn: (value: T) => void) {
  const latest = useRef<T>(undefined as T);
  const frame = useRef(0);
  const call = useRef(fn);
  useEffect(() => {
    call.current = fn;
  });
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  return (value: T) => {
    latest.current = value;
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      call.current(latest.current);
    });
  };
}

/** Pointer capture on `element`, calling `apply` with the position (0 to 1) on every move until the pointer is let go. */
function drag(element: HTMLElement, event: React.PointerEvent, apply: (x: number, y: number) => void) {
  element.setPointerCapture(event.pointerId);
  const move = (e: PointerEvent | React.PointerEvent) => {
    const box = element.getBoundingClientRect();
    apply(clamp((e.clientX - box.left) / box.width), clamp((e.clientY - box.top) / box.height));
  };
  move(event);
  const onMove = (e: PointerEvent) => move(e);
  const stop = () => {
    element.removeEventListener("pointermove", onMove);
    element.removeEventListener("pointerup", stop);
    element.removeEventListener("pointercancel", stop);
  };
  element.addEventListener("pointermove", onMove);
  element.addEventListener("pointerup", stop);
  element.addEventListener("pointercancel", stop);
}

/** Arrow keys move a slider by 2 % (10 % with Shift). */
function keys(event: React.KeyboardEvent, change: (dx: number, dy: number) => void) {
  const step = event.shiftKey ? 0.1 : 0.02;
  const move: Record<string, [number, number]> = {
    ArrowLeft: [-step, 0],
    ArrowRight: [step, 0],
    ArrowUp: [0, -step],
    ArrowDown: [0, step],
  };
  const m = move[event.key];
  if (!m) return;
  event.preventDefault();
  change(m[0], m[1]);
}

export function ThemeColourPicker({
  value,
  onChange,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
}) {
  const parsed = parseColor(value) ?? { r: 0, g: 0, b: 0, a: 1 };
  const [format, setFormat] = useState<Format>("hex");
  // Hue and saturation live here, because a grey or a black has none to read back from the colour.
  const [hsv, setHsv] = useState<Hsv>(() => rgbToHsv(parsed));
  const [seen, setSeen] = useState(value);
  const [sent, setSent] = useState<string | null>(null);
  const [typed, setTyped] = useState<string | null>(null);

  // A colour changed from outside (Fix, Reset) moves the handles too; one this picker just sent does not.
  if (seen !== value) {
    setSeen(value);
    if (sent !== value) {
      setSent(null);
      setHsv((current) =>
        parsed.r === parsed.g && parsed.g === parsed.b ? { ...current, v: rgbToHsv(parsed).v, s: 0 } : rgbToHsv(parsed),
      );
    }
  }

  const emit = useFrame((next: Hsv) => {
    const out = write(hsvToRgb(next, parsed.a), "hex");
    setSent(out);
    onChange(out);
  });
  const set = (next: Hsv) => {
    setHsv(next);
    emit(next);
  };

  const commitText = (raw: string) => {
    setTyped(raw);
    const c = parseColor(raw);
    if (!c) return;
    const out = write({ ...c, a: parsed.a }, "hex");
    setHsv(rgbToHsv(c));
    setSent(out);
    onChange(out);
  };

  // While the field is being typed in it shows what was typed; otherwise the colour, in the format chosen.
  const shown = typed ?? (format === "hex" ? write(parsed, "hex").toUpperCase() : write(parsed, format));

  const pure = toHex(hsvToRgb({ h: hsv.h, s: 1, v: 1 })).slice(0, 7);
  return (
    <div className="kin-picker" role="group" aria-label={t("picker.colourOf", { label })}>
      <div
        className="kin-picker-area"
        style={{ background: pure }}
        role="slider"
        tabIndex={0}
        aria-label={t("picker.satBright", { label })}
        aria-valuetext={t("picker.values", { s: Math.round(hsv.s * 100), b: Math.round(hsv.v * 100) })}
        aria-valuenow={Math.round(hsv.v * 100)}
        onPointerDown={(e) => drag(e.currentTarget, e, (x, y) => set({ ...hsv, s: x, v: 1 - y }))}
        onKeyDown={(e) => keys(e, (dx, dy) => set({ ...hsv, s: clamp(hsv.s + dx), v: clamp(hsv.v - dy) }))}
      >
        <i className="kin-picker-handle" style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%` }} />
      </div>
      <div
        className="kin-picker-hue"
        role="slider"
        tabIndex={0}
        aria-label={t("picker.hue", { label })}
        aria-valuemin={0}
        aria-valuemax={360}
        aria-valuenow={Math.round(hsv.h)}
        onPointerDown={(e) => drag(e.currentTarget, e, (x) => set({ ...hsv, h: x * 359.9 }))}
        onKeyDown={(e) => keys(e, (dx) => set({ ...hsv, h: clamp(hsv.h / 360 + dx) * 360 }))}
      >
        <i className="kin-picker-handle" style={{ left: `${(hsv.h / 360) * 100}%` }} />
      </div>
      <div className="kin-picker-fields">
        <Segmented
          items={FORMATS}
          value={format}
          onChange={setFormat}
          label={t("picker.format")}
          className="kin-picker-format"
        />
        <input
          className="kin-picker-input"
          aria-label={t("picker.value", { label, format })}
          spellCheck={false}
          autoComplete="off"
          value={shown}
          onBlur={() => setTyped(null)}
          onChange={(event) => commitText(event.target.value)}
          data-bad={(!!shown && !parseColor(shown)) || undefined}
        />
      </div>
    </div>
  );
}
