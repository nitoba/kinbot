// The phone's long-press menu ("Long-press menu", frame J41DrP): the rest of the sheet dims, the pressed row is lifted
// to just under the bot faces, and the menu opens below it. The menu is the shared Menu (its Esc, its outside tap, its
// items); this adds the lift, and the keyboard a touch menu otherwise lacks: focus enters it, the arrows move, Tab stays in.
import { pageRect } from "../../lib/kinbot/pageUnits";
import { useEffect, useRef, useState } from "react";
import type { ChatLive } from "../../lib/kinbot/chatStatus";
import type { ChatRow } from "../../lib/kinbot/chats";
import { Menu, type MenuItem } from "../ui";
import { SheetRowBody } from "./SheetChatRow";

/** Where the menu sits under the lifted row: its height (a row is 62 px) and a gap. */
const LIFT_HEIGHT = 62;
const GAP = 8;
/** How long after it opens the menu ignores taps. */
export const ARM_MS = 350;

/** The swipe wrapper of a chat's row (it carries the chat's id). */
const rowOf = (threadId: string) =>
  [...document.querySelectorAll<HTMLElement>("[data-chat-id]")].find((element) => element.dataset.chatId === threadId);

export function SheetMenu({
  chat,
  live,
  selected,
  soleMain,
  items,
  onClose,
}: {
  chat: ChatRow;
  live: ChatLive | undefined;
  selected: boolean;
  soleMain: boolean;
  items: MenuItem[];
  onClose: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  // The finger that held the row is still down when the menu appears under it, and lifting it can land a tap on an item
  // (Delete…, on a phone with the row near the foot). Taps in the first moments belong to the hold, not to the menu.
  const armed = useRef(false);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      armed.current = true;
    }, ARM_MS);
    return () => window.clearTimeout(timer);
  }, []);
  // The row is lifted to just under the faces (the board's place); where there are none, it stays at the row's own place.
  const [place] = useState(() => {
    const boxOf = (element: HTMLElement | null | undefined) => element && pageRect(element.getBoundingClientRect());
    const sheet = boxOf(document.querySelector<HTMLElement>(".kin-sheet"));
    const strip = boxOf(document.querySelector<HTMLElement>(".kin-bot-strip"));
    const own = boxOf(rowOf(chat.threadId));
    return {
      top: strip?.height ? strip.bottom + 6 : (own?.top ?? 120),
      left: (sheet?.left ?? 0) + 16,
      width: (sheet?.width ?? 390) - 32,
    };
  });

  useEffect(() => {
    const opener = document.activeElement;
    const menu = root.current;
    menu?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus({ preventScroll: true });
    return () => {
      // Focus goes back to the row the menu was lifted from (else to where it was), unless the person already moved it on.
      const row = rowOf(chat.threadId)?.querySelector<HTMLElement>(".kin-chat-item");
      const moved =
        document.activeElement && document.activeElement !== document.body && !menu?.contains(document.activeElement);
      if (moved) return;
      (row ?? (opener instanceof HTMLElement && opener.isConnected ? opener : null))?.focus({ preventScroll: true });
    };
  }, [chat.threadId]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    const list = [...(root.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? [])];
    if (!list.length) return;
    const at = list.indexOf(document.activeElement as HTMLElement);
    const go = (index: number) => {
      event.preventDefault();
      list[(index + list.length) % list.length]?.focus();
    };
    if (event.key === "ArrowDown") go(at + 1);
    else if (event.key === "ArrowUp") go(at < 0 ? -1 : at - 1);
    else if (event.key === "Home") go(0);
    else if (event.key === "End") go(-1);
    else if (event.key === "Tab") go(at + (event.shiftKey ? -1 : 1));
  };

  return (
    <div
      ref={root}
      className="kin-lift-layer"
      onKeyDown={onKeyDown}
      onClickCapture={(event) => {
        if (armed.current) return;
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <div className="kin-lift-scrim" onClick={(event) => event.stopPropagation()} />
      <div
        aria-hidden="true"
        className="kin-lift-row kin-chat-item flex items-start gap-3 rounded-[14px] px-2.5 py-2"
        style={{ top: place.top, left: place.left, width: place.width, minHeight: LIFT_HEIGHT }}
      >
        <SheetRowBody chat={chat} live={live} selected={selected} soleMain={soleMain} />
      </div>
      <Menu items={items} x={place.left} y={place.top + LIFT_HEIGHT + GAP} onClose={onClose} />
    </div>
  );
}
