// The pieces that show what bots spend and let a person cap it (issues #55 and #56): the spend of a bot today, this
// week and this month, a cap's meter, and the field that sets, changes or removes a cap. Each is drawn from
// `useSpend()` alone; the gateway keeps the caps and does the pausing.
import { clsx } from "clsx";
import { useId, useState } from "react";
import { t } from "../../lib/i18n";
import {
  type CapView,
  botCapKey,
  capNotCounting,
  capStanding,
  costUnknown,
  formatUsd,
  isCapPaused,
  limitInput,
  routineCapKey,
  spendLine,
  spendText,
  type Spend,
} from "../../lib/kinbot/spend";
import { continueAnyway, setCapLimit, useSpend, useWatchSpend } from "../../lib/kinbot/spendStore";
import { Pill } from "../ui";
import { useBudgetAction } from "./useBudgetAction";

const WINDOWS = ["today", "week", "month"] as const;

/** One spend as money over tokens. When no price is known the tokens lead and it says so. */
export function SpendFigure({ spend, label }: { spend: Spend; label: string }) {
  const text = spendText(spend);
  const unknown = costUnknown(spend);
  return (
    <div className="kin-spend-figure" data-unknown={unknown || undefined}>
      <span className="text-[11.5px] text-muted">{label}</span>
      <span className="tabular kin-spend-money text-[17px] font-medium">{unknown ? text.tokens : text.money}</span>
      <span className="tabular text-[11.5px] text-muted">{unknown ? t("spend.costUnknownLower") : text.tokens}</span>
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
    <div className="kin-spend-windows" role="group" aria-label={t("spend.title")}>
      {WINDOWS.map((id) => (
        <SpendFigure key={id} label={t(`spend.${id}`)} spend={windows?.[id] ?? empty} />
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
        aria-label={t("spend.meter", { name })}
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

/** A routine's limit as typed and not saved yet: what it would become, and whether the form has it to save. */
export function capDraft(text: string | null, cap: Pick<CapView, "limitUsd"> | undefined) {
  // Typed in the unit the person counts in (reais, a share of the plan), judged in the gateway's dollars.
  const input = limitInput();
  const shown = cap ? input.text(cap.limitUsd) : "";
  const parsed = input.parse(text ?? shown);
  // A limit shown in another unit is rounded, so what was typed is the same limit when it reads as what is shown.
  const same = parsed === (cap?.limitUsd ?? null) || (parsed != null && cap && Math.abs(parsed - cap.limitUsd) < 0.005);
  return {
    parsed,
    invalid: parsed === undefined,
    dirty: text !== null && (parsed === undefined || (text.trim() !== shown && !same)),
  };
}

/** What about a routine's spending needs the person's eye, in a word or two, where the form keeps it out of sight. */
export function spendProblem(cap: CapView | undefined, draft: ReturnType<typeof capDraft>): string | null {
  if (draft.invalid) return t("spend.problem.invalid");
  if (isCapPaused(cap)) return t(cap.state.cause.kind === "budget" ? "spend.problem.paused" : "spend.problem.stuck");
  if (draft.dirty) return t("spend.problem.unsaved");
  return cap && capNotCounting(cap) ? t("spend.problem.notCounting") : null;
}

/** A cap as the person edits it. `unit` is what the limit counts: "a month" for a bot, "a run" for a routine. */
export function CapEditor({
  capKey,
  name,
  unit,
  autoFocus,
  typed,
  quiet,
}: {
  capKey: string;
  name: string;
  unit: "a month" | "a run";
  autoFocus?: boolean;
  /** In a list of them: the list says once what would be the same under each. */
  quiet?: boolean;
  /** The text being typed, held by the form around it (a routine's Save saves it too); left out, the field holds its own. */
  typed?: { text: string | null; set: (text: string | null) => void };
}) {
  useWatchSpend();
  const cap = useSpend((s) => s.view?.caps[capKey]);
  const priced = useSpend((s) => s.view?.pricedModels);
  // The unit is read from the view: a change of it (Usage and limits) redraws the field.
  const unitChosen = useSpend((s) => s.view?.display);
  const id = useId();
  const [own, setOwn] = useState<string | null>(null);
  const draft = typed ? typed.text : own;
  const setDraft = typed ? typed.set : setOwn;
  const [error, setError] = useState("");
  const resume = useBudgetAction();
  const input = limitInput();
  const text = draft ?? (cap ? input.text(cap.limitUsd) : "");
  const { parsed, dirty: changed, invalid } = capDraft(draft, cap);
  const dirty = changed && !invalid;
  const needsPrice = !quiet && unitChosen?.unit === "percent" && !unitChosen.planUsd;

  const save = async () => {
    if (parsed === undefined) return setError(t(input.invalid));
    setError("");
    try {
      await setCapLimit(capKey, parsed);
      setDraft(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("spend.saveFailed"));
    }
  };

  return (
    <div className="kin-cap-editor flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={id} className="text-[13px]">
          {t("spend.limit")}
        </label>
        <span className="kin-cap-input">
          {input.prefix && <span aria-hidden="true">{input.prefix}</span>}
          <input
            id={id}
            inputMode="decimal"
            autoComplete="off"
            autoFocus={autoFocus}
            placeholder={t("spend.noLimit")}
            value={text}
            aria-label={
              input.kind === "usd"
                ? t(unit === "a month" ? "spend.limitLabel.month" : "spend.limitLabel.run", { name })
                : t(input.kind === "brl" ? "plan.cap.labelBrl" : "plan.cap.labelPercent", { name })
            }
            aria-invalid={parsed === undefined || undefined}
            onChange={(event) => {
              setDraft(event.target.value);
              setError("");
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && dirty) void save();
            }}
          />
          {input.suffix && <span aria-hidden="true">{input.suffix}</span>}
        </span>
        <span className="text-[12.5px] text-muted">
          {input.kind === "percent" && `${t("plan.cap.percentOfPlan")} `}
          {t(unit === "a month" ? "spend.perMonth" : "spend.perRun")}
          {input.kind === "percent" &&
            typeof parsed === "number" &&
            ` · ${t("plan.cap.about", { money: formatUsd(parsed) })}`}
        </span>
        {dirty && (
          <Pill variant="soft" onClick={save} className="kin-cap-save">
            {t(parsed === null ? "spend.remove" : "spend.save")}
          </Pill>
        )}
      </div>
      {(error || parsed === undefined) && (
        <p role="alert" className="text-[12.5px] text-danger-text">
          {error || t(input.invalid)}
        </p>
      )}
      {needsPrice && <p className="text-[12.5px] text-muted">{t("plan.cap.needPrice")}</p>}
      {cap && <CapMeter cap={cap} name={name} />}
      {cap?.state.phase === "paused" && (
        <div className="flex flex-wrap items-center gap-2">
          <Pill loading={resume.pending} onClick={() => resume.run(() => continueAnyway(capKey))}>
            {t(resume.pending ? "spend.continuing.busy" : "spend.continue")}
          </Pill>
          <span className="text-[12.5px] text-muted">
            {t(
              cap.state.cause.kind === "budget"
                ? "spend.after.budget"
                : cap.state.pastBudgetAt
                  ? "spend.after.quiet"
                  : "spend.after.stuck",
            )}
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
          {t("spend.warn.notCounting")}
        </p>
      )}
      {cap && cap.unpricedTokens > 0 && !capNotCounting(cap) && (
        <p className="text-[12.5px] text-muted">{t("spend.warn.partial")}</p>
      )}
      {cap && unit === "a run" && (
        <p data-note="cap-timing" className="text-[12.5px] text-muted">
          {t(
            cap.live === "reported"
              ? "spend.timing.reported"
              : cap.live === "none"
                ? "spend.timing.none"
                : "spend.timing.unknown",
          )}
        </p>
      )}
      {!quiet && !cap && priced === 0 && <p className="text-[12.5px] text-muted">{t("spend.noPrices")}</p>}
    </div>
  );
}

/** A bot's page: what it spent, and its monthly limit. */
export function BotSpendCard({ slug, name }: { slug: string; name: string }) {
  useWatchSpend();
  return (
    <div className={clsx("kin-spend-card kf-card flex flex-col gap-3 p-4")} data-bot={slug}>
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
  typed,
}: {
  taskId: string | null;
  title: string;
  provider: string | null | undefined;
  typed?: Parameters<typeof CapEditor>[0]["typed"];
}) {
  return (
    <section aria-label={t("spend.title")} className="kin-spend-card flex flex-col gap-2">
      <h3 className="text-[13px] font-medium">{t("spend.title")}</h3>
      {taskId ? (
        <CapEditor capKey={routineCapKey(taskId)} name={title} unit="a run" typed={typed} />
      ) : (
        <p className="text-[12.5px] text-muted">{t("spend.saveFirst")}</p>
      )}
      {provider === "claudeAgent" && (
        <p className="text-[12.5px] text-muted" data-note="claude-weight">
          {t("spend.claudeNote")}
        </p>
      )}
    </section>
  );
}
