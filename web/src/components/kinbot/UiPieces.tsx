// (#204) The display pieces of the catalog: layout, text, figures, bars, steps, a table, a list, a picture, a link. Each one
// draws what the bot wrote as plain text (React text nodes: nothing a bot writes is read as markup), in Kinbot's own look.
// The renderer hands a piece its props only (the spec was checked before: see `shared/ui-spec.mts`), and a piece still
// draws nothing for a value it doesn't understand, so a card that got in by another way can't draw what the catalog refuses.
import { useId, useState, type ReactNode } from "react";
import { CheckIcon, ChevronDownIcon, ImageIcon, SearchIcon, TriangleAlertIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { safeUrl } from "../../../../shared/ui-spec.mts";
import { Strip } from "./Strip";
import { Sparkline, UiChart, type ChartSeries } from "./UiChart";
import { uiIcon } from "./uiIcons";
import { useUiCard } from "./uiContext";

type P = Record<string, any>;
const str = (value: unknown) => (typeof value === "string" ? value : "");
const list = <T,>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);
const num = (value: unknown, fallback = 0) => (typeof value === "number" && Number.isFinite(value) ? value : fallback);
const pick = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
  typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
const COLORS = ["accent", "teal", "orange", "pink", "violet", "blue", "green", "amber", "red", "gray"] as const;
const color = (value: unknown) => pick(value, COLORS, "accent");

export function UiStack({ props, children }: { props: P; children?: ReactNode }) {
  return (
    <div
      className="uic-stack"
      data-direction={pick(props.direction, ["column", "row"], "column")}
      data-gap={pick(props.gap, ["sm", "md", "lg"], "md")}
      data-align={pick(props.align, ["start", "center", "end", "stretch"], "stretch")}
    >
      {children}
    </div>
  );
}

export function UiGrid({ props, children }: { props: P; children?: ReactNode }) {
  const columns = Math.min(4, Math.max(1, Math.round(num(props.columns, 2))));
  return (
    <div
      className="uic-grid-cols"
      data-gap={pick(props.gap, ["sm", "md", "lg"], "md")}
      style={{ "--uic-cols": columns } as never}
    >
      {children}
    </div>
  );
}

export function UiGroup({ props, children }: { props: P; children?: ReactNode }) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id} className="uic-group">
      <p id={id} className="uic-group-label">
        {uiIcon(props.icon, 14)}
        <span>{str(props.label)}</span>
      </p>
      {children}
    </div>
  );
}

export const UiDivider = () => <hr className="uic-divider" />;

export function UiText({ props }: { props: P }) {
  return (
    <p
      className="uic-text"
      data-variant={pick(props.variant, ["body", "muted", "small", "label", "heading", "mono", "big"], "body")}
      data-tone={pick(props.tone, ["neutral", "success", "danger", "warning", "accent"], "neutral")}
    >
      {str(props.text)}
    </p>
  );
}

export function UiStat({ props }: { props: P }) {
  const tone = pick(props.tone, ["neutral", "good", "bad", "warning"], "neutral");
  const trend = list<number>(props.trend).filter((value) => typeof value === "number" && Number.isFinite(value));
  const sparkColor = tone === "bad" ? "red" : tone === "warning" ? "amber" : tone === "good" ? "green" : "teal";
  const hasTrend = trend.length >= 2;
  return (
    <div
      className="uic-stat"
      data-delta-at={props.deltaAt === "end" ? "end" : undefined}
      data-has-trend={hasTrend ? "" : undefined}
    >
      {props.label && <p className="uic-stat-label">{str(props.label)}</p>}
      <div className="uic-stat-main">
        <p className="uic-stat-value">
          {props.prefix && <span className="uic-stat-affix">{str(props.prefix)}</span>}
          <span>{str(props.value)}</span>
        </p>
        {props.delta && !hasTrend && (
          <span className="uic-delta" data-tone={tone}>
            {tone === "warning" || tone === "bad" ? <TriangleAlertIcon size={12} aria-hidden="true" /> : null}
            {str(props.delta)}
          </span>
        )}
        {hasTrend && <Sparkline values={trend} color={sparkColor} />}
      </div>
      {props.suffix && <p className="uic-stat-suffix">{str(props.suffix)}</p>}
      {props.delta && hasTrend && (
        <p className="uic-stat-delta" data-tone={tone}>
          {str(props.delta)}
        </p>
      )}
      {props.note && <p className="uic-stat-suffix">{str(props.note)}</p>}
    </div>
  );
}

export function UiBadge({ props }: { props: P }) {
  const tone = pick(props.tone, ["neutral", "success", "warning", "danger", "info", "accent"], "neutral");
  return (
    <span className="rich-chip uic-badge" data-tone={tone}>
      {uiIcon(props.icon, 12)}
      {str(props.text)}
    </span>
  );
}

export function UiNote({ props }: { props: P }) {
  return (
    <Strip tone="info" icon={uiIcon(props.icon ?? "sparkles", 16)} className="uic-note">
      {str(props.text)}
    </Strip>
  );
}

export function UiProgress({ props }: { props: P }) {
  const max = Math.max(1, num(props.max, 100));
  const value = Math.min(max, Math.max(0, num(props.value)));
  const label = str(props.label);
  return (
    <div
      className="uic-progress"
      data-tone={pick(props.tone, ["accent", "success", "danger", "warning", "neutral"], "accent")}
    >
      {(label || props.valueLabel) && (
        <p className="uic-progress-row">
          <span>{label}</span>
          <span className="uic-progress-value">{str(props.valueLabel)}</span>
        </p>
      )}
      <div
        role="progressbar"
        aria-label={label || str(props.valueLabel) || undefined}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-valuetext={str(props.valueLabel) || undefined}
        className="uic-bar"
      >
        <span style={{ width: `${(value / max) * 100}%` }} />
      </div>
    </div>
  );
}

type BarItem = { label?: string; detail?: string; value?: number; valueLabel?: string; color?: string; icon?: string };
export function UiBarList({ props }: { props: P }) {
  const items = list<BarItem>(props.items);
  const peak = Math.max(1, ...items.map((item) => num(item.value)));
  const total = items.reduce((sum, item) => sum + num(item.value), 0) || 1;
  const mono = props.mono === true;
  return (
    <div className="uic-bars" data-mono={mono ? "" : undefined}>
      {props.stacked === true && (
        <div
          className="uic-stacked"
          role="img"
          aria-label={items.map((item) => `${str(item.label)} ${str(item.valueLabel)}`).join(", ")}
        >
          {items.map((item, index) => (
            <span
              key={index}
              style={{ flexGrow: num(item.value) / total, background: `var(--uic-${color(item.color)})` }}
            />
          ))}
        </div>
      )}
      <ul className="uic-bars-list">
        {items.map((item, index) => (
          <li
            key={index}
            className="uic-bar-row"
            data-fill={mono ? "" : undefined}
            style={
              {
                "--uic-c": `var(--uic-${color(item.color)})`,
                "--uic-share": `${(num(item.value) / peak) * 100}%`,
              } as never
            }
          >
            {!mono && item.icon && <span className="uic-bar-tile">{uiIcon(item.icon, 18)}</span>}
            <span className="uic-bar-text">
              <span className="uic-bar-label">{str(item.label)}</span>
              {item.detail && <span className="uic-bar-detail">{str(item.detail)}</span>}
            </span>
            {!mono && (
              <span className="uic-bar-track" aria-hidden="true">
                <span />
              </span>
            )}
            <span className="uic-bar-value">{str(item.valueLabel)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function UiChartPiece({ props }: { props: P }) {
  const series = list<{ name?: string; values?: number[]; color?: string }>(props.series)
    .filter((entry) => Array.isArray(entry.values) && entry.values.length >= 2)
    .map((entry, index): ChartSeries => ({
      name: str(entry.name),
      values: entry.values as number[],
      color: entry.color ? color(entry.color) : index === 0 ? "accent" : COLORS[(index + 1) % COLORS.length]!,
    }));
  if (!series.length) return null;
  const marker =
    props.marker && typeof props.marker === "object" ? (props.marker as { index?: number; label?: string }) : null;
  return (
    <UiChart
      kind={pick(props.kind, ["line", "area", "bar"], "line")}
      label={str(props.label)}
      series={series}
      ticks={list<string>(props.ticks)}
      marker={marker && typeof marker.index === "number" ? { index: marker.index, label: marker.label } : undefined}
      unit={str(props.unit) || undefined}
    />
  );
}

type Step = { title?: string; meta?: string; state?: string; text?: string; progress?: number; progressLabel?: string };
export function UiSteps({ props }: { props: P }) {
  const items = list<Step>(props.items);
  return (
    <ol className="uic-steps">
      {items.map((item, index) => {
        const state = pick(item.state, ["done", "now", "next"], "next");
        return (
          <li key={index} className="uic-step" data-state={state} aria-current={state === "now" ? "step" : undefined}>
            <span className="uic-step-dot" aria-hidden="true">
              {state === "done" ? <CheckIcon size={13} /> : state === "now" ? <span /> : null}
            </span>
            <span className="uic-step-title">
              <span className="sr-only">{t(`ui.step.${state}`)}: </span>
              {str(item.title)}
            </span>
            {item.meta && <span className="uic-step-meta">{str(item.meta)}</span>}
            {(item.text || item.progress !== undefined) && state === "now" && (
              <div className="uic-step-body">
                {item.progress !== undefined && (
                  <UiProgress
                    props={{
                      value: item.progress,
                      label: str(item.progressLabel),
                      valueLabel: `${Math.round(num(item.progress))}%`,
                    }}
                  />
                )}
                {item.text && <p className="uic-step-text">{str(item.text)}</p>}
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}

const TABLE_PREVIEW = 8;
export function UiTable({ props }: { props: P }) {
  const columns = list<{ label?: string; align?: string; mono?: boolean }>(props.columns);
  const rows = list<string[]>(props.rows);
  const [all, setAll] = useState(false);
  const shown = all || rows.length <= TABLE_PREVIEW + 1 ? rows : rows.slice(0, TABLE_PREVIEW);
  const id = useId();
  return (
    <div className="uic-table">
      <div
        className="uic-table-scroll"
        role="region"
        tabIndex={0}
        aria-labelledby={props.caption ? id : undefined}
        aria-label={props.caption ? undefined : str(columns[0]?.label)}
      >
        <table>
          {props.caption && (
            <caption id={id} className="sr-only">
              {str(props.caption)}
            </caption>
          )}
          <thead>
            <tr>
              {columns.map((column, index) => (
                <th key={index} scope="col" data-align={column.align === "end" ? "end" : undefined}>
                  {str(column.label)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {columns.map((column, index) => (
                  <td
                    key={index}
                    data-align={column.align === "end" ? "end" : undefined}
                    data-mono={column.mono ? "" : undefined}
                  >
                    {str(row[index])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && (
          <p className="uic-table-empty">
            <SearchIcon size={16} aria-hidden="true" />
            {str(props.empty) || t("ui.table.empty")}
          </p>
        )}
      </div>
      {rows.length > TABLE_PREVIEW + 1 && (
        <button type="button" className="uic-more" aria-expanded={all} onClick={() => setAll((value) => !value)}>
          {all ? t("ui.table.less") : t("ui.table.more", { count: rows.length - TABLE_PREVIEW })}
          <ChevronDownIcon size={14} aria-hidden="true" className="uic-more-caret" />
        </button>
      )}
    </div>
  );
}

export function UiList({ props }: { props: P }) {
  const items = list<{ title?: string; description?: string; trailing?: string; icon?: string }>(props.items);
  return (
    <ul className="uic-list">
      {items.map((item, index) => (
        <li key={index} className="uic-list-row">
          {item.icon && <span className="uic-bar-tile">{uiIcon(item.icon, 18)}</span>}
          <span className="uic-bar-text">
            <span className="uic-bar-label">{str(item.title)}</span>
            {item.description && <span className="uic-bar-detail">{str(item.description)}</span>}
          </span>
          {item.trailing && <span className="uic-bar-value">{str(item.trailing)}</span>}
        </li>
      ))}
    </ul>
  );
}

/**
 * A picture from outside. Loading it tells the host that someone looked, so it waits for a tap; the address must be an
 * https one the catalog accepts (checked again here), and no referrer goes with the request. A card that is only being
 * read after its answer (frozen) never loads one.
 */
export function UiImage({ props }: { props: P }) {
  const { frozen } = useUiCard();
  const [state, setState] = useState<"ask" | "loading" | "failed">("ask");
  const src = safeUrl(str(props.src), ["https"]);
  if (!src) return null;
  const host = new URL(src).hostname;
  const ratio = pick(props.ratio, ["wide", "square", "tall"], "wide");
  return (
    <figure className="uic-image" data-ratio={ratio}>
      <div className="uic-image-box">
        {state === "loading" ? (
          <img
            src={src}
            alt={str(props.alt)}
            referrerPolicy="no-referrer"
            loading="lazy"
            decoding="async"
            onError={() => setState("failed")}
          />
        ) : (
          <div className="uic-image-ask">
            <ImageIcon size={22} aria-hidden="true" />
            {state === "failed" ? (
              <p>{t("ui.image.unavailable")}</p>
            ) : (
              <>
                <p>{str(props.alt)}</p>
                <button type="button" className="uic-more" disabled={frozen} onClick={() => setState("loading")}>
                  {t("ui.image.show")}
                </button>
                <p className="uic-image-hint">{t("ui.image.hint", { host })}</p>
              </>
            )}
          </div>
        )}
      </div>
      {props.caption && <figcaption>{str(props.caption)}</figcaption>}
    </figure>
  );
}

export function UiLink({ props }: { props: P }) {
  const href = safeUrl(str(props.href), ["https", "http", "mailto"]);
  if (!href) return <span>{str(props.label)}</span>;
  const where = href.startsWith("mailto:") ? href.slice(7) : new URL(href).hostname;
  return (
    <a
      className="uic-link"
      href={href}
      target="_blank"
      rel="noopener noreferrer nofollow"
      title={t("ui.link.hint", { host: where })}
    >
      {str(props.label)}
      <span className="uic-link-host">{where}</span>
    </a>
  );
}
