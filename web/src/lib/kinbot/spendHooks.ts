// The hooks that tell a surface whether the budget has paused the bot it shows (issue #56). A face, a chat and the
// Needs you count all ask the same question of the same view, so none of them keeps its own copy of the answer.
import { useMemo } from "react";
import { botCapKey, budgetNeeds, isCapPaused, pauseText, type BudgetNeed, type CapView } from "./spend";
import { useSpend } from "./spendStore";
import { useApp } from "../../store";
import type { AvatarState } from "../character";
import { t } from "../i18n";
import { PAUSED_STATE, type FaceBadgeKind } from "./faceBadge";
import { whenText } from "./pause";
import { usePauses } from "./pauseStore";
import { CHAT_TAG } from "../../../../shared/bot-chat.mts";

/** The bot a thread belongs to: its main conversation, or a chat in its project (an adopted project holds only tagged chats). */
function botOfThread(threadId: string | null | undefined): string | null {
  if (!threadId) return null;
  const { bots, threads } = useApp.getState();
  const thread = threads[threadId];
  for (const bot of Object.values(bots)) {
    if (bot.mainThreadId === threadId) return bot.slug;
    if (thread?.projectId && bot.projectId === thread.projectId && (!bot.adopted || thread.tags?.includes(CHAT_TAG)))
      return bot.slug;
  }
  return null;
}

/** The cap that paused this bot, or null. */
export function useBudgetPausedBot(slug: string | null | undefined): CapView | null {
  return useSpend((s) => {
    const cap = slug ? s.view?.caps[botCapKey(slug)] : undefined;
    return cap?.state.phase === "paused" ? cap : null;
  });
}

/**
 * What a face wears while the budget has stopped its bot, or null when it isn't stopped: the resting pose is the same, the
 * badge says why in words (a budget limit, a run that made no progress, a run that read a lot and wrote nothing).
 */
export function usePausedFace(
  threadId: string | null | undefined,
  slug?: string | null,
): { label: string; state: AvatarState; badge: FaceBadgeKind } | null {
  const own = useApp(() => slug ?? botOfThread(threadId) ?? "");
  const cap = useBudgetPausedBot(own);
  // (section 54) A bot somebody paused sleeps, once the work it was left to finish is done.
  const until = usePauses((s) => (s.bots[own]?.finishing.length ? undefined : s.notices[own]?.until));
  if (until !== undefined)
    return {
      label: until ? t("pause.line", { when: whenText(until) }) : t("pause.lineOpen"),
      state: "sleeping",
      badge: "sleeping",
    };
  return isCapPaused(cap) ? { label: pauseText(cap.state.cause), state: PAUSED_STATE, badge: "paused" } : null;
}

const NO_NEEDS: BudgetNeed[] = [];
/** Everything the budget has stopped: it counts toward Needs you. */
export function useBudgetNeeds(): BudgetNeed[] {
  const view = useSpend((s) => s.view);
  // One list per view, not per render: Home's model and the counts memoize on it.
  return useMemo(() => (view ? budgetNeeds(view) : NO_NEEDS), [view]);
}
