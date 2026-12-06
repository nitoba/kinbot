// fork: the rows of a bot's chat list (grouped chats, the empty hint, the archived part), drawn once for the desktop
// column and the phone's bottom sheet. The column adds the long-press menu and renaming; the sheet only opens a chat.
import { clsx } from "clsx";
import { Archive, ChevronDown, ChevronRight, MessageSquare, Pin } from "lucide-react";
import type { ReactNode } from "react";
import type { BotChats } from "../../lib/fork/useBotChats";
import type { ChatRow } from "../../lib/fork/chats";
import { timeAgo } from "../../lib/projects";
import type { Bot } from "../../lib/types";
import { HoldButton, type MenuPoint } from "../ui";
import { enterOnce } from "../../lib/fork/enter";

export type ChatItemsProps = {
  bot: Bot;
  chats: BotChats;
  onOpen: (threadId: string) => void;
  /** Long-press / right-click on a chat. Without it, a chat only opens. */
  onMenu?: (point: MenuPoint, chat: ChatRow) => void;
  renaming?: string | null;
  onRename?: (chat: ChatRow, title: string) => void;
  /** What shows when the bot has only its main conversation. The column's one-line hint by default. */
  empty?: ReactNode;
};

export function ChatItems({ bot, chats, onOpen, onMenu, renaming = null, onRename, empty }: ChatItemsProps) {
  const { groups, open, archived, selected, showArchived, toggleArchived } = chats;
  const item = (chat: ChatRow, isRenaming: boolean) => (
    <li key={chat.threadId}>
      <ChatItem
        chat={chat}
        selected={chat.threadId === selected}
        renaming={isRenaming}
        onOpen={() => onOpen(chat.threadId)}
        onMenu={onMenu && ((point) => onMenu(point, chat))}
        onRename={(title) => onRename?.(chat, title)}
      />
    </li>
  );
  return (
    <>
      {groups.map((group) => (
        <section key={group.id} aria-label={group.label}>
          <h3 className="px-2 pt-3 pb-1 text-[11.5px] font-semibold text-text-subtle">{group.label}</h3>
          <ul className="flex flex-col gap-0.5">{group.chats.map((chat) => item(chat, renaming === chat.threadId))}</ul>
        </section>
      ))}
      {open.length === 0 &&
        (empty ?? (
          <p className="px-2 pt-4 text-[12.5px] leading-5 text-text-subtle">
            Start a new chat for each topic. {bot.name} remembers you in all of them.
          </p>
        ))}
      {archived.length > 0 && (
        <section aria-label="Archived chats" className="mt-3 border-t border-line pt-2">
          <button
            type="button"
            aria-expanded={showArchived}
            ref={enterOnce}
            onClick={toggleArchived}
            className="kin-chat-item flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-[12.5px] text-muted hover:bg-hover"
          >
            <Archive size={13} aria-hidden="true" /> <span className="flex-1 text-left">Archived</span>{" "}
            <span className="tabular text-text-subtle">{archived.length}</span>
            {showArchived ? (
              <ChevronDown size={13} aria-hidden="true" />
            ) : (
              <ChevronRight size={13} aria-hidden="true" />
            )}
          </button>
          {showArchived && (
            <ul className="mt-0.5 flex flex-col gap-0.5">{archived.map((chat) => item(chat, false))}</ul>
          )}
        </section>
      )}
    </>
  );
}

function ChatItem({
  chat,
  selected,
  renaming,
  onOpen,
  onMenu,
  onRename,
}: {
  chat: ChatRow;
  selected: boolean;
  renaming: boolean;
  onOpen: () => void;
  onMenu?: (point: MenuPoint) => void;
  onRename: (title: string) => void;
}) {
  const Icon = chat.main ? Pin : chat.archived ? Archive : MessageSquare;
  if (renaming)
    return (
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onRename(String(new FormData(event.currentTarget).get("title") ?? "").trim());
        }}
        className="flex items-center gap-2 rounded-xl bg-active px-2 py-1.5"
      >
        <input
          name="title"
          aria-label="Chat name"
          defaultValue={chat.title}
          autoFocus
          maxLength={120}
          onBlur={(event) => onRename(event.currentTarget.value.trim())}
          onKeyDown={(event) => {
            if (event.key === "Escape") onRename("");
          }}
          className="min-w-0 flex-1 rounded-md border border-focus bg-chat px-2 py-1 text-[13.5px] text-fg outline-none"
        />
      </form>
    );
  const className = clsx(
    "kin-chat-item flex w-full items-start gap-2.5 rounded-xl px-2 py-2 text-left",
    selected ? "bg-active" : "hover:bg-hover",
  );
  const body: ReactNode = (
    <>
      <span
        className={clsx(
          "kin-chat-icon mt-0.5 grid size-6 shrink-0 place-items-center rounded-md",
          selected ? "bg-bot-bg text-bot-text" : "bg-fill-1 text-text-subtle",
        )}
      >
        <Icon size={13} aria-hidden="true" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span
            className={clsx(
              "kin-chat-title min-w-0 flex-1 truncate text-[13.5px] font-medium",
              chat.archived ? "text-muted" : "text-fg",
            )}
          >
            {chat.title}
          </span>
          <span className="kin-chat-time tabular shrink-0 text-[11px] text-text-subtle">{timeAgo(chat.at)}</span>
        </span>
        {chat.preview && (
          <span className="kin-chat-preview block truncate text-[12.5px] text-text-subtle">{chat.preview}</span>
        )}
      </span>
    </>
  );
  const current = selected ? "page" : undefined;
  return onMenu ? (
    <HoldButton
      type="button"
      ref={enterOnce}
      onClick={onOpen}
      onMenu={onMenu}
      aria-current={current}
      className={className}
    >
      {body}
    </HoldButton>
  ) : (
    <button type="button" ref={enterOnce} onClick={onOpen} aria-current={current} className={className}>
      {body}
    </button>
  );
}
