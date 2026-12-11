// The preview beside the All chats list ("Preview Panel" in docs/design): the chat's last messages, and the two
// things to do with it. It reads the thread like the chat does (a bounded subscription), so a reply shows as it lands.
import { ArchiveIcon, ArchiveRestoreIcon, ArrowUpRightIcon, HandIcon, TrashIcon, XIcon } from "../../icons";
import { useEffect, useMemo } from "react";
import { previewMessages, type AllChatRow } from "../../lib/kinbot/allChats";
import { botTokens } from "../../lib/kinbot/botTokens";
import { roomThreadsOf } from "../../lib/kinbot/chatSearch";
import type { Bot } from "../../lib/types";
import { useApp, watchThread } from "../../store";
import { Avatar } from "../Avatar";
import { Highlight } from "./Highlight";
import { Skeleton } from "./Shimmer";
import { StatusFace } from "./StatusFace";
import { faceStatusOf } from "../../lib/kinbot/faceBadge";
import { fmt, t } from "../../lib/i18n";

export function ChatPreview({
  row,
  bot,
  offline,
  onClose,
  onOpen,
  onArchive,
  onReopen,
  onDelete,
  query = null,
}: {
  /** What the list was searched for: lit in the messages, and the way in says "Open at match". */
  query?: string | null;
  row: AllChatRow;
  bot: Bot;
  offline: boolean;
  onClose: () => void;
  onOpen: () => void;
  onArchive: () => void;
  onReopen: () => void;
  onDelete: () => void;
}) {
  const data = useApp((state) => state.threadData[row.threadId]);
  useEffect(() => watchThread(row.threadId), [row.threadId]);
  const room = useApp((state) => roomThreadsOf(state.rooms).has(row.threadId));
  const { messages, total } = useMemo(() => previewMessages(data?.items ?? {}, 6, room), [data?.items, room]);
  const loaded = !!data?.loaded;
  const started = row.createdAt
    ? ` · ${t("fmt.started", { date: fmt.date(new Date(row.createdAt), "monthDay") })}`
    : "";
  return (
    <aside
      aria-label={t("chatPreview.label", { title: row.title })}
      style={botTokens(bot.color)}
      className="flex min-h-0 w-[400px] shrink-0 flex-col border-l border-line bg-chat"
    >
      <header className="flex items-center gap-3 px-4 py-3.5">
        <StatusFace
          bot={bot}
          status={row.archived ? "idle" : faceStatusOf(row.state)}
          size={36}
          threadId={row.threadId}
          badgeSilent
        />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[14.5px] font-semibold text-fg">{row.title}</h2>
          <p className="truncate text-[12px] text-muted">
            <span className="font-display font-semibold text-bot-text">{row.botName}</span>
            {loaded && total > 0
              ? ` · ${t(data?.hasMoreHistory ? "fmt.messagesMore" : "fmt.messages", { count: total })}`
              : ""}
            {row.archived ? ` · ${t("fmt.archived")}` : started}
          </p>
        </div>
        <button
          type="button"
          aria-label={t("chatPreview.close")}
          onClick={onClose}
          className="grid size-7 place-items-center rounded-md text-muted hover:bg-hover"
        >
          <XIcon size={16} aria-hidden="true" />
        </button>
      </header>
      <div
        key={row.threadId}
        className="kin-swap scroll-thin flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-4 py-3"
        aria-live="polite"
      >
        {!loaded && !messages.length && (
          <div className="shimmer-container flex flex-col gap-3" role="status" aria-label={t("chatPreview.loading")}>
            <Skeleton width="70%" height={36} radius={14} className="self-end" />
            <Skeleton width="85%" height={56} radius={12} />
          </div>
        )}
        {loaded && !messages.length && <p className="text-[13px] text-muted">{t("chatPreview.empty")}</p>}
        {data?.hasMoreHistory && total > messages.length && (
          <p className="text-[11.5px] text-text-subtle">{t("chatPreview.earlier")}</p>
        )}
        {messages.map((message) =>
          message.role === "user" ? (
            <div key={message.id} className="flex flex-col items-end gap-1">
              {message.fromKey && (
                <p className="text-[11.5px] font-medium text-muted">
                  {t("roomMessage.fromKey", { name: message.fromKey })}
                </p>
              )}
              <p className="max-w-[300px] rounded-2xl rounded-br-[5px] bg-fill-2 px-3 py-2 text-[13px] break-words whitespace-pre-wrap text-fg">
                <Highlight text={message.text} query={query} />
              </p>
            </div>
          ) : (
            <div key={message.id} className="flex gap-2.5">
              <Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={24} />
              <div className="min-w-0 flex-1">
                <p className="font-display text-[12.5px] font-semibold text-bot-text">{bot.name}</p>
                <p className="line-clamp-[12] text-[13px] break-words whitespace-pre-wrap text-fg">
                  <Highlight text={message.text} query={query} />
                </p>
              </div>
            </div>
          ),
        )}
        {row.state === "approval" && (
          <p className="flex items-center gap-2 rounded-lg border border-warn/40 bg-warn-bg px-3 py-2 text-[12.5px] font-medium text-warn-text">
            <HandIcon size={13} aria-hidden="true" /> {t("chatPreview.approval")}
          </p>
        )}
      </div>
      <footer className="flex items-center gap-2 border-t border-line px-4 py-3">
        {row.archived ? (
          <button
            type="button"
            onClick={onDelete}
            disabled={offline}
            className="kin-state-btn flex h-9 items-center gap-1.5 rounded-lg border border-line-strong px-3 text-[13px] font-medium text-fg hover:bg-hover disabled:opacity-40"
          >
            <TrashIcon size={14} aria-hidden="true" /> {t("words.delete")}
          </button>
        ) : (
          !row.main && (
            <button
              type="button"
              onClick={onArchive}
              disabled={offline}
              className="kin-state-btn flex h-9 items-center gap-1.5 rounded-lg border border-line-strong px-3 text-[13px] font-medium text-fg hover:bg-hover disabled:opacity-40"
            >
              <ArchiveIcon size={14} aria-hidden="true" /> {t("words.archive")}
            </button>
          )
        )}
        <span className="flex-1" />
        {row.archived ? (
          <button
            type="button"
            onClick={onReopen}
            disabled={offline}
            className="flex h-9 items-center gap-1.5 rounded-lg bg-bot px-3.5 text-[13px] font-semibold text-on-bot disabled:opacity-50"
          >
            <ArchiveRestoreIcon size={14} aria-hidden="true" /> {t("words.reopen")}
          </button>
        ) : (
          <button
            type="button"
            onClick={onOpen}
            className="flex h-9 items-center gap-1.5 rounded-lg bg-bot px-3.5 text-[13px] font-semibold text-on-bot"
          >
            {query ? t("chatPreview.openMatch") : t("words.openChat")} <ArrowUpRightIcon size={14} aria-hidden="true" />
          </button>
        )}
      </footer>
    </aside>
  );
}
