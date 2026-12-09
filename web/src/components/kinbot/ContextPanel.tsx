// What the meter's popover (desktop) and bottom sheet (phone) say (#65, boards 19 · Desktop, States, Phone).
// One body for both, so they can't drift: the sentence for the state, the bar, the two actions, and for a room the
// breakdown per bot. Never a modal: the person asked for this panel, and it closes the way a popover does.
import { clsx } from "clsx";
import { SparklesIcon, SquarePenIcon } from "../../icons";
import { AMBER_AT, RED_AFTER, tokensLabel, type ContextReading } from "../../lib/kinbot/contextUsage";
import { ShimmerText } from "./Shimmer";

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
      aria-label={label ?? `${pct}% full`}
    >
      <span className="kin-ctx-bar-fill" style={{ width: `${pct}%` }} />
      <span className="kin-ctx-bar-tick" style={{ left: `${RED_AFTER}%` }} aria-hidden="true" />
    </div>
  );
}

function sentence(reading: Extract<ContextReading, { kind: "ok" }>, botName: string) {
  if (reading.pct > RED_AFTER)
    return `Past ${RED_AFTER}%, ${botName} starts to lose track of older messages and each reply costs more.`;
  if (reading.pct >= AMBER_AT) return `Filling up. Summarize before ${botName} starts losing track of older messages.`;
  return "Plenty of room. Summarize whenever replies start to feel slow or forgetful.";
}

export function ContextPanel(props: PanelProps) {
  const { reading, botName, busy, summarizing, offline } = props;
  const name = modelName(props.model);
  const actions = reading.kind === "ok" || reading.kind === "tokens";
  const blocked = busy || offline || summarizing;
  const why = summarizing
    ? null
    : offline
      ? "Off until the connection is back."
      : busy
        ? `Available after ${botName} finishes this turn.`
        : null;
  return (
    <div className="kin-ctx-panel" data-state={reading.kind}>
      {reading.kind === "ok" && (
        <>
          <p className="kin-ctx-title">This chat is {reading.pct}% full</p>
          <ContextBar pct={reading.pct} band={reading.band} />
          <p className="kin-ctx-tokens">
            <span>
              {tokensLabel(reading.used)} of {tokensLabel(reading.max)} tokens
            </span>
            {name && <span className="kin-ctx-model">{name}</span>}
          </p>
          <p className="kin-ctx-copy">{sentence(reading, botName)}</p>
        </>
      )}
      {reading.kind === "none" && (
        <>
          <p className="kin-ctx-title">Nothing used yet</p>
          <p className="kin-ctx-copy">
            The meter fills after {botName}'s first reply. It stays here so the header doesn't jump.
          </p>
        </>
      )}
      {reading.kind === "tokens" && (
        <>
          <p className="kin-ctx-title">{tokensLabel(reading.used)} tokens used</p>
          <p className="kin-ctx-copy">
            Size unknown for this model, so there's no percentage. Summarize whenever replies feel slow or forgetful.
          </p>
        </>
      )}
      {reading.kind === "unreadable" && (
        <>
          <p className="kin-ctx-title">Usage didn't arrive</p>
          <p className="kin-ctx-copy">T3 didn't report usage for the last turn. It updates after the next one.</p>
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
            {summarizing ? <ShimmerText>Summarizing…</ShimmerText> : "Summarize and continue"}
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
            Start fresh with a link back
          </button>
          <p className="kin-ctx-foot">
            Summarizing keeps the whole history on screen; {botName} works from the summary.
          </p>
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
      <p className="kin-ctx-title">{top ? `Fullest: ${top.name} at ${top.reading.pct}%` : "Nothing to measure yet"}</p>
      <ul className="kin-ctx-rows">
        {rows.map((row) => (
          <li key={row.slug} className="kin-ctx-row">
            <span className="kin-ctx-row-name">{row.name}</span>
            {row.reading.kind === "ok" ? (
              <>
                <ContextBar
                  pct={row.reading.pct}
                  band={row.reading.band}
                  label={`${row.name} ${row.reading.pct}% full`}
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
      <p className="kin-ctx-foot">Each bot keeps its own thread; open a member's thread to summarize it.</p>
    </div>
  );
}
