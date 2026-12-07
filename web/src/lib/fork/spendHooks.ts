// fork: the hooks that tell a surface whether the budget has paused the bot it shows (issue #56). A face, a chat and the
// Needs you count all ask the same question of the same view, so none of them keeps its own copy of the answer.
import { pauseReason } from "../../../../shared/spend-cap.mts";
import { useMemo } from "react";
import { botCapKey, budgetNeeds, isCapPaused, type BudgetNeed, type CapView } from "./spend";
import { useSpend } from "./spendStore";
import { useApp } from "../../store";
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

/** The cap that paused the bot this thread belongs to, or null. */
export function useBudgetPausedThread(threadId: string | null | undefined): CapView | null {
  // The thread's owner changes rarely; reading it inside the selector keeps a face from re-rendering on every item.
  const slug = useApp(() => botOfThread(threadId) ?? "");
  return useBudgetPausedBot(slug);
}

/**
 * What a face wears while the budget has stopped its bot, or null when it isn't stopped: the resting pose is the same, the
 * badge says why in words (a budget limit, a run that made no progress, a run that read a lot and wrote nothing).
 */
export function usePausedFace(threadId: string | null | undefined): { label: string } | null {
  const cap = useBudgetPausedThread(threadId);
  return isCapPaused(cap) ? { label: pauseReason(cap.state.cause) } : null;
}

const NO_NEEDS: BudgetNeed[] = [];
/** Everything the budget has stopped: it counts toward Needs you. */
export function useBudgetNeeds(): BudgetNeed[] {
  const view = useSpend((s) => s.view);
  // One list per view, not per render: Home's model and the counts memoize on it.
  return useMemo(() => (view ? budgetNeeds(view) : NO_NEEDS), [view]);
}
