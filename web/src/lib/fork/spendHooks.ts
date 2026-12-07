// fork: the hooks that tell a surface whether the budget has paused the bot it shows (issue #56). A face, a chat and the
// Needs you count all ask the same question of the same view, so none of them keeps its own copy of the answer.
import { botCapKey, budgetNeeds, type BudgetNeed, type CapView } from "./spend";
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

const NO_NEEDS: BudgetNeed[] = [];
/** Everything the budget has stopped: it counts toward Needs you. */
export function useBudgetNeeds(): BudgetNeed[] {
  const view = useSpend((s) => s.view);
  return view ? budgetNeeds(view) : NO_NEEDS;
}
