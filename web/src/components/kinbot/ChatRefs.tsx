// The @conversation chip. In the composer it sits above the text in the bot's colour, with a remove button; in
// the transcript the sent message draws the same chip from its `<chat-reference>` block (lib/kinbot/chatRefs.ts).
import { clsx } from "clsx";
import { MessageSquareIcon, XIcon } from "../../icons";
import { botTokens } from "../../lib/kinbot/botTokens";
import { chatRefStatus, REF_PROBLEM, type ChatRef } from "../../lib/kinbot/chatRefs";
import type { Bot } from "../../lib/types";
import { selectThread, useApp } from "../../store";
import { t } from "../../lib/i18n";

function useRefStatus(threadId: string) {
  const live = useApp((state) => state.threads[threadId]);
  const archived = useApp((state) => state.archivedThreads[threadId]);
  return chatRefStatus(threadId, live ? { [threadId]: live } : {}, archived ? { [threadId]: archived } : {});
}

const CHIP = "inline-flex max-w-full items-center gap-1.5 rounded-md px-2 py-0.5 text-[11.5px] font-medium";

/** One chip in the composer. An archived or deleted target says so on the chip and blocks the send. */
function DraftChip({ chat, onRemove }: { chat: ChatRef; onRemove: (threadId: string) => void }) {
  const status = useRefStatus(chat.threadId);
  const broken = status === "ok" ? null : REF_PROBLEM[status];
  return (
    <span
      data-chat-ref={chat.threadId}
      data-status={status}
      className={clsx(CHIP, broken ? "bg-danger-bg text-danger-text" : "bg-bot-bg text-bot-text")}
      title={broken ?? chat.title}
    >
      <span className="min-w-0 truncate">@{chat.title}</span>
      {broken && (
        <span role="alert" className="shrink-0 font-normal">
          · {status === "archived" ? t("words.archivedOne") : t("words.deleted")}
        </span>
      )}
      <button
        type="button"
        aria-label={t("words.removeTitled", { title: chat.title })}
        onClick={() => onRemove(chat.threadId)}
        className="-mr-1 grid size-4 shrink-0 place-items-center rounded hover:bg-hover"
      >
        <XIcon size={12} aria-hidden="true" />
      </button>
    </span>
  );
}

export function ComposerChatRefs({
  bot,
  refs,
  onRemove,
}: {
  bot: Bot;
  refs: readonly ChatRef[];
  onRemove: (threadId: string) => void;
}) {
  if (refs.length === 0) return null;
  return (
    <div
      style={botTokens(bot.color)}
      className="composer-chat-refs flex flex-wrap gap-1.5 px-3 pt-3"
      aria-label={t("refs.label")}
    >
      {refs.map((chat) => (
        <DraftChip key={chat.threadId} chat={chat} onRemove={onRemove} />
      ))}
    </div>
  );
}

/** The chips of a sent message. A conversation that is still there opens on click. */
export function MessageChatRefs({ bot, refs }: { bot: Bot; refs: readonly ChatRef[] }) {
  const threads = useApp((state) => state.threads);
  if (refs.length === 0) return null;
  return (
    <div style={botTokens(bot.color)} className="mb-1 flex max-w-full flex-wrap justify-end gap-1.5">
      {refs.map((chat) =>
        threads[chat.threadId] ? (
          <button
            key={chat.threadId}
            type="button"
            data-chat-ref={chat.threadId}
            title={t("words.openNamed", { title: chat.title })}
            onClick={() => selectThread(bot, chat.threadId)}
            className={clsx(CHIP, "bg-bot-bg text-bot-text hover:underline")}
          >
            <span className="min-w-0 truncate">@{chat.title}</span>
          </button>
        ) : (
          <span key={chat.threadId} data-chat-ref={chat.threadId} className={clsx(CHIP, "bg-bot-bg text-bot-text")}>
            <span className="min-w-0 truncate">@{chat.title}</span>
          </span>
        ),
      )}
    </div>
  );
}

/** The "Conversations" part of the @ menu, after the bots. `offset` is where its first option sits in the menu's order. */
export function ConversationOptions({
  chats,
  offset,
  activeIndex,
  id,
  onPick,
  onHover,
}: {
  chats: readonly ChatRef[];
  offset: number;
  activeIndex: number;
  id?: string;
  onPick: (chat: ChatRef) => void;
  onHover?: (index: number) => void;
}) {
  if (chats.length === 0) return null;
  return (
    <div role="group" aria-label={t("words.conversations")}>
      <div className="px-2.5 pb-0.5 pt-1.5 text-[11px] font-medium uppercase tracking-wide text-faint select-none">
        {t("words.conversations")}
      </div>
      {chats.map((chat, i) => {
        const index = offset + i;
        return (
          <div
            key={chat.threadId}
            id={id ? `${id}-opt-${index}` : undefined}
            role="option"
            aria-selected={index === activeIndex}
            aria-label={t("refs.conversationNamed", { title: chat.title })}
            data-conversation={chat.threadId}
            onMouseEnter={() => onHover?.(index)}
            onMouseDown={(e) => {
              e.preventDefault();
              onPick(chat);
            }}
            className={clsx(
              "flex min-h-9 [@media(pointer:coarse)]:min-h-11 cursor-pointer select-none items-center gap-2.5 rounded-lg px-2.5 text-[13px]",
              index === activeIndex && "bg-hover",
            )}
          >
            <MessageSquareIcon size={16} className="shrink-0 text-muted" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate font-medium">{chat.title}</span>
          </div>
        );
      })}
    </div>
  );
}
