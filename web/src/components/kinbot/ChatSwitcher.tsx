// Switching between a bot's chats on the phone (delivery 2, "02 · Switch chat" in docs/design). Below 760 px the
// chat column isn't there, so the title in the chat's header opens the same list as a bottom sheet: the faces of the bots
// across the top (tap one to see its chats), then the chats of that bot to go to, or a new one to start. The data and the
// rows are the column's (useBotChats, useChatMenu); SheetChats draws them for a thumb: swipe, long press, Undo.
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { selectThread, useApp } from "../../store";
import { botTokens } from "../../lib/kinbot/botTokens";
import { swipeDismisses, trapTarget } from "../../lib/kinbot/sheetGestures";
import { switcherBots } from "../../lib/kinbot/switcherBots";
import type { Bot } from "../../lib/types";
import { hasOpenOverlay } from "../../lib/kinbot/overlayExit";
import { BotStrip } from "./BotStrip";
import { SheetChats } from "./SheetChats";
import { t } from "../../lib/i18n";

const FOCUSABLE = "button, a[href], input, textarea, select, [tabindex]";
/** The long-press menu and the delete confirmation are drawn above the sheet and answer to Esc and Tab themselves. */
const OVERLAY = '[role="menu"], [data-bot-modal]';

/** A swipe action of a row that is shut: it is out of sight, so Tab skips it. */
function hiddenAction(element: HTMLElement) {
  const actions = element.closest(".kin-swipe-actions");
  const row = actions?.closest<HTMLElement>(".kin-swipe");
  return !!actions && !row?.hasAttribute("data-open") && !row?.hasAttribute("data-dragging");
}

/**
 * The bottom sheet of `bot`'s chats. `returnFocus` is the control that opened it: focus goes back there when the
 * sheet closes, whichever way it closes.
 */
export function ChatSwitcher({
  bot,
  returnFocus,
  onClose,
}: {
  bot: Bot;
  returnFocus: RefObject<HTMLElement | null>;
  onClose: () => void;
}) {
  // The bot whose chats the sheet shows: the open one until a face is tapped. Picking a chat is what changes bot.
  const [viewing, setViewing] = useState(bot.slug);
  const bots = useApp((state) => state.bots);
  const projects = useApp((state) => state.projects);
  const previews = useApp((state) => state.previews);
  const threads = useApp((state) => state.threads);
  const faces = useMemo(() => {
    const activity = (candidate: Bot) =>
      (candidate.mainThreadId
        ? (previews[candidate.mainThreadId]?.at ?? threads[candidate.mainThreadId]?.updatedAt)
        : null) ??
      candidate.createdAt ??
      "";
    const list = switcherBots(bots, projects, activity);
    return list.some((candidate) => candidate.slug === bot.slug) ? list : [bot, ...list];
  }, [bots, projects, previews, threads, bot]);
  // The bot the sheet was opened for is the caller's own (its header drew it); another is the store's.
  const viewed = viewing === bot.slug ? bot : (faces.find((candidate) => candidate.slug === viewing) ?? bot);

  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  const [drag, setDrag] = useState<number | null>(null);
  const gesture = useRef<{ pointerId: number; y: number; at: number } | null>(null);

  // Focus goes into the sheet and comes back to the control that opened it. Esc closes it, and Tab stays inside.
  useEffect(() => {
    const opener = returnFocus.current;
    const focusable = () =>
      Array.from(panel.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []).filter(
        (element) =>
          !element.matches(":disabled, [tabindex='-1']") &&
          element.getClientRects().length > 0 &&
          !hiddenAction(element),
      );
    (focusable()[0] ?? panel.current)?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      // A menu or the delete dialog on top handles its own Esc and Tab, and so does the name being typed.
      if (hasOpenOverlay(document, OVERLAY)) return;
      const typing = event.target instanceof HTMLInputElement && event.target.type !== "search"; // the search box is not a name being typed: Esc closes
      // A row left open over its actions closes first (SheetChats listens for the same key); the next Esc closes the sheet.
      if (event.key === "Escape" && !typing && panel.current?.querySelector(".kin-swipe[data-open]")) return;
      if (event.key === "Escape" && !typing) {
        event.preventDefault();
        event.stopImmediatePropagation();
        close.current();
      } else if (event.key === "Tab" && panel.current) {
        const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const target = trapTarget(focusable(), active, event.shiftKey, panel.current);
        if (target) {
          event.preventDefault();
          target.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      // The control itself, not whatever had focus: a tap doesn't focus a button on Safari. When the chat changed under
      // it (the header was drawn again), the new title is where focus belongs.
      (opener?.isConnected ? opener : document.querySelector<HTMLElement>(".chat-title"))?.focus({
        preventScroll: true,
      });
    };
  }, [returnFocus]);

  // Swipe down on the grabber to close. The list keeps its own scroll. Only the finger that started the drag moves or
  // ends it; another finger landing meanwhile is ignored.
  const begin = (event: ReactPointerEvent) => {
    if (gesture.current || event.button !== 0 || (event.target as HTMLElement).closest("button")) return;
    gesture.current = { pointerId: event.pointerId, y: event.clientY, at: event.timeStamp };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setDrag(0);
  };
  const move = (event: ReactPointerEvent) => {
    if (gesture.current?.pointerId === event.pointerId) setDrag(Math.max(0, event.clientY - gesture.current.y));
  };
  // A cancelled touch or a lost capture ends the drag in place: the sheet springs back.
  const drop = (event: ReactPointerEvent) => {
    if (gesture.current?.pointerId !== event.pointerId) return;
    gesture.current = null;
    setDrag(null);
  };
  const end = (event: ReactPointerEvent) => {
    const start = gesture.current;
    if (start?.pointerId !== event.pointerId) return;
    gesture.current = null;
    setDrag(null);
    if (start && swipeDismisses(event.clientY - start.y, event.timeStamp - start.at)) onClose();
  };

  return createPortal(
    <div
      className="kin-sheet-backdrop"
      onPointerDown={(event) => {
        // With a menu up, this tap only closes the menu.
        if (event.target === event.currentTarget && !hasOpenOverlay(document, OVERLAY)) onClose();
      }}
    >
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="kin-sheet"
        data-dragging={drag !== null || undefined}
        data-switching={viewed.slug !== bot.slug || undefined}
        style={{ ...botTokens(viewed.color), transform: drag ? `translateY(${drag}px)` : undefined }}
      >
        <div
          className="kin-sheet-head"
          onPointerDown={begin}
          onPointerMove={move}
          onPointerUp={end}
          onPointerCancel={drop}
          onLostPointerCapture={drop}
        >
          <span className="kin-sheet-grabber" aria-hidden="true" />
          <h2 id={titleId} className="sr-only">
            {t("switcher.botChats", { name: viewed.name })}
          </h2>
        </div>
        <BotStrip bots={faces} viewing={viewed.slug} openSlug={bot.slug} onView={(next) => setViewing(next.slug)} />
        <SheetChats
          key={viewed.slug}
          bot={viewed}
          selectedHere={viewed.slug === bot.slug}
          onOpen={(target, threadId) => {
            selectThread(target, threadId);
            onClose();
          }}
          onClose={onClose}
        />
      </div>
    </div>,
    document.body,
  );
}
