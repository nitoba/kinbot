import { memo } from "react";
import {
  activeWork,
  currentGoal,
  goalControls,
  messageCommand,
  useWorkCommand,
  type WorkState,
} from "../lib/runtimeApi";
import { Pill } from "./ui";
import { WorkFeedback } from "./QueuedWork";

import { fmt, t } from "../lib/i18n";
import type { MessageKey } from "../../../shared/i18n/index.mts";

const GOAL_STATUS: Record<string, MessageKey> = {
  active: "goal.status.active",
  paused: "goal.status.paused",
  budget_limited: "goal.status.budget_limited",
  complete: "goal.status.complete",
};
const goalStatus = (status: string) => (GOAL_STATUS[status] ? t(GOAL_STATUS[status]) : status.replaceAll("_", " "));
export const GoalCard = memo(function GoalCard({
  threadId,
  state,
  readOnly = false,
}: {
  threadId: string;
  state: WorkState;
  readOnly?: boolean;
}) {
  const source = currentGoal(state),
    goal = source?.goal;
  const action = useWorkCommand(JSON.stringify(source));
  if (!source || !goal) return null;
  return (
    <section
      aria-label={t("goal.persistent")}
      className="my-2 w-full max-w-[560px] rounded-[18px] border border-line bg-card p-3.5"
    >
      <div className="mb-2 flex items-center justify-between text-[13px]">
        <span>{t("goal.title")}</span>
        <span className="text-[12px] text-muted">{goalStatus(goal.status)}</span>
      </div>
      <p className="text-[14px] leading-5 [overflow-wrap:anywhere]">{goal.objective}</p>
      {(goal.tokensUsed !== null || goal.timeUsedSeconds !== null) && (
        <p className="mt-2 text-[12px] text-muted">
          {goal.tokensUsed !== null &&
            (goal.tokenBudget !== null
              ? t("goal.tokensOf", { used: fmt.number(goal.tokensUsed), budget: fmt.number(goal.tokenBudget) })
              : t("goal.tokens", { used: fmt.number(goal.tokensUsed) }))}
          {goal.tokensUsed !== null && goal.timeUsedSeconds !== null && " · "}
          {goal.timeUsedSeconds !== null &&
            `${Math.floor(goal.timeUsedSeconds / 60)}m ${Math.floor(goal.timeUsedSeconds % 60)}s`}
        </p>
      )}
      {!readOnly && (
        <div className="mt-3 flex gap-2">
          {goalControls(source.driver, goal).map((control) => (
            <Pill
              key={control}
              disabled={action.disabled}
              onClick={() => void action.send(messageCommand(threadId, `/goal ${control}`, !!activeWork(state)))}
            >
              {control === "resume" ? t("goal.resume") : control === "pause" ? t("goal.pause") : t("goal.clear")}
            </Pill>
          ))}
        </div>
      )}
      <WorkFeedback action={action} />
    </section>
  );
});
