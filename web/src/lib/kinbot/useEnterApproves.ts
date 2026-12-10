// ↵ approves the one approval a conversation is waiting on (the frames' "Approve and run ↵"). Needs you has its own
// keys (approvalKeys.ts); this is the conversation's. It stays out of the way of typing: it never reads a ↵ aimed at a
// field, a button, a link, a dialog or the helper's panel beside the chat, and it waits a moment after the card appears (Needs you's own wait) so the ↵ that sent the message
// before it can't approve what the bot then asks. With two cards waiting it arms neither (each runs something else).
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { APPROVAL_ARM_MS } from "./needsYou";

const waiting = new Set<object>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const count = () => waiting.size;

/** Another card that waits for the person is on screen (the helper's panel draws one): no ↵ answers while it is. */
export function useHoldsEnter(on: boolean) {
  const [token] = useState(() => ({}));
  useEffect(() => {
    if (!on) return;
    waiting.add(token);
    changed();
    return () => {
      waiting.delete(token);
      changed();
    };
  }, [on, token]);
}

/** True while a ↵ would reach `approve`: the card waits, it is the only one, and it has been on screen a moment. */
export function useEnterApproves(on: boolean, approve: () => void) {
  const [token] = useState(() => ({}));
  const latest = useRef(approve);
  useEffect(() => {
    latest.current = approve;
  });
  const armed = useRef(false);
  useEffect(() => {
    if (!on) return;
    waiting.add(token);
    changed();
    const timer = window.setTimeout(() => {
      armed.current = true;
    }, APPROVAL_ARM_MS);
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Enter" || !armed.current || waiting.size !== 1) return;
      if (event.defaultPrevented || event.isComposing || event.repeat) return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      const target = event.target instanceof Element ? event.target : null;
      if (
        target?.closest(
          "input, textarea, select, button, a, summary, [contenteditable], [role=dialog], [role=menu], .kin-hp",
        )
      )
        return;
      if (document.querySelector("[role=dialog], [role=menu]")) return;
      event.preventDefault();
      latest.current();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", onKey);
      armed.current = false;
      waiting.delete(token);
      changed();
    };
  }, [on, token]);
  return useSyncExternalStore(subscribe, count, count) === 1 && on;
}
