// fork: the failures dismissed from Needs you, as this page holds them. The list lives on the gateway (needsDismissedSync.ts loads
// it and sends each dismissal; server/fork-needs-dismissed.mts keeps it), so a dismiss on the phone empties the list on the desktop
// too. This file is only what the page reads: the list, and the filter that hides a dismissed failure. A dismissal is for one failed
// run, so the same chat failing again is a new item (shared/fork-needs-dismissed.mts).
import { create } from "zustand";
import { isDismissed, type Dismissed } from "../../../../shared/fork-needs-dismissed.mts";

export { isDismissed, type Dismissed };

type Store = {
  dismissed: Dismissed;
  /** The gateway has answered: before that nothing is hidden, and a failure shows for a moment on a fresh load. */
  loaded: boolean;
};
export const useDismissed = create<Store>(() => ({ dismissed: {}, loaded: false }));
