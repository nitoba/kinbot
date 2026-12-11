// What the meter's popover (desktop) and bottom sheet (phone) say (#65, boards 19 · Desktop, States, Phone).
// One body for both, so they can't drift: the sentence for the state, the bar, the two actions, and for a room the
// breakdown per bot. Never a modal: the person asked for this panel, and it closes the way a popover does.
import { clsx } from "clsx";
import { SparklesIcon, SquarePenIcon } from "../../icons";
import { AMBER_AT, RED_AFTER, tokensLabel, type ContextReading } from "../../lib/kinbot/contextUsage";
import { ShimmerText } from "./Shimmer";
import { t } from "../../lib/i18n";

export type PanelProps = {
  botName: string;
  reading: ContextReading;
  /** The chat's model, as the header chip names it ("GPT-5 · medium"); the panel shows the name only. */
  model: string | null;
  /** A turn is running: summarizing is available after it. */
  busy: boolean;
  /** T3 is writing the summary now. */
  summarizing: boolean;
  /** Offline or a saved copy: the last value stays, the actions don't. */
  offline: boolean;
  freshBusy: boolean;
  onSummarize: () => void;
  onFresh: () => void;
};

const modelName = (model: string | null) => (model ? model.split(" · ")[0] : null);

/** The bar, with its tick at 80 %. */
export function ContextBar({ pct, band, label }: { pct: number; band: "calm" | "warm" | "hot"; label?: string }) {
  return (
    <div
      className="kin-ctx-bar"
      data-band={band}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      aria-label={label ?? t("ctxPanel.pctFull", { pct })}
    >
      <span className="kin-ctx-bar-fill" style={{ width: `${pct}%` }} />
      <span className="kin-ctx-bar-tick" style={{ left: `${RED_AFTER}%` }} aria-hidden="true" />
    </div>
  );
}

function sentence(reading: Extract<ContextReading, { kind: "ok" }>, botName: string) {
  if (reading.pct > RED_AFTER) return t("ctxPanel.past", { limit: RED_AFTER, name: botName });
  if (reading.pct >= AMBER_AT) return t("ctxPanel.filling", { name: botName });
  return t("ctxPanel.plenty");
}

export function ContextPanel(props: PanelProps) {
  const { reading, botName, busy, summarizing, offline } = props;
  const name = modelName(props.model);
  const actions = reading.kind === "ok" || reading.kind === "tokens";
  const blocked = busy || offline || summarizing;
  const why = summarizing
    ? null
    : offline
      ? t("ctxPanel.offline")
      : busy
        ? t("ctxPanel.afterTurn", { name: botName })
        : null;
  return (
    <div className="kin-ctx-panel" data-state={reading.kind}>
      {reading.kind === "ok" && (
        <>
          <p className="kin-ctx-title">{t("ctxPanel.chatFull", { pct: reading.pct })}</p>
          <ContextBar pct={reading.pct} band={reading.band} />
          <p className="kin-ctx-tokens">
            <span>{t("ctxPanel.tokensOf", { used: tokensLabel(reading.used), max: tokensLabel(reading.max) })}</span>
            {name && <span className="kin-ctx-model">{name}</span>}
          </p>
          <p className="kin-ctx-copy">{sentence(reading, botName)}</p>
        </>
      )}
      {reading.kind === "none" && (
        <>
          <p className="kin-ctx-title">{t("words.nothingUsed")}</p>
          <p className="kin-ctx-copy">{t("ctxPanel.firstReply", { name: botName })}</p>
        </>
      )}
      {reading.kind === "tokens" && (
        <>
          <p className="kin-ctx-title">{t("ctxPanel.tokensUsed", { used: tokensLabel(reading.used) })}</p>
          <p className="kin-ctx-copy">{t("ctxPanel.unknownSize")}</p>
        </>
      )}
      {reading.kind === "unreadable" && (
        <>
          <p className="kin-ctx-title">{t("ctxPanel.noUsageTitle")}</p>
          <p className="kin-ctx-copy">{t("ctxPanel.noUsageText")}</p>
        </>
      )}
      {actions && (
        <>
          <button
            type="button"
            className="kin-ctx-act kin-ctx-primary"
            disabled={blocked}
            aria-busy={summarizing || undefined}
            onClick={props.onSummarize}
          >
            <SparklesIcon size={15} aria-hidden="true" />
            {summarizing ? <ShimmerText>{t("words.summarizing")}</ShimmerText> : t("ctxPanel.summarizeContinue")}
          </button>
          {why && <p className="kin-ctx-why">{why}</p>}
          <button
            type="button"
            className={clsx("kin-ctx-act kin-ctx-secondary")}
            disabled={offline || props.freshBusy}
            aria-busy={props.freshBusy || undefined}
            onClick={props.onFresh}
          >
            <SquarePenIcon size={15} aria-hidden="true" />
            {t("ctxPanel.freshLink")}
          </button>
          <p className="kin-ctx-foot">{t("ctxPanel.keeps", { name: botName })}</p>
        </>
      )}
    </div>
  );
}

/** A room's panel: the fullest bot first in the title, then every bot's own bar. */
export function RoomContextPanel({ rows }: { rows: { slug: string; name: string; reading: ContextReading }[] }) {
  const ok = rows.filter(
    (row): row is typeof row & { reading: Extract<ContextReading, { kind: "ok" }> } => row.reading.kind === "ok",
  );
  const top = ok.toSorted((a, b) => b.reading.pct - a.reading.pct)[0];
  return (
    <div className="kin-ctx-panel" data-state="room">
      <p className="kin-ctx-title">
        {top ? t("ctxPanel.fullestAt", { name: top.name, pct: top.reading.pct }) : t("ctxPanel.nothingMeasure")}
      </p>
      <ul className="kin-ctx-rows">
        {rows.map((row) => (
          <li key={row.slug} className="kin-ctx-row">
            <span className="kin-ctx-row-name">{row.name}</span>
            {row.reading.kind === "ok" ? (
              <>
                <ContextBar
                  pct={row.reading.pct}
                  band={row.reading.band}
                  label={t("ctxPanel.rowFull", { name: row.name, pct: row.reading.pct })}
                />
                <span className="kin-ctx-row-pct">{row.reading.pct}%</span>
              </>
            ) : (
              <>
                <span className="kin-ctx-bar" aria-hidden="true" />
                <span className="kin-ctx-row-pct">
                  {row.reading.kind === "tokens"
                    ? tokensLabel(row.reading.used)
                    : row.reading.kind === "none"
                      ? "0%"
                      : "–"}
                </span>
              </>
            )}
          </li>
        ))}
      </ul>
      <p className="kin-ctx-foot">{t("ctxPanel.ownThread")}</p>
    </div>
  );
}
