// The bot's chats (delivery 2, "01 · Conversation" in docs/design). A column beside the chat: the bot's face,
// name and live line with New chat and search (ChatListHeader), the chats grouped by Pinned / Today / This week /
// Earlier with what each is doing, the archived ones, and what the bot remembers about the user.
import { BrainIcon, ChevronRightIcon } from "../../icons";
import { selectThread, setDetailsOpen, useApp } from "../../store";
import { botTokens } from "../../lib/kinbot/botTokens";
import { memoryFooter, useMemoryCount } from "../../lib/kinbot/useMemoryCount";
import { useBotChats } from "../../lib/kinbot/useBotChats";
import { t } from "../../lib/i18n";
import type { Bot } from "../../lib/types";
import { ChatItems } from "./ChatItems";
import { ChatListHeader } from "./ChatListHeader";
import { useChatMenu } from "./ChatMenu";

export function ChatList({ bot }: { bot: Bot }) {
  const chats = useBotChats(bot);
  const menu = useChatMenu(bot);
  const remembered = useMemoryCount(bot.slug);

  return (
    <aside
      aria-label={t("switcher.botChats", { name: bot.name })}
      className="kin-chat-list flex h-full w-[288px] shrink-0 flex-col border-r border-line bg-chat"
      style={botTokens(bot.color)}
    >
      <ChatListHeader bot={bot} chats={chats} />
      <nav className="scroll-thin min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        <ChatItems bot={bot} chats={chats} onOpen={(threadId) => selectThread(bot, threadId)} {...menu.rows} />
      </nav>
      {remembered !== null && (
        <button
          type="button"
          onClick={() => {
            useApp.setState({ detailsTab: "memory" });
            setDetailsOpen(true);
          }}
          className="kin-chat-foot flex h-11 shrink-0 items-center gap-2 border-t border-line px-3 text-left text-[12.5px] text-muted hover:bg-hover hover:text-fg"
        >
          <BrainIcon size={14} aria-hidden="true" />
          <span key={remembered} className="kin-swap min-w-0 flex-1 truncate">
            {memoryFooter(remembered)}
          </span>
          <ChevronRightIcon size={14} aria-hidden="true" />
        </button>
      )}
      {menu.overlays}
    </aside>
  );
}
