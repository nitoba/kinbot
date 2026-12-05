// fork: the bot's chats (delivery 2, "01 · Conversation" in docs/design). A column beside the chat
// with New chat, the chats grouped by Pinned / Today / This week / Earlier, and the archived ones.
import { SquarePen } from "lucide-react";
import { selectThread } from "../../store";
import { botTokens } from "../../lib/fork/botTokens";
import { useBotChats } from "../../lib/fork/useBotChats";
import type { Bot } from "../../lib/types";
import { ChatItems } from "./ChatItems";
import { useChatMenu } from "./ChatMenu";
import { Spinner } from "./Shimmer";

export function ChatList({ bot }: { bot: Bot }) {
  const chats = useBotChats(bot);
  const menu = useChatMenu(bot);

  return (
    <aside
      aria-label={`${bot.name}'s chats`}
      className="kin-chat-list flex h-full w-[264px] shrink-0 flex-col border-r border-line bg-sidebar"
      style={botTokens(bot.color)}
    >
      <div className="flex items-center gap-2 px-3 pt-3 pb-2">
        <h2 className="font-display min-w-0 flex-1 truncate text-[15px] font-semibold text-fg">Chats</h2>
        <button
          type="button"
          onClick={() => void chats.startChat()}
          disabled={chats.creating || !chats.canCreate}
          className="flex h-8 items-center gap-1.5 rounded-lg bg-[var(--bot)] px-3 text-[13px] font-semibold text-[var(--on-bot)] disabled:opacity-50"
        >
          {chats.creating ? <Spinner size={13} /> : <SquarePen size={14} aria-hidden="true" />} New chat
        </button>
      </div>
      <nav className="scroll-thin min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        <ChatItems bot={bot} chats={chats} onOpen={(threadId) => selectThread(bot, threadId)} {...menu.rows} />
      </nav>
      {menu.overlays}
    </aside>
  );
}
