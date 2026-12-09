// What the budget has put on the Needs you page (issue #56). One card per bot or routine that its cap has paused,
// with the reason and "Continue anyway"; and one per cap that has reached 80% of its limit and that the person hasn't seen
// yet, with "Raise limit" and "Dismiss". Both are derived from the spend view, never stored, and both count toward Needs you.
import { t } from "../../lib/i18n";
import { PauseIcon, TriangleAlertIcon } from "../../icons";
import { useState } from "react";
import { useApp } from "../../store";
import { capStanding } from "../../lib/kinbot/spend";
import type { BudgetNeed } from "../../lib/kinbot/spend";
import { useBudgetNeeds } from "../../lib/kinbot/spendHooks";
import { continueAnyway, markWarningSeen } from "../../lib/kinbot/spendStore";
import { pauseReason } from "../../../../shared/spend-cap.mts";
import { Pill } from "../ui";
import { CapEditor } from "./SpendParts";
import { useBudgetAction } from "./useBudgetAction";

export function BudgetNeeds() {
  const needs = useBudgetNeeds();
  const bots = useApp((s) => s.bots);
  const tasks = useApp((s) => s.tasks);
  if (!needs.length) return null;
  return (
    <ul aria-label={t("needs.spending")} className="flex flex-col gap-2 px-1 pt-2 pb-1">
      {needs.map((need) => {
        const name =
          need.scope === "bot"
            ? (bots[need.subject]?.name ?? need.subject)
            : (tasks.find((task) => task.id === need.subject)?.title ?? t("needs.aRoutine"));
        return <BudgetNeedCard key={need.key} need={need} name={name} />;
      })}
    </ul>
  );
}

function BudgetNeedCard({ need, name }: { need: BudgetNeed; name: string }) {
  const action = useBudgetAction();
  const [raising, setRaising] = useState(false);
  const { cap } = need;
  const money = capStanding(cap).text.split(" · ").at(-1);
  const state = cap.state;
  const paused = need.kind === "paused" && state.phase === "paused";
  const Icon = paused ? PauseIcon : TriangleAlertIcon;
  return (
    <li data-need={need.key} data-kind={need.kind} className="kin-paused-card flex items-start gap-2.5 p-3">
      <Icon size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
      <div className="min-w-0 flex-1 text-[13px] leading-5">
        <div className="font-medium">
          {paused
            ? `${name} · ${pauseReason(state.cause)}`
            : t("needs.percentOfLimit", { name, percent: capStanding(cap).percent })}
        </div>
        <div className="tabular opacity-90">{money}</div>
        {action.error && (
          <p role="alert" className="mt-1 text-danger-text">
            {action.error}
          </p>
        )}
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {paused ? (
            <>
              <Pill loading={action.pending} onClick={() => action.run(() => continueAnyway(need.key))}>
                {action.pending ? t("needs.continuing") : t("needs.continueAnyway")}
              </Pill>
              {/* The chat's card says "until you continue or raise the limit": a money limit lifts a budget pause, not a stuck run. */}
              {state.cause.kind === "budget" && (
                <Pill variant="soft" onClick={() => setRaising((open) => !open)} aria-expanded={raising}>
                  {t("needs.raiseLimit")}
                </Pill>
              )}
            </>
          ) : (
            <>
              <Pill variant="soft" onClick={() => setRaising((open) => !open)} aria-expanded={raising}>
                {t("needs.raiseLimit")}
              </Pill>
              <Pill
                variant="ghost"
                loading={action.pending}
                onClick={() => action.run(() => markWarningSeen(need.key))}
              >
                {action.pending ? t("needs.dismissing") : t("needs.dismiss")}
              </Pill>
            </>
          )}
        </div>
        {raising && (need.kind === "warning" || (paused && state.cause.kind === "budget")) && (
          <div className="mt-2">
            <CapEditor capKey={need.key} name={name} unit={need.scope === "bot" ? "a month" : "a run"} autoFocus />
          </div>
        )}
      </div>
    </li>
  );
}
