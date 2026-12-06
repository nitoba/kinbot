// fork: switching between a bot's chats on the phone (delivery 2, "02 · Switch chat" in docs/design). Below 760 px the
// chat column isn't there, so the title in the chat's header opens the same list as a bottom sheet: pick a chat to go
// to it, or start a new one. The data and rows are ChatList's (useBotChats, ChatItems, useChatMenu).
import { MessagesSquare, Search, SquarePen } from "lucide-react";
import { useEffect, useId, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import { selectThread } from "../../store";
import { botTokens } from "../../lib/fork/botTokens";
import { swipeDismisses, trapTarget } from "../../lib/fork/sheetGestures";
import { useBotChats } from "../../lib/fork/useBotChats";
import type { Bot } from "../../lib/types";
import { ChatItems } from "./ChatItems";
import { useChatMenu } from "./ChatMenu";
import { hasOpenOverlay } from "../../lib/fork/overlayExit";
import { Spinner } from "./Shimmer";

const FOCUSABLE = "button, a[href], input, textarea, select, [tabindex]";
/** The long-press menu and the delete confirmation are drawn above the sheet and answer to Esc and Tab themselves. */
const OVERLAY = '[role="menu"], [data-bot-modal]';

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
  const [query, setQuery] = useState("");
  const chats = useBotChats(bot, query);
  const menu = useChatMenu(bot);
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
        (element) => !element.matches(":disabled, [tabindex='-1']") && element.getClientRects().length > 0,
      );
    (focusable()[0] ?? panel.current)?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      // A menu or the delete dialog on top handles its own Esc and Tab, and so does the name being typed.
      if (hasOpenOverlay(document, OVERLAY)) return;
      const typing = event.target instanceof HTMLInputElement && event.target.type !== "search"; // the search box is not a name being typed: Esc closes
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

  // The search box is there only while the bot has chats of its own; words left from before don't count without it.
  const searching = !!query.trim() && chats.chatCount > 0;
  const noMatch = searching && chats.noMatch;

  const open = (threadId: string) => {
    selectThread(bot, threadId);
    onClose();
  };
  const startChat = async () => {
    if (await chats.startChat()) onClose();
  };
  const newChat = (className: string) => (
    <button
      type="button"
      onClick={() => void startChat()}
      disabled={chats.creating || !chats.canCreate}
      className={`${className} flex items-center justify-center gap-1.5 rounded-xl bg-bot px-4 text-on-bot disabled:opacity-50`}
    >
      {chats.creating ? <Spinner size={14} /> : <SquarePen size={15} aria-hidden="true" />} New chat
    </button>
  );

  // Swipe down on the grabber or the heading to close. The list keeps its own scroll. Only the finger that started
  // the drag moves or ends it; another finger landing meanwhile is ignored.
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
        style={{ ...botTokens(bot.color), transform: drag ? `translateY(${drag}px)` : undefined }}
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
          <div className="flex items-center gap-2 px-4 pb-2">
            <h2 id={titleId} className="font-display min-w-0 flex-1 truncate text-[16px] font-semibold text-fg">
              {bot.name}&rsquo;s chats
            </h2>
            {chats.chatCount > 0 && newChat("h-11 text-[14px] font-semibold")}
          </div>
          {chats.chatCount > 0 && (
            <label className="kin-sheet-search mx-4 mb-2 flex h-10 items-center gap-2 rounded-xl border border-line bg-fill-1 px-3 text-muted focus-within:border-bot">
              <Search size={15} aria-hidden="true" className="shrink-0" />
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={`Search ${bot.name} chats`}
                aria-label={`Search ${bot.name}'s chats`}
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                enterKeyHint="search"
                className="min-w-0 flex-1 bg-transparent text-[14px] text-fg outline-none placeholder:text-faint"
              />
            </label>
          )}
        </div>
        <nav
          aria-label={`${bot.name}'s chats`}
          className="kin-sheet-list scroll-thin min-h-0 flex-1 overflow-y-auto px-3"
        >
          {/* Always here, filled when the words find nothing anywhere, so a screen reader hears it. */}
          <p role="status" className={noMatch ? "fade-up px-2 pt-4 text-[13px] leading-5 text-muted" : undefined}>
            {noMatch ? `No chats match “${query.trim()}”.` : ""}
          </p>
          <ChatItems
            bot={bot}
            chats={chats}
            onOpen={open}
            {...menu.rows}
            empty={
              searching ? null : (
                <div className="kin-sheet-invite">
                  <span className="kin-sheet-invite-icon" aria-hidden="true">
                    <MessagesSquare size={20} />
                  </span>
                  <h3 className="text-[15px] font-semibold text-fg">Keep topics apart</h3>
                  <p className="text-[13px] leading-5 text-muted">
                    Start a new chat for each topic. {bot.name} remembers you in all of them, and you can come back to
                    Main anytime.
                  </p>
                  {newChat("h-10 text-[14px] font-semibold")}
                </div>
              )
            }
          />
        </nav>
      </div>
      {menu.overlays}
    </div>,
    document.body,
  );
}
