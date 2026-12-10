// Which request Home shows as its full card. It is pinned: a newer request never takes its place, it becomes a row. When the
// pinned one stops waiting, the next one rises only once its receipt is gone and neither the pointer nor the focus is in the
// panel, so the card under a hand about to press is always the one that was read.
import { type FocusEvent, type PointerEvent, type RefObject, useEffect, useState } from "react";
import { type NeedsItem, requestKey } from "../../lib/kinbot/needsYou";

/** The request that can be the full card: one this machine can answer in place. A failure or a missed run is a row. */
const answerable = (item: NeedsItem) =>
  !!item.requestId && item.inApp && (item.kind === "approval" || item.kind === "question");

/** The wait before the next card rises, so it never appears in the same beat the last one left. */
const RISE_MS = 400;

export function useFeatured(
  needs: readonly NeedsItem[],
  panel: RefObject<HTMLElement | null>,
  /** Whether the request's receipt is still in its place. */
  receiptOf: (pinned: string) => boolean,
) {
  const candidates = needs.filter(answerable);
  const [pinned, setPinned] = useState<string | null>(() => (candidates[0] ? requestKey(candidates[0]) : null));
  const [pointer, setPointer] = useState(false);
  const [focus, setFocus] = useState(false);
  const featured = candidates.find((item) => requestKey(item) === pinned) ?? null;
  const next = candidates[0] ? requestKey(candidates[0]) : null;
  const held = pointer || (pinned !== null && receiptOf(pinned));
  useEffect(() => {
    if (featured || !next || held) return;
    // Read again here: a focused button that leaves with its card says nothing on its way out.
    if (focus && panel.current?.contains(document.activeElement)) return;
    // Nothing was ever shown (the page opened before T3 answered): no card left, so there is nothing to wait out.
    const timer = window.setTimeout(() => setPinned(next), pinned ? RISE_MS : 0);
    return () => window.clearTimeout(timer);
  }, [featured, next, held, pinned, panel, focus]);
  return {
    featured,
    /** The pinned request's key, also once it has stopped waiting. */
    pinned,
    /** For the panel: what tells the hook the person is there. A touch has no hover, so it never holds. */
    watch: {
      onPointerEnter: (event: PointerEvent) => event.pointerType !== "touch" && setPointer(true),
      onPointerLeave: () => setPointer(false),
      onFocus: () => setFocus(true),
      onBlur: (event: FocusEvent) => setFocus(event.currentTarget.contains(event.relatedTarget as Node | null)),
    },
  };
}
