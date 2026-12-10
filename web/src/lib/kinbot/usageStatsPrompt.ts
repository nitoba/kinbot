// When "Share anonymous usage stats?" may open. Kinbot asked at once on every first start, so a person who had just skipped
// the first-run guide met a dialog over Home before they had seen anything. The question is for a calm moment: after the guide
// is over for good, and never in the session that ended it. Settings → Usage stats has the same switch (off) at any time, so
// nothing is lost by waiting; an install that never had a guide (an update from a version without stats) asks as before.
import { useState } from "react";
import type { OnboardingState } from "../../../../shared/onboarding.mts";
import { useOnboardingStore } from "./onboarding";

export type GuideFacts = {
  /** The gateway has answered about the guide (or failed to). */
  loaded: boolean;
  /** The guide's status now; null when the gateway has no guide. */
  status: OnboardingState["status"] | null;
  /** This page showed the guide, in progress or paused, at some point since it loaded. */
  sawGuide: boolean;
};

/**
 * Whether the prompt may open. Not while the guide is unread, active, or paused ("Skip setup for now" leaves it paused and
 * Home shows "Finish setting up": still the first experience), and not in a session that saw the guide. The next session,
 * with the guide done, is the calm moment.
 */
export function statsPromptMayOpen({ loaded, status, sawGuide }: GuideFacts): boolean {
  if (!loaded) return false;
  if (status === "active" || status === "paused") return false;
  return !sawGuide;
}

/** `statsPromptMayOpen` for the page, from the guide's store. */
export function useStatsPromptMayOpen(): boolean {
  const loaded = useOnboardingStore((store) => store.loaded);
  const status = useOnboardingStore((store) => store.state?.status ?? null);
  // Remembered during the render that shows the guide in progress, so it is already true when the same page finds it done.
  const [sawGuide, setSawGuide] = useState(false);
  if ((status === "active" || status === "paused") && !sawGuide) setSawGuide(true);
  return statsPromptMayOpen({ loaded, status, sawGuide });
}

/** The usage-stats question is waiting to be asked: the gateway has a collector, and it hasn't been asked or blocked (the condition `UsageStatsPrompt` opens on; What's new waits for it). */
export const statsQuestionPending = (state: { asked: boolean; blockedBy?: unknown; endpoint?: unknown }): boolean =>
  !state.asked && !state.blockedBy && Boolean(state.endpoint);
