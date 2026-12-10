// What the page holds about "What's new": the gateway's answer for the versions since the one seen, and what happened asking.
// One request serves the badge, the dialog and the automatic opening, so they never disagree. A load that fails keeps the
// last good answer and says "error" (the dialog offers Try again); the badge then simply has no dot to show.
import { create } from "zustand";
import type { WhatsNewAnswer } from "../../../../shared/whats-new.mts";
import { api } from "../api";

export type WhatsNewStatus = "idle" | "loading" | "ready" | "error";
type Store = {
  status: WhatsNewStatus;
  answer: WhatsNewAnswer | null;
  since: string | null;
  /** The version an update waits to restart for (Settings → Updates could install it now), else null: the corner is its alone. */
  restart: string | null;
};

export const useWhatsNew = create<Store>(() => ({ status: "idle", answer: null, since: null, restart: null }));

let latest = 0;
/** Ask the gateway for the versions after `since` (null: only the one running). A newer ask wins over an older one still on its way. */
export async function loadWhatsNew(since: string | null): Promise<void> {
  const mine = ++latest;
  useWhatsNew.setState({ status: "loading", since });
  try {
    const answer = await api.whatsNew(since);
    if (mine === latest) useWhatsNew.setState({ status: "ready", answer, since });
  } catch {
    if (mine === latest) useWhatsNew.setState({ status: "error" });
  }
}

// After "Got it" the badge turns into the icon next to Settings: the focus the badge had moves to it (WhatsNewBadge.tsx).
let refocusUntil = 0;
export const wantRefocus = () => void (refocusUntil = Date.now() + 5000);
export function takeRefocus(): boolean {
  const lost = !document.activeElement || document.activeElement === document.body;
  const yes = Date.now() < refocusUntil && lost;
  if (yes) refocusUntil = 0;
  return yes;
}

// The version whose dialog opened by itself on this device: closing it with Esc must not bring it back at the next load.
const OPENED = "kinbot.whatsNew.opened";
export function openedFor(): string | null {
  try {
    return localStorage.getItem(OPENED);
  } catch {
    return null;
  }
}
export function rememberOpened(version: string) {
  try {
    localStorage.setItem(OPENED, version);
  } catch {
    // Private window: it may open again next time, which is only a repeat.
  }
}
