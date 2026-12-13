// The model that answers in a conversation, and changing it. The Details panel and the composer's chip show and set the same one.
import { t3 } from "../t3";
import { t } from "../i18n";
import type { Bot, ModelSelection } from "../types";
import { chatModelFrom } from "../routines";
import { setBotModel, toast, useApp } from "../../store";

export function useChatModel(bot: Bot, threadId: string | null) {
  const shell = useApp((s) => (threadId ? s.threads[threadId] : undefined));
  const project = useApp((s) => (bot.projectId ? s.projects[bot.projectId] : undefined));
  const main = threadId === bot.mainThreadId;
  const model = main
    ? chatModelFrom(bot, shell, project)
    : (shell?.modelSelection ?? project?.defaultModelSelection ?? null);
  /** The change itself; it throws when T3 refuses (the warning step shows why and keeps the pick). */
  const apply = (selection: ModelSelection): Promise<unknown> =>
    threadId && !main
      ? t3.dispatch({ type: "thread.model-selection.set", threadId, modelSelection: selection })
      : setBotModel(bot.slug, selection);
  const change = (selection: ModelSelection) =>
    apply(selection).catch((error: unknown) =>
      toast(error instanceof Error ? error.message : t("details.modelFailed")),
    );
  return { model, change, apply };
}
