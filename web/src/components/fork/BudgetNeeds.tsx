// fork: what the budget has stopped, at the top of the Needs you page (issue #56). One card per paused bot or routine,
// with the reason and "Continue anyway". It is derived from the spend view, never stored, and counts toward Needs you.
import { Pause } from "lucide-react";
import { useApp } from "../../store";
import { capStanding } from "../../lib/fork/spend";
import { useBudgetNeeds } from "../../lib/fork/spendHooks";
import { continueAnyway } from "../../lib/fork/spendStore";
import { pauseReason } from "../../../../shared/spend-cap.mts";
import { Pill } from "../ui";

export function BudgetNeeds() {
  const needs = useBudgetNeeds();
  const bots = useApp((s) => s.bots);
  const tasks = useApp((s) => s.tasks);
  if (!needs.length) return null;
  return (
    <ul aria-label="Paused by budget" className="flex flex-col gap-2 px-1 pt-2 pb-1">
      {needs.map((need) => {
        const name =
          need.kind === "bot"
            ? (bots[need.subject]?.name ?? need.subject)
            : (tasks.find((task) => task.id === need.subject)?.title ?? "A routine");
        return (
          <li key={need.key} data-need={need.key} className="kin-paused-card flex items-start gap-2.5 p-3">
            <Pause size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
            <div className="min-w-0 flex-1 text-[13px] leading-5">
              <div className="font-medium">{`${name} · ${pauseReason(need.cap.state.cause)}`}</div>
              <div className="tabular opacity-90">{capStanding(need.cap).text.split(" · ")[1]}</div>
              <Pill onClick={() => continueAnyway(need.key)} className="mt-2">
                Continue anyway
              </Pill>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
