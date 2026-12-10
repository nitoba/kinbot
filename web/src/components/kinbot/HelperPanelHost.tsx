// Where the helper's panel sits (issue #220 part 2): beside the chat, in the place Details takes, or beside a room's channel; on a phone a
// sheet from the bottom over a dim. It stays mounted for its leave (it slides out in 180 ms) and keeps the helper it showed; it is closed
// when the person moves to another conversation. When it closes the focus goes back to the card that opened it.
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import {
  closeHelperPanel,
  helperPanelTrigger,
  useHelperPanel,
  type HelperPanelOpen,
} from "../../lib/kinbot/helperPanel";
import { PANEL_LEAVE_MS, usePresence } from "../../lib/kinbot/presence";
import { usePhone } from "../../lib/kinbot/usePhone";
import { markVisibleThreadRead, useApp } from "../../store";
import { HelperPanel } from "./HelperPanel";

export type PanelScope = { kind: "chat"; slug: string; threadId: string } | { kind: "room"; roomId: string };

/** Whether the open panel belongs to what is on screen. */
export const inScope = (open: HelperPanelOpen | null, scope: PanelScope): boolean =>
  !!open &&
  (scope.kind === "room"
    ? open.roomId === scope.roomId
    : !open.roomId && open.slug === scope.slug && open.threadId === scope.threadId);

/** Back to the card: the helper's own, else the element that opened the panel. Only when the focus was in the panel or nowhere. */
function restoreFocus(id: string | null, panel: Element | null) {
  const active = document.activeElement;
  if (active && active !== document.body && !panel?.contains(active)) return;
  const card = id
    ? document.querySelector<HTMLElement>(
        `[data-helper="${CSS.escape(id)}"] .kin-hc-open, button[data-helper="${CSS.escape(id)}"]`,
      )
    : null;
  const trigger = helperPanelTrigger();
  (card ?? (trigger?.isConnected ? trigger : null))?.focus({ preventScroll: true });
}

/** The least room a chat keeps beside the panel; with less than this and the panel's own least width, the panel floats over the chat. */
const CHAT_MIN = 340;
const PANEL_MIN = 372;

/** Whether the conversation (what its row leaves after the chat list) is too narrow to hold the chat and the panel side by side. */
function useFloats(slot: RefObject<HTMLElement | null>, on: boolean) {
  const [floats, setFloats] = useState(false);
  useLayoutEffect(() => {
    const row = slot.current?.parentElement;
    if (!on || !row) return;
    const read = () => {
      const list = row.querySelector<HTMLElement>(":scope > .kin-chat-list")?.offsetWidth ?? 0;
      const room = row.clientWidth - list;
      if (room > 0) setFloats(room < CHAT_MIN + PANEL_MIN);
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(row);
    return () => observer.disconnect();
  }, [slot, on]);
  return floats;
}

// The hosts on the page: none left means the person went somewhere without helpers (Home, Settings), and the panel closes. Read after
// the commit, so one chat's host giving way to another's is not "none".
let hosts = 0;

export function HelperPanelHost({ scope }: { scope: PanelScope }) {
  const open = useHelperPanel();
  const here = inScope(open, scope);
  const phone = usePhone();
  const presence = usePresence(here, PANEL_LEAVE_MS);
  const [held, setHeld] = useState<HelperPanelOpen | null>(here ? open : null);
  if (here && open !== held) setHeld(open);
  const shown = here ? open : held;
  const bot = useApp((s) => (shown ? (s.bots[shown.slug] ?? s.historicalBots[shown.slug]) : undefined));
  const panel = useRef<HTMLDivElement>(null);

  // On screen for another conversation: this one is not it. (A panel brought back by a reload waits for its chat to load.)
  const stale =
    !!open && !here && (scope.kind === "chat" ? !open.roomId : !!open.roomId && open.roomId !== scope.roomId);
  useEffect(() => {
    if (stale) closeHelperPanel();
  }, [stale]);

  useEffect(() => {
    hosts++;
    return () => {
      hosts--;
      queueMicrotask(() => {
        if (hosts === 0) closeHelperPanel();
      });
    };
  }, []);

  // A phone's sheet is modal: the page under it takes no touch, key or focus, and isn't read as if the person saw it.
  const modal = phone && here;
  useEffect(() => {
    const page = modal ? document.querySelector("main") : null;
    if (!page) return;
    page.inert = true;
    return () => {
      page.inert = false;
      void markVisibleThreadRead();
    };
  }, [modal]);
  const floats = useFloats(panel, presence.mounted && !phone && scope.kind === "chat");

  const was = useRef(false);
  const lastId = useRef<string | null>(null);
  useEffect(() => {
    if (shown) lastId.current = shown.id;
  });
  useEffect(() => {
    if (was.current && !here) restoreFocus(lastId.current, panel.current);
    was.current = here;
  }, [here]);

  if (!presence.mounted || !shown || !bot) return null;
  const content = <HelperPanel open={shown} bot={bot} phone={phone} leaving={presence.leaving} />;
  if (!phone)
    return (
      <div
        ref={panel}
        className="kin-hp-slot"
        data-room={shown.roomId ? "" : undefined}
        data-floats={floats ? "" : undefined}
        data-leaving={presence.leaving ? "" : undefined}
      >
        {content}
      </div>
    );
  return createPortal(
    <div ref={panel} className="kin-hp-sheet" data-leaving={presence.leaving ? "" : undefined}>
      <div className="kin-hp-scrim" aria-hidden="true" onClick={closeHelperPanel} />
      {content}
    </div>,
    document.body,
  );
}
