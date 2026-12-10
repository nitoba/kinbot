// The bots whose app approval came over as "automatic" when it left their own file (#197): the owner looks at them once, in Needs you.
// The gateway keeps the list (`GET /api/approval-notice`); what each bot's approval is now is the bot's own, in the store.
import { useMemo } from "react";
import { create } from "zustand";
import { useApp } from "../../store";
import { apiRequest } from "../api";
import type { Bot } from "../types";

export const useApprovalNotice = create<{ bots: string[] }>(() => ({ bots: [] }));

/** A gateway without the route has none. */
export const loadApprovalNotice = () =>
  apiRequest<{ bots?: unknown }>("/api/approval-notice", { cache: "no-store" }).then(
    ({ bots }) => useApprovalNotice.setState({ bots: Array.isArray(bots) ? bots : [] }),
    () => {},
  );

/** The owner leaves them as they are: the notice never comes back. */
export async function keepApprovals() {
  await apiRequest("/api/approval-notice/keep", { method: "POST", body: "{}" });
  useApprovalNotice.setState({ bots: [] });
}

/** The ones still automatic: one that was told to ask, or is gone, has left. */
export function useAutomaticBots(): Bot[] {
  const slugs = useApprovalNotice((state) => state.bots);
  const bots = useApp((state) => state.bots);
  return useMemo(
    () => slugs.flatMap((slug) => (bots[slug]?.executorApproval === "automatic" ? [bots[slug]] : [])),
    [slugs, bots],
  );
}
