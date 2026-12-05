// fork: the bot's chats (delivery 2, "01 · Conversation" in docs/design). A column beside the chat
// with New chat, the chats grouped by Pinned / Today / This week / Earlier, and the archived ones.
import { useEffect, useMemo, useState } from "react";
import { clsx } from "clsx";
import {
  Archive,
  ArchiveRestore,
  ChevronDown,
  ChevronRight,
  MessageSquare,
  Pencil,
  Pin,
  PinOff,
  SquarePen,
  Trash2,
} from "lucide-react";
import { loadArchivedThreads, selectThread, toast, useApp } from "../../store";
import { botChats, groupChats, type ChatRow } from "../../lib/fork/chats";
import { archiveChat, createChat, deleteChat, pinChat, renameChat } from "../../lib/fork/chatActions";
import { botTokens } from "../../lib/fork/botTokens";
import { timeAgo } from "../../lib/projects";
import type { Bot } from "../../lib/types";
import { HoldButton, Menu, Modal, Pill, type MenuItem, type MenuPoint } from "../ui";
import { Spinner } from "./Shimmer";

/** Runs a chat action and tells the user, without a crash, when T3 refuses it. */
function run(action: () => Promise<unknown>, failure: string) {
  void action().catch(() => toast(failure));
}

export function ChatList({ bot }: { bot: Bot }) {
  const threads = useApp((s) => s.threads);
  const archivedThreads = useApp((s) => s.archivedThreads);
  const selected = useApp((s) => s.selectedThreadId ?? bot.mainThreadId);
  const all = useMemo(() => ({ ...archivedThreads, ...threads }), [threads, archivedThreads]);
  const { main, open, archived } = useMemo(() => botChats(bot, all), [bot, all]);
  const groups = useMemo(() => groupChats(main, open), [main, open]);
  const [creating, setCreating] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [menu, setMenu] = useState<{ chat: ChatRow; x: number; y: number } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<ChatRow | null>(null);
  // Archived chats live outside the live shell: read them for the count (App remounts this per bot,
  // under the bot's ErrorBoundary key), and again when the list opens.
  useEffect(() => {
    void loadArchivedThreads();
  }, []);
  useEffect(() => {
    if (showArchived) void loadArchivedThreads();
  }, [showArchived]);

  const startChat = async () => {
    if (creating) return;
    setCreating(true);
    try {
      await createChat(bot);
    } catch (error) {
      toast(error instanceof Error ? error.message : "Couldn't start a new chat.");
    } finally {
      setCreating(false);
    }
  };
  const openMenu = (point: MenuPoint, chat: ChatRow) => {
    point.preventDefault();
    setMenu({ chat, x: point.clientX, y: point.clientY });
  };
  const menuItems = (chat: ChatRow): MenuItem[] =>
    chat.main
      ? []
      : chat.archived
        ? [
            {
              label: "Reopen",
              icon: <ArchiveRestore size={14} />,
              onSelect: () => run(() => archiveChat(bot, chat.threadId, false), "Couldn't reopen the chat."),
            },
            "divider",
            { label: "Delete…", icon: <Trash2 size={14} />, danger: true, onSelect: () => setDeleting(chat) },
          ]
        : [
            { label: "Rename", icon: <Pencil size={14} />, onSelect: () => setRenaming(chat.threadId) },
            {
              label: chat.pinned ? "Unpin" : "Pin to top",
              icon: chat.pinned ? <PinOff size={14} /> : <Pin size={14} />,
              onSelect: () => run(() => pinChat(chat.threadId, !chat.pinned), "Couldn't change the pin."),
            },
            "divider",
            {
              label: "Archive",
              icon: <Archive size={14} />,
              onSelect: () => run(() => archiveChat(bot, chat.threadId, true), "Couldn't archive the chat."),
            },
          ];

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
          onClick={() => void startChat()}
          disabled={creating || !bot.projectId}
          className="flex h-8 items-center gap-1.5 rounded-lg bg-[var(--bot)] px-3 text-[13px] font-semibold text-[var(--on-bot)] disabled:opacity-50"
        >
          {creating ? <Spinner size={13} /> : <SquarePen size={14} aria-hidden="true" />} New chat
        </button>
      </div>
      <nav className="scroll-thin min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {groups.map((group) => (
          <section key={group.id} aria-label={group.label}>
            <h3 className="px-2 pt-3 pb-1 text-[11.5px] font-semibold text-[var(--text-subtle)]">{group.label}</h3>
            <ul className="flex flex-col gap-0.5">
              {group.chats.map((chat) => (
                <li key={chat.threadId}>
                  <ChatItem
                    chat={chat}
                    selected={chat.threadId === selected}
                    renaming={renaming === chat.threadId}
                    onOpen={() => selectThread(bot, chat.threadId)}
                    onMenu={(point) => openMenu(point, chat)}
                    onRename={(title) => {
                      setRenaming(null);
                      if (title && title !== chat.title)
                        run(() => renameChat(chat.threadId, title), "Couldn't rename the chat.");
                    }}
                  />
                </li>
              ))}
            </ul>
          </section>
        ))}
        {open.length === 0 && (
          <p className="px-2 pt-4 text-[12.5px] leading-5 text-[var(--text-subtle)]">
            Start a new chat for each topic. {bot.name} remembers you in all of them.
          </p>
        )}
        {archived.length > 0 && (
          <section aria-label="Archived chats" className="mt-3 border-t border-line pt-2">
            <button
              type="button"
              aria-expanded={showArchived}
              onClick={() => setShowArchived(!showArchived)}
              className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-[12.5px] text-muted hover:bg-hover"
            >
              <Archive size={13} aria-hidden="true" /> <span className="flex-1 text-left">Archived</span>{" "}
              <span className="tabular text-[var(--text-subtle)]">{archived.length}</span>
              {showArchived ? (
                <ChevronDown size={13} aria-hidden="true" />
              ) : (
                <ChevronRight size={13} aria-hidden="true" />
              )}
            </button>
            {showArchived && (
              <ul className="mt-0.5 flex flex-col gap-0.5">
                {archived.map((chat) => (
                  <li key={chat.threadId}>
                    <ChatItem
                      chat={chat}
                      selected={chat.threadId === selected}
                      renaming={false}
                      onOpen={() => selectThread(bot, chat.threadId)}
                      onMenu={(point) => openMenu(point, chat)}
                      onRename={() => {}}
                    />
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </nav>
      {menu && menuItems(menu.chat).length > 0 && (
        <Menu items={menuItems(menu.chat)} x={menu.x} y={menu.y} onClose={() => setMenu(null)} />
      )}
      {deleting && (
        <DeleteChat
          chat={deleting}
          onClose={() => setDeleting(null)}
          onDelete={() => deleteChat(bot, deleting.threadId)}
        />
      )}
    </aside>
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
  onMenu: (point: MenuPoint) => void;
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
          className="min-w-0 flex-1 rounded-md border border-[var(--focus)] bg-chat px-2 py-1 text-[13.5px] text-fg outline-none"
        />
      </form>
    );
  return (
    <HoldButton
      type="button"
      onClick={onOpen}
      onMenu={onMenu}
      aria-current={selected ? "page" : undefined}
      className={clsx(
        "kin-chat-item flex w-full items-start gap-2.5 rounded-xl px-2 py-2 text-left",
        selected ? "bg-active" : "hover:bg-hover",
      )}
    >
      <span
        className={clsx(
          "mt-0.5 grid size-6 shrink-0 place-items-center rounded-md",
          selected ? "bg-[var(--bot-bg)] text-[var(--bot-text)]" : "bg-[var(--fill-1)] text-[var(--text-subtle)]",
        )}
      >
        <Icon size={13} aria-hidden="true" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span
            className={clsx(
              "min-w-0 flex-1 truncate text-[13.5px] font-medium",
              chat.archived ? "text-muted" : "text-fg",
            )}
          >
            {chat.title}
          </span>
          <span className="tabular shrink-0 text-[11px] text-[var(--text-subtle)]">{timeAgo(chat.at)}</span>
        </span>
        {chat.preview && <span className="block truncate text-[12.5px] text-[var(--text-subtle)]">{chat.preview}</span>}
      </span>
    </HoldButton>
  );
}

function DeleteChat({
  chat,
  onClose,
  onDelete,
}: {
  chat: ChatRow;
  onClose: () => void;
  onDelete: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirm = async () => {
    setBusy(true);
    try {
      await onDelete();
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn't delete the chat.");
      setBusy(false);
    }
  };
  return (
    <Modal title={`Delete “${chat.title}” forever?`} onClose={onClose} className="w-[min(440px,94vw)]">
      <div className="px-5 pb-5">
        <p className="text-[13.5px] leading-6 text-muted">
          The chat and its messages are deleted from T3 Code. What the bot saved to memory and to its Library stays.
          This can't be undone.
        </p>
        {error && (
          <p role="alert" className="mt-3 text-[13px] text-danger">
            {error}
          </p>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <Pill variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Pill>
          <Pill variant="danger" onClick={() => void confirm()} disabled={busy}>
            {busy && <Spinner />} Delete forever
          </Pill>
        </div>
      </div>
    </Modal>
  );
}
