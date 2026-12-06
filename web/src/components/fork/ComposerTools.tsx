// fork: the "@" and "/" buttons under the composer's input on a wide screen (frame 01 · Conversation). "@" types the @ that
// opens the bot and conversation menu; "/" lists the slash commands the composer already understands (/side, /clear,
// /goal) and puts the one you pick at the start of the draft. Nothing here is sent: it edits the text.
import { AtSign, Slash } from "lucide-react";
import { useRef, useState } from "react";
import { Menu, type MenuItem } from "../ui";

export type SlashCommand = { label: string; detail: string; text: string };

export function ComposerTools({
  onAt,
  commands,
  onCommand,
}: {
  onAt: () => void;
  commands: SlashCommand[];
  onCommand: (command: SlashCommand) => void;
}) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const items: MenuItem[] = commands.map((command) => ({
    label: command.label,
    detail: command.detail,
    onSelect: () => onCommand(command),
  }));
  return (
    <>
      <button
        type="button"
        title="Mention a bot or a chat"
        aria-label="Mention a bot or a chat"
        onClick={onAt}
        className="kin-composer-tool grid size-9 shrink-0 place-items-center rounded-full text-muted hover:bg-hover hover:text-fg"
      >
        <AtSign size={16} aria-hidden="true" />
      </button>
      {commands.length > 0 && (
        <button
          ref={trigger}
          type="button"
          title="Commands"
          aria-label="Commands"
          aria-haspopup="menu"
          aria-expanded={!!menu}
          onClick={() => {
            const box = trigger.current?.getBoundingClientRect();
            if (box) setMenu(menu ? null : { x: box.left, y: Math.max(8, box.top - 8 - commands.length * 52) });
          }}
          className="kin-composer-tool grid size-9 shrink-0 place-items-center rounded-full text-muted hover:bg-hover hover:text-fg"
        >
          <Slash size={16} aria-hidden="true" />
        </button>
      )}
      {menu && <Menu items={items} x={menu.x} y={menu.y} onClose={() => setMenu(null)} />}
    </>
  );
}
