// What a bot's chat says while its budget has stopped it (issue #56): why, how much, and "Continue anyway". It sits
// above the composer, so the reason is read where the person would have typed.
import { PauseIcon } from "../../icons";
import { capStanding, isCapPaused } from "../../lib/kinbot/spend";
import { useBudgetPausedBot } from "../../lib/kinbot/spendHooks";
import { continueAnyway } from "../../lib/kinbot/spendStore";
import { pauseReason } from "../../../../shared/spend-cap.mts";
import { Pill } from "../ui";
import { useBudgetAction } from "./useBudgetAction";

export function BudgetBanner({ slug, name }: { slug: string; name: string }) {
  const cap = useBudgetPausedBot(slug);
  const action = useBudgetAction();
  if (!isCapPaused(cap)) return null;
  const standing = capStanding(cap);
  const budget = cap.state.cause.kind === "budget";
  return (
    <div
      role="status"
      className="kin-paused-card mx-auto mb-2 flex w-full max-w-[760px] items-start gap-3 p-3.5"
      data-bot={slug}
    >
      <PauseIcon size={18} className="mt-0.5 shrink-0" aria-hidden="true" />
      <div className="min-w-0 flex-1 text-[13.5px] leading-5">
        <div className="font-medium">{`${name} is paused. ${pauseReason(cap.state.cause)}.`}</div>
        <p className="mt-0.5 opacity-90">
          {budget
            ? `It reached its limit this month (${standing.text.split(" · ")[1] ?? ""}). It won't start new work, and its routines are off, until you continue or raise the limit.`
            : "Its run was stopped so it doesn't keep spending. Its routines are off until you continue."}
        </p>
        {action.error && (
          <p role="alert" className="mt-1 text-danger-text">
            {action.error}
          </p>
        )}
      </div>
      <Pill loading={action.pending} onClick={() => action.run(() => continueAnyway(cap.key))} className="shrink-0">
        {action.pending ? "Continuing…" : "Continue anyway"}
      </Pill>
    </div>
  );
}
