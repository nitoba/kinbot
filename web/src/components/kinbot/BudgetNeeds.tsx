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
import { IconTile, RichBody, RichCard, RichFooter, RichHeader } from "./RichCard";
import { useBudgetAction } from "./useBudgetAction";

/** The name a budget item is about: the bot, or the routine. */
export function budgetName(
  need: BudgetNeed,
  bots: Record<string, { name: string }>,
  tasks: readonly { id: string; title: string }[],
) {
  return need.scope === "bot"
    ? (bots[need.subject]?.name ?? need.subject)
    : (tasks.find((task) => task.id === need.subject)?.title ?? t("needs.aRoutine"));
}

export function BudgetNeeds() {
  const needs = useBudgetNeeds();
  const bots = useApp((s) => s.bots);
  const tasks = useApp((s) => s.tasks);
  if (!needs.length) return null;
  return (
    <ul aria-label={t("needs.spending")} className="flex flex-col gap-2 px-1 pt-2 pb-1">
      {needs.map((need) => (
        <li key={need.key} className="list-none">
          <BudgetNeedCard need={need} name={budgetName(need, bots, tasks)} />
        </li>
      ))}
    </ul>
  );
}

/** The card of a cap that paused a bot or routine, or one at 80% of its limit: the request cards' shell, in amber. */
export function BudgetNeedCard({ need, name }: { need: BudgetNeed; name: string }) {
  const action = useBudgetAction();
  const [raising, setRaising] = useState(false);
  const { cap } = need;
  const standing = capStanding(cap);
  const money = standing.text.split(" · ").at(-1);
  const state = cap.state;
  const paused = need.kind === "paused" && state.phase === "paused";
  const Icon = paused ? PauseIcon : TriangleAlertIcon;
  const title = paused
    ? `${name} · ${pauseReason(state.cause)}`
    : t("needs.percentOfLimit", { name, percent: standing.percent });
  const canRaise = need.kind === "warning" || (paused && state.cause.kind === "budget");
  const raise = (variant: "primary" | "outline") => (
    <Pill
      key="raise"
      variant="soft"
      onClick={() => setRaising((open) => !open)}
      aria-expanded={raising}
      className={variant === "primary" ? "rich-primary px-4 font-semibold" : "rich-outline px-4"}
    >
      {t("needs.raiseLimit")}
    </Pill>
  );
  return (
    <RichCard tone="warn" waiting data-need={need.key} data-kind={need.kind} className="max-w-none" aria-label={title}>
      <RichHeader
        tile={
          <IconTile>
            <Icon size={20} aria-hidden="true" />
          </IconTile>
        }
        title={title}
        subtitle={<span className="tabular">{money}</span>}
      />
      <RichBody>
        <div
          role="meter"
          aria-label={title}
          aria-valuenow={Math.min(100, standing.percent)}
          aria-valuemin={0}
          aria-valuemax={100}
          className="home-bar"
          data-warn=""
        >
          <span className="home-bar-fill" style={{ transform: `scaleX(${Math.min(100, standing.percent) / 100})` }} />
        </div>
        {action.error && (
          <p role="alert" className="text-danger-text">
            {action.error}
          </p>
        )}
        {raising && canRaise && (
          <CapEditor capKey={need.key} name={name} unit={need.scope === "bot" ? "a month" : "a run"} autoFocus />
        )}
      </RichBody>
      <RichFooter>
        {paused ? (
          <>
            <Pill
              loading={action.pending}
              onClick={() => action.run(() => continueAnyway(need.key))}
              className="rich-primary px-4 font-semibold"
            >
              {action.pending ? t("needs.continuing") : t("needs.continueAnyway")}
            </Pill>
            {/* The chat's card says "until you continue or raise the limit": a money limit lifts a budget pause, not a stuck run. */}
            {state.cause.kind === "budget" && raise("outline")}
          </>
        ) : (
          <>
            {raise("primary")}
            <Pill
              variant="ghost"
              loading={action.pending}
              onClick={() => action.run(() => markWarningSeen(need.key))}
              className="rich-soft px-4"
            >
              {action.pending ? t("needs.dismissing") : t("needs.dismiss")}
            </Pill>
          </>
        )}
      </RichFooter>
    </RichCard>
  );
}
