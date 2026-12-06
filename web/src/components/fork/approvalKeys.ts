// fork: how a page that owns the keys (Needs you: ↵ approves, Esc declines) reaches the approval card it shows. The card
// keeps the request, its response state and what each button sends (Cards.tsx → ApprovalFrame); a page that provides
// this context only gets a handle to its two answers while the card is waiting, and shows the ↵ hint on the main button.
// Without a provider (the conversation) nothing changes.
import { createContext } from "react";

export type ApprovalHandle = {
  /** The first option, the one that says yes. Does nothing while an answer is already on its way. */
  approve: () => void;
  /** The option that says no; null when the request has none. */
  decline: (() => void) | null;
};

/** Called with the handle while the card waits on the person, and with null when it stops waiting or leaves. */
export const ApprovalKeys = createContext<((handle: ApprovalHandle | null) => void) | null>(null);
