// fork: the preview beside the All chats list ("Preview Panel" in docs/design): the chat's last messages, and the two
// things to do with it. It reads the thread like the chat does (a bounded subscription), so a reply shows as it lands.
import { Archive, ArchiveRestore, Trash2, X } from "lucide-react";
import { useEffect, useMemo } from "react";
import { previewMessages, type AllChatRow } from "../../lib/fork/allChats";
import { botTokens } from "../../lib/fork/botTokens";
import { roomThreadsOf } from "../../lib/fork/chatSearch";
import type { Bot } from "../../lib/types";
import { useApp, watchThread } from "../../store";
import { Avatar } from "../Avatar";
import { Pill } from "../ui";
import { Skeleton } from "./Shimmer";
import { StatusFace } from "./StatusFace";
import { faceStatusOf } from "../../lib/fork/faceBadge";

export function ChatPreview({
  row,
  bot,
  offline,
  onClose,
  onOpen,
  onArchive,
  onReopen,
  onDelete,
}: {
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
  const more = data?.hasMoreHistory ? "more than " : "";
  const started = row.createdAt
    ? ` · started ${new Date(row.createdAt).toLocaleDateString([], { month: "short", day: "numeric" })}`
    : "";
  return (
    <aside
      aria-label={`Preview of ${row.title}`}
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
            {loaded && total > 0 ? ` · ${more}${total} ${total === 1 && !more ? "message" : "messages"}` : ""}
            {row.archived ? " · archived" : started}
          </p>
        </div>
        <button
          type="button"
          aria-label="Close preview"
          onClick={onClose}
          className="grid size-7 place-items-center rounded-md text-muted hover:bg-hover"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </header>
      <div
        key={row.threadId}
        className="kin-swap scroll-thin flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-4 py-3"
        aria-live="polite"
      >
        {!loaded && !messages.length && (
          <div className="shimmer-container flex flex-col gap-3" role="status" aria-label="Loading messages">
            <Skeleton width="70%" height={36} radius={14} className="self-end" />
            <Skeleton width="85%" height={56} radius={12} />
          </div>
        )}
        {loaded && !messages.length && <p className="text-[13px] text-muted">No messages yet.</p>}
        {data?.hasMoreHistory && total > messages.length && (
          <p className="text-[11.5px] text-text-subtle">Earlier messages are in the chat.</p>
        )}
        {messages.map((message) =>
          message.role === "user" ? (
            <div key={message.id} className="flex justify-end">
              <p className="max-w-[300px] rounded-2xl rounded-br-[5px] bg-fill-2 px-3 py-2 text-[13px] break-words whitespace-pre-wrap text-fg">
                {message.text}
              </p>
            </div>
          ) : (
            <div key={message.id} className="flex gap-2.5">
              <Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={24} />
              <div className="min-w-0 flex-1">
                <p className="font-display text-[12.5px] font-semibold text-bot-text">{bot.name}</p>
                <p className="line-clamp-[12] text-[13px] break-words whitespace-pre-wrap text-fg">{message.text}</p>
              </div>
            </div>
          ),
        )}
      </div>
      <footer className="flex items-center gap-2 border-t border-line px-4 py-3">
        {row.archived ? (
          <Pill variant="ghost" onClick={onDelete} disabled={offline} className="min-h-9">
            <Trash2 size={14} aria-hidden="true" /> Delete
          </Pill>
        ) : (
          !row.main && (
            <Pill variant="ghost" onClick={onArchive} disabled={offline} className="min-h-9">
              <Archive size={14} aria-hidden="true" /> Archive
            </Pill>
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
            <ArchiveRestore size={14} aria-hidden="true" /> Reopen
          </button>
        ) : (
          <button
            type="button"
            onClick={onOpen}
            className="flex h-9 items-center rounded-lg bg-bot px-3.5 text-[13px] font-semibold text-on-bot"
          >
            Open chat
          </button>
        )}
      </footer>
    </aside>
  );
}
