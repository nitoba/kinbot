// The pieces that show what bots spend and let a person cap it (issues #55 and #56): the spend of a bot today, this
// week and this month, a cap's meter, and the field that sets, changes or removes a cap. Each is drawn from
// `useSpend()` alone; the gateway keeps the caps and does the pausing.
import { clsx } from "clsx";
import { useId, useState } from "react";
import {
  type CapView,
  botCapKey,
  capNotCounting,
  capStanding,
  parseLimit,
  routineCapKey,
  spendLine,
  spendText,
  type Spend,
} from "../../lib/kinbot/spend";
import { CLAUDE_VIA_T3_NOTE } from "../../lib/kinbot/quota";
import { continueAnyway, setCapLimit, useSpend, useWatchSpend } from "../../lib/kinbot/spendStore";
import { Pill } from "../ui";
import { useBudgetAction } from "./useBudgetAction";

const WINDOWS = [
  ["today", "Today"],
  ["week", "7 days"],
  ["month", "This month"],
] as const;

/** One spend as money over tokens. When no price is known the tokens lead and it says so. */
export function SpendFigure({ spend, label }: { spend: Spend; label: string }) {
  const text = spendText(spend);
  const unknown = text.money === "Cost unknown";
  return (
    <div className="kin-spend-figure" data-unknown={unknown || undefined}>
      <span className="text-[11.5px] text-muted">{label}</span>
      <span className="tabular kin-spend-money text-[17px] font-medium">{unknown ? text.tokens : text.money}</span>
      <span className="tabular text-[11.5px] text-muted">{unknown ? "cost unknown" : text.tokens}</span>
      {text.detail && <span className="text-[11.5px] text-muted">{text.detail}</span>}
    </div>
  );
}

/** Today, 7 days and this month for one bot. Nothing until the gateway has answered once. */
export function SpendWindows({ slug }: { slug: string }) {
  const windows = useSpend((s) => s.view?.bots[slug]);
  const loaded = useSpend((s) => s.view !== null);
  const empty: Spend = { tokens: 0, usd: 0, pricedTokens: 0, unpricedTokens: 0, turns: 0 };
  if (!loaded) return null;
  return (
    <div className="kin-spend-windows" role="group" aria-label="Spending">
      {WINDOWS.map(([id, label]) => (
        <SpendFigure key={id} label={label} spend={windows?.[id] ?? empty} />
      ))}
    </div>
  );
}

/** The cap's meter: a bar that fills toward the limit, amber from 80%, with the standing in words under it. */
export function CapMeter({ cap, name }: { cap: CapView; name: string }) {
  const standing = capStanding(cap);
  return (
    <div className="kin-cap" data-tone={standing.tone}>
      <div
        className="kin-cap-bar"
        role="meter"
        aria-label={`${name} spending against its limit`}
        aria-valuenow={Math.min(100, standing.percent)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuetext={standing.text}
      >
        <i style={{ width: `${Math.min(100, Math.max(standing.percent > 0 ? 2 : 0, standing.percent))}%` }} />
      </div>
      <p className="tabular text-[12.5px] text-muted">{standing.text}</p>
    </div>
  );
}

/** A cap as the person edits it. `unit` is what the limit counts: "a month" for a bot, "a run" for a routine. */
export function CapEditor({
  capKey,
  name,
  unit,
  autoFocus,
}: {
  capKey: string;
  name: string;
  unit: "a month" | "a run";
  autoFocus?: boolean;
}) {
  useWatchSpend();
  const cap = useSpend((s) => s.view?.caps[capKey]);
  const priced = useSpend((s) => s.view?.pricedModels);
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState("");
  const resume = useBudgetAction();
  const saved = cap ? String(cap.limitUsd) : "";
  const text = draft ?? saved;
  const parsed = parseLimit(text);
  const dirty = parsed !== undefined && parsed !== (cap?.limitUsd ?? null);

  const save = async () => {
    if (parsed === undefined) return setError("Type a limit in dollars, like 20 or 12.50.");
    setError("");
    try {
      await setCapLimit(capKey, parsed);
      setDraft(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn't save the limit.");
    }
  };

  return (
    <div className="kin-cap-editor flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={id} className="text-[13px]">
          Limit
        </label>
        <span className="kin-cap-input">
          <span aria-hidden="true">$</span>
          <input
            id={id}
            inputMode="decimal"
            autoComplete="off"
            autoFocus={autoFocus}
            placeholder="No limit"
            value={text}
            aria-label={`${name} limit, in dollars per ${unit.replace("a ", "")}`}
            aria-invalid={parsed === undefined || undefined}
            onChange={(event) => {
              setDraft(event.target.value);
              setError("");
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && dirty) void save();
            }}
          />
        </span>
        <span className="text-[12.5px] text-muted">{unit === "a month" ? "per month" : "per run"}</span>
        {dirty && (
          <Pill variant="soft" onClick={save} className="kin-cap-save">
            {parsed === null ? "Remove limit" : "Save limit"}
          </Pill>
        )}
      </div>
      {(error || parsed === undefined) && (
        <p role="alert" className="text-[12.5px] text-danger-text">
          {error || "Type a limit in dollars, like 20 or 12.50."}
        </p>
      )}
      {cap && <CapMeter cap={cap} name={name} />}
      {cap?.state.phase === "paused" && (
        <div className="flex flex-wrap items-center gap-2">
          <Pill loading={resume.pending} onClick={() => resume.run(() => continueAnyway(capKey))}>
            {resume.pending ? "Continuing…" : "Continue anyway"}
          </Pill>
          <span className="text-[12.5px] text-muted">
            {cap.state.cause.kind === "budget"
              ? "Works again until the period ends. A stuck run is still stopped."
              : cap.state.pastBudgetAt
                ? "Works again, and the budget stays quiet until the period ends. A stuck run is still stopped."
                : "Works again. The limit still stops it when it is reached."}
          </span>
          {resume.error && (
            <p role="alert" className="basis-full text-[12.5px] text-danger-text">
              {resume.error}
            </p>
          )}
        </div>
      )}
      {cap && capNotCounting(cap) && (
        <p
          role="status"
          data-warning="not-counting"
          className="kin-cap-warning rounded-xl px-3 py-2 text-[12.5px] leading-5"
        >
          This limit isn't counting anything yet. T3 has no price for the model this has been using, so $0.00 here means
          unpriced, not free. Set its price in T3 Code under Settings › Usage and the limit starts to count.
        </p>
      )}
      {cap && cap.unpricedTokens > 0 && !capNotCounting(cap) && (
        <p className="text-[12.5px] text-muted">
          Some use has no price from T3 (cost unknown), so the limit can't count it.
        </p>
      )}
      {cap && unit === "a run" && (
        <p data-note="cap-timing" className="text-[12.5px] text-muted">
          {cap.live === "reported"
            ? "While a run goes its usage is checked about every 15 seconds, and the limit stops the run that passes it."
            : cap.live === "none"
              ? "This provider doesn't report usage while a run goes, so the limit applies from the next run."
              : "Checked while a run goes when the provider reports usage; otherwise the limit applies from the next run."}
        </p>
      )}
      {!cap && priced === 0 && (
        <p className="text-[12.5px] text-muted">
          T3 hasn't priced any model yet, so a limit in dollars has nothing to count. Set prices in T3 Code under
          Settings › Usage.
        </p>
      )}
    </div>
  );
}

/** A bot's page: what it spent, and its monthly limit. */
export function BotSpendCard({ slug, name }: { slug: string; name: string }) {
  useWatchSpend();
  return (
    <div className={clsx("kin-spend-card flex flex-col gap-3 rounded-2xl bg-card p-3.5")} data-bot={slug}>
      <SpendWindows slug={slug} />
      <CapEditor capKey={botCapKey(slug)} name={name} unit="a month" />
    </div>
  );
}

export { spendLine };

/** A routine's limit per run, and the warning that Claude through T3 weighs more on the 5-hour meter. */
export function RoutineSpend({
  taskId,
  title,
  provider,
}: {
  taskId: string | null;
  title: string;
  provider: string | null | undefined;
}) {
  return (
    <section aria-label="Spending" className="kin-spend-card flex flex-col gap-2 rounded-2xl bg-card p-3.5">
      <h3 className="text-[13px] font-medium">Spending</h3>
      {taskId ? (
        <CapEditor capKey={routineCapKey(taskId)} name={title} unit="a run" />
      ) : (
        <p className="text-[12.5px] text-muted">Save the routine first, then you can set a limit per run.</p>
      )}
      {provider === "claudeAgent" && (
        <p className="text-[12.5px] text-muted" data-note="claude-weight">
          {CLAUDE_VIA_T3_NOTE}
        </p>
      )}
    </section>
  );
}
