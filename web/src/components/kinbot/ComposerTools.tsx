// The "@" and "/" buttons under the composer's input on a wide screen (frame 01 · Conversation). "@" types the @ that
// opens the bot and conversation menu; "/" lists the slash commands the composer already understands. /side and /goal
// go at the start of the draft; Start fresh (/clear) marks the next message as a fresh session, the way the + menu does,
// and keeps the draft. Nothing here is sent.
import { AtSignIcon, SlashIcon } from "../../icons";
import { useRef, useState } from "react";
import { Menu, type MenuItem } from "../ui";

export function ComposerTools({
  onAt,
  sideChat,
  onFresh,
  onPrefix,
  commands,
}: {
  onAt: () => void;
  /** Side chats are on for this conversation. */
  sideChat: boolean;
  /** Start fresh, when the conversation can and the next message does not already. */
  onFresh: (() => void) | null;
  /** Put a command at the start of the draft. */
  onPrefix: (prefix: string) => void;
  /** What the "/" lists, in place of the chat's commands (a room has its own). */
  commands?: MenuItem[];
}) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const items: MenuItem[] = commands ?? [
    ...(sideChat ? [{ label: "Side chat", detail: "/side", onSelect: () => onPrefix("/side ") }] : []),
    ...(onFresh ? [{ label: "Start fresh", detail: "/clear", onSelect: onFresh }] : []),
    { label: "Set a goal", detail: "/goal", onSelect: () => onPrefix("/goal ") },
  ];
  return (
    <>
      <button
        type="button"
        title="Mention a bot or a chat"
        aria-label="Mention a bot or a chat"
        onClick={onAt}
        className="kin-composer-tool grid size-9 shrink-0 place-items-center rounded-full text-muted hover:bg-hover hover:text-fg"
      >
        <AtSignIcon size={16} aria-hidden="true" />
      </button>
      {items.length > 0 && (
        <button
          ref={trigger}
          type="button"
          title="Commands"
          aria-label="Commands"
          aria-haspopup="menu"
          aria-expanded={!!menu}
          onClick={() => {
            const box = trigger.current?.getBoundingClientRect();
            if (box) setMenu(menu ? null : { x: box.left, y: Math.max(8, box.top - 8 - items.length * 52) });
          }}
          className="kin-composer-tool grid size-9 shrink-0 place-items-center rounded-full text-muted hover:bg-hover hover:text-fg"
        >
          <SlashIcon size={16} aria-hidden="true" />
        </button>
      )}
      {menu && <Menu items={items} x={menu.x} y={menu.y} onClose={() => setMenu(null)} />}
    </>
  );
}
