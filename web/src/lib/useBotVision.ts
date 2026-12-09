// The model a chat runs and whether it sees images, for the share sheet and the composer (issue #73).
import { useCallback, useMemo } from "react";
import { defaultModel, useApp } from "../store";
import { t3 } from "./t3";
import { botVision, type BotVision } from "./vision";
import type { Bot, ModelSelection } from "./types";

type State = ReturnType<typeof useApp.getState>;

/** The model a Bot's chat says it runs: that chat's own choice, else the Bot's default. `threadId`: the chat the composer sends to. */
function ownSelection(state: State, bot: Bot | null, threadId?: string | null): ModelSelection | null {
  const target = threadId ?? bot?.mainThreadId ?? null;
  return (
    (target ? state.threads[target]?.modelSelection : null) ??
    (bot?.projectId ? state.projects[bot.projectId]?.defaultModelSelection : null) ??
    null
  );
}

/** ...and, with neither, the app's default. */
export function botModelSelection(state: State, bot: Bot | null, threadId?: string | null): ModelSelection | null {
  return ownSelection(state, bot, threadId) ?? defaultModel(state);
}

export function useBotVision(
  bot: Bot | null,
  threadId?: string | null,
): BotVision & { switchModel: () => Promise<void> } {
  const providers = useApp((s) => s.providers);
  const target = threadId ?? bot?.mainThreadId ?? null;
  // `defaultModel` builds a new object each call, so it can't be a selector's result: only the stored selection is read reactively.
  const own = useApp((s) => ownSelection(s, bot, threadId));
  const settings = useApp((s) => s.settings);
  const fallback = useMemo(() => own ?? defaultModel(useApp.getState()), [own, providers, settings]);
  const selection = own ?? fallback;
  const vision = botVision(selection, providers);
  const offer = vision.offer;
  const switchModel = useCallback(async () => {
    if (!target || !offer) return;
    await t3.dispatch({ type: "thread.model-selection.set", threadId: target, modelSelection: offer.selection });
  }, [target, offer]);
  return { ...vision, switchModel };
}
