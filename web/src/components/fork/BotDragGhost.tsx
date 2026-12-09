// fork (#89): what follows the pointer while a bot is dragged between sections: its face and name on a small card in the
// bot's own colour. It lives in <body> (the sidebar's folds clip their rows) and ignores the pointer, so the section under
// it is the one that answers. The hook places it (`ghostRef`); it lifts in on arrival and not at all under reduced motion.
import { createPortal } from "react-dom";
import { botTokens } from "../../lib/fork/botTokens";
import type { Bot } from "../../lib/types";
import { ActivityAvatar } from "../ActivityAvatar";

export function BotDragGhost({
  bot,
  over,
  ghostRef,
}: {
  bot: Bot;
  over: boolean;
  ghostRef: (el: HTMLElement | null) => void;
}) {
  return createPortal(
    <div
      ref={ghostRef}
      aria-hidden="true"
      data-drag-ghost
      data-over={over || undefined}
      className="kin-drag-ghost"
      style={botTokens(bot.color)}
    >
      <div className="kin-drag-ghost-card">
        <ActivityAvatar
          threadId={bot.mainThreadId}
          status={null}
          shape={bot.shape}
          color={bot.color}
          material={bot.material}
          picture={bot.avatarImage}
          size={26}
        />
        <span className="font-display truncate text-[13.5px] font-semibold text-fg">{bot.name}</span>
      </div>
    </div>,
    document.body,
  );
}
