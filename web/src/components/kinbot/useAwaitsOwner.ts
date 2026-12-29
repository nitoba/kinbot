// Whether anything waits on the person right now (lib/kinbot/awaitsOwner.ts): an approval, a question, a secret, a sign-in or a
// bot asking for a helper. What's new never opens over it, whatever draws it.
import { useEffect } from "react";
import { asksOwner, threadAwaits, useWaitingCards } from "../../lib/kinbot/awaitsOwner";
import { loadHelperRequests, useHelperRequestCount } from "../../lib/kinbot/helperBots";
import { perThread } from "../../lib/kinbot/threadParts";
import { botMainThreadKey, useApp } from "../../store";
import { useNeedsItems } from "./useNeedsYou";
import { useSignInNeeds } from "./useSignInNeeds";

const awaits = perThread(threadAwaits);

export function useAwaitsOwner(): boolean {
  useEffect(() => void loadHelperRequests(), []);
  const needs = asksOwner(useNeedsItems());
  const signIn = useSignInNeeds().length > 0;
  const helpers = useHelperRequestCount() > 0;
  const cards = useWaitingCards((state) => state.count > 0);
  const loaded = useApp((state) => Object.values(state.threadData).some(awaits));
  // The conversation on screen, even when its request was dismissed from the list; before T3's snapshot nobody knows.
  const open = useApp((state) => {
    if (state.shellPending) return true;
    const bot = state.selected ? state.bots[state.selected] : undefined;
    const thread = state.selectedThreadId ?? (bot ? botMainThreadKey(bot) : null);
    return !state.page && !!thread && !!state.threads[thread]?.pendingRuntimeRequest;
  });
  return needs || signIn || helpers || cards || loaded || open;
}
