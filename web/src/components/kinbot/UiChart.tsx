// (#204) The chart of a bot's card, drawn by Kinbot as SVG (no chart library): a line, an area or bars, the last value
// marked, one change flagged with a label. It reads in light and dark through the card's colour tokens, and draws itself
// in 180 ms (a line unrolls, bars rise) unless the person asked for less motion. A screen reader gets the bot's `label`
// and the latest value; the picture is decoration.
import { useId } from "react";
import { t } from "../../lib/i18n";

export type ChartSeries = { name: string; values: number[]; color: string };

const W = 640;
const H = 180;
const PAD = { top: 14, right: 10, bottom: 6, left: 6 };

const colorVar = (color: string) => `var(--uic-${color})`;

/** The y position and the scale of every series together: a chart of two series compares them on the same axis. */
function scaleOf(series: ChartSeries[], kind: string) {
  const all = series.flatMap((entry) => entry.values);
  const low = kind === "bar" ? Math.min(0, ...all) : Math.min(...all);
  const high = Math.max(...all);
  const pad = kind === "bar" ? 0 : (high - low || 1) * 0.12;
  const min = kind === "bar" ? low : low - pad;
  const max = high + pad;
  return { min, max: max === min ? min + 1 : max };
}

export function UiChart({
  kind,
  label,
  series,
  ticks,
  marker,
  unit,
}: {
  kind: "line" | "area" | "bar";
  label: string;
  series: ChartSeries[];
  ticks?: string[];
  marker?: { index: number; label?: string };
  unit?: string;
}) {
  const id = useId().replace(/:/g, "");
  const { min, max } = scaleOf(series, kind);
  const count = Math.max(...series.map((entry) => entry.values.length));
  const innerW = W - PAD.left - PAD.right;
  const innerH = H - PAD.top - PAD.bottom;
  const x = (index: number) => PAD.left + (count === 1 ? innerW / 2 : (index / (count - 1)) * innerW);
  const y = (value: number) => PAD.top + innerH - ((value - min) / (max - min)) * innerH;
  const first = series[0]!;
  const latest = first.values.at(-1)!;
  const gridLines = [0.25, 0.5, 0.75].map((share) => PAD.top + innerH * share);
  const markerAt = marker && marker.index < count ? marker.index : null;
  return (
    <figure className="uic-chart" data-kind={kind}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`${label}. ${t("ui.chart.last", { value: `${latest}${unit ? ` ${unit}` : ""}` })}`}
        className="uic-chart-svg"
      >
        {gridLines.map((line) => (
          <line key={line} x1={PAD.left} x2={W - PAD.right} y1={line} y2={line} className="uic-grid" />
        ))}
        {series.map((entry, seriesIndex) => {
          const color = colorVar(entry.color);
          if (kind === "bar") {
            const slot = innerW / count;
            const barW = Math.max(3, Math.min(20, slot * 0.5)) / (series.length > 1 ? series.length : 1);
            const zero = y(Math.max(min, 0));
            return (
              <g key={seriesIndex} fill={color} className="uic-bars">
                {entry.values.map((value, index) => {
                  const top = y(value);
                  const cx = PAD.left + slot * (index + 0.5) + (seriesIndex - (series.length - 1) / 2) * barW;
                  return (
                    <rect
                      key={index}
                      x={cx - barW / 2}
                      y={Math.min(top, zero)}
                      width={barW}
                      height={Math.max(1.5, Math.abs(zero - top))}
                      rx={Math.min(4, barW / 2)}
                      style={{ animationDelay: `${Math.min(index, 20) * 8}ms` }}
                    />
                  );
                })}
              </g>
            );
          }
          const points = entry.values.map((value, index) => `${x(index).toFixed(1)},${y(value).toFixed(1)}`);
          const line = `M${points.join("L")}`;
          const area = `${line}L${x(entry.values.length - 1).toFixed(1)},${PAD.top + innerH}L${x(0).toFixed(1)},${PAD.top + innerH}Z`;
          const gradient = `${id}-${seriesIndex}`;
          return (
            <g key={seriesIndex}>
              {kind === "area" && (
                <>
                  <defs>
                    <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
                      <stop offset="0" stopColor={color} stopOpacity="0.30" />
                      <stop offset="1" stopColor={color} stopOpacity="0.06" />
                    </linearGradient>
                  </defs>
                  <path d={area} fill={`url(#${gradient})`} className="uic-area" />
                </>
              )}
              <path
                d={line}
                fill="none"
                stroke={color}
                strokeWidth="2.25"
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
                pathLength={1}
                className="uic-line"
              />
            </g>
          );
        })}
        {markerAt !== null && (
          <line
            x1={x(markerAt)}
            x2={x(markerAt)}
            y1={PAD.top - 6}
            y2={PAD.top + innerH}
            className="uic-marker-line"
            vectorEffect="non-scaling-stroke"
          />
        )}
      </svg>
      {kind !== "bar" && (
        <span
          aria-hidden="true"
          className="uic-chart-dot"
          style={{
            left: `${(x(first.values.length - 1) / W) * 100}%`,
            top: `${(y(latest) / H) * 100}%`,
            background: colorVar(first.color),
          }}
        />
      )}
      {markerAt !== null && marker?.label && (
        <span
          className="uic-marker"
          style={{ left: `${(x(markerAt) / W) * 100}%` }}
          data-flip={markerAt / Math.max(1, count - 1) > 0.55 ? "" : undefined}
        >
          {marker.label}
        </span>
      )}
      {ticks && ticks.length > 0 && (
        <div aria-hidden="true" className="uic-ticks">
          {ticks.map((tick, index) => (
            <span key={index}>{tick}</span>
          ))}
        </div>
      )}
    </figure>
  );
}

/** A small line with no axis: the trend under a figure. */
export function Sparkline({ values, color }: { values: number[]; color: string }) {
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const points = values.map(
    (value, index) =>
      `${((index / (values.length - 1)) * 100).toFixed(1)},${(26 - ((value - min) / span) * 22).toFixed(1)}`,
  );
  return (
    <svg viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true" className="uic-spark">
      <path
        d={`M${points.join("L")}`}
        fill="none"
        stroke={colorVar(color)}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
        pathLength={1}
        className="uic-line"
      />
    </svg>
  );
}
