// fork: how a page that owns the keys (Needs you: ↵ approves, Esc declines) reaches the approval card it shows. The card
// keeps the request, its response state and what each button sends (Cards.tsx → ApprovalFrame); a page that provides
// this context only gets a handle to its two answers while the card is waiting, and the main button shows ↵ when the
// page can take it (a request with a no).
// Without a provider (the conversation) nothing changes.
import { createContext } from "react";

export type ApprovalHandle = {
  /** The first option, the one that says yes. Does nothing while an answer is already on its way. */
  approve: () => void;
  /**
   * The option that says no, with the card's word for it ("Decline"); null when the request has none. `send` goes through
   * the card (its buttons wait meanwhile) and resolves true once the answer went out.
   */
  decline: { label: string; send: () => Promise<boolean> } | null;
};

/** Called with the handle while the card waits on the person, and with null when it stops waiting or leaves. */
export const ApprovalKeys = createContext<((handle: ApprovalHandle | null) => void) | null>(null);

/** True inside a conversation's transcript (WorkLogProvider): ↵ approves the one approval waiting there (useEnterApproves). */
export const EnterApproves = createContext(false);

/**
 * Where a card's decisions go instead of the card: the Needs you page on a phone hands over a bar at the screen's
 * bottom (frame PVCls), so Approve stays under the thumb. Without it the decisions stay in the card.
 */
export const ApprovalSlot = createContext<HTMLElement | null>(null);
