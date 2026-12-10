// The bots whose conversation in T3 Kinbot isn't sure of (#237): the owner settles each in Needs you. The gateway says which, in the
// bot itself (`homeProblem`); it checks by itself the ones T3 hasn't answered about, so those show only once it tried and got no answer.
import { useMemo } from "react";
import { refreshBots, useApp } from "../../store";
import { apiRequest } from "../api";
import type { Bot } from "../types";

export function useLostBots(): Bot[] {
  const bots = useApp((state) => state.bots);
  return useMemo(
    () =>
      Object.values(bots).filter(
        ({ homeProblem, mainThreadId }) =>
          !!homeProblem && homeProblem !== "unchecked" && !(homeProblem === "waiting" && mainThreadId),
      ),
    [bots],
  );
}

/** `check` asks T3 again, `keep` takes the conversation as it is claimed, `new` starts one here (or leaves it where it is). */
export async function settleBotHome(slug: string, choice: "check" | "keep" | "new") {
  await apiRequest(`/api/bots/${slug}/home`, { method: "POST", body: JSON.stringify({ choice }) });
  await refreshBots();
}

/** The gateway can't read its own list of conversations: it makes a new one, and the owner then confirms each bot's. */
export async function remakeBotHomes() {
  await apiRequest("/api/bot-homes/remake", { method: "POST", body: "{}" });
  await refreshBots();
}
