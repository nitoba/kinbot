// What waits on the person, as state and not as what happens to be drawn: an app that opens something by itself asks here first.
// Three sources, because each knows first at a different moment: the Needs you list (every chat, room and helper), the requests
// of the conversations this device has loaded, and the cards of a chat that have no request behind them (a connect link).
import { create } from "zustand";
import { findRequest, requestStatus, secretStatus } from "../runtimeRequests";
import type { ThreadData } from "../../store/context";
import type { NeedsItem } from "./needsYou";

/** A loaded conversation holds an approval, a question or a secret nobody has answered. */
export const threadAwaits = (data: Pick<ThreadData, "items" | "requests" | "stale">): boolean =>
  !data.stale &&
  Object.values(data.items).some((item) =>
    item.type === "approval_request" || item.type === "user_input_request"
      ? requestStatus(item, findRequest(data.requests, item.requestId)) === "pending"
      : item.secretStatus !== undefined && secretStatus(item) === "pending",
  );

/** The Needs you items that are a question to the person; a failure or a missed run can wait behind a dialog. */
export const asksOwner = (items: readonly Pick<NeedsItem, "kind">[]): boolean =>
  items.some((item) => item.kind === "approval" || item.kind === "question");

/** How many cards on screen wait on the person with no request in the store (ExecutorConnectCard). */
export const useWaitingCards = create<{ count: number }>(() => ({ count: 0 }));
/** Count a card in while it waits; returns the way out. */
export function holdWaitingCard(): () => void {
  useWaitingCards.setState((state) => ({ count: state.count + 1 }));
  return () => useWaitingCards.setState((state) => ({ count: state.count - 1 }));
}
