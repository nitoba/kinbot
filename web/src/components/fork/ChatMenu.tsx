// fork: what a chat's long-press / right-click menu does, shared by the desktop column (ChatList) and the phone's bottom
// sheet (ChatSwitcher): rename, pin, archive, reopen and delete, with the delete confirmation. A chat is renamed in place,
// on its own row, so the hook hands the rows the `renaming` id and the callbacks; the menu and the dialog it opens are
// `overlays`, drawn wherever the caller puts them.
import { useState, type ReactNode } from "react";
import { Archive, ArchiveRestore, Pencil, Pin, PinOff, Trash2 } from "lucide-react";
import { toast } from "../../store";
import { archiveChat, deleteChat, pinChat, renameChat } from "../../lib/fork/chatActions";
import type { ChatRow } from "../../lib/fork/chats";
import type { Bot } from "../../lib/types";
import { Menu, Modal, Pill, type MenuItem, type MenuPoint } from "../ui";
import { Spinner } from "./Shimmer";

/** Runs a chat action and tells the user, without a crash, when T3 refuses it. */
function run(action: () => Promise<unknown>, failure: string) {
  void action().catch(() => toast(failure));
}

export function chatMenuItems(bot: Bot, chat: ChatRow, on: { rename: () => void; remove: () => void }): MenuItem[] {
  if (chat.main) return [];
  if (chat.archived)
    return [
      {
        label: "Reopen",
        icon: <ArchiveRestore size={14} />,
        onSelect: () => run(() => archiveChat(bot, chat.threadId, false), "Couldn't reopen the chat."),
      },
      "divider",
      { label: "Delete…", icon: <Trash2 size={14} />, danger: true, onSelect: on.remove },
    ];
  return [
    { label: "Rename", icon: <Pencil size={14} />, onSelect: on.rename },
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
}

export function useChatMenu(bot: Bot): {
  /** For ChatItems: open the menu, and which chat is being renamed. */
  rows: {
    onMenu: (point: MenuPoint, chat: ChatRow) => void;
    renaming: string | null;
    onRename: (chat: ChatRow, title: string) => void;
  };
  /** The menu and the delete confirmation, when one is up. */
  overlays: ReactNode;
} {
  const [menu, setMenu] = useState<{ chat: ChatRow; x: number; y: number } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<ChatRow | null>(null);
  const items = menu
    ? chatMenuItems(bot, menu.chat, {
        rename: () => setRenaming(menu.chat.threadId),
        remove: () => setDeleting(menu.chat),
      })
    : [];
  return {
    rows: {
      onMenu: (point, chat) => {
        point.preventDefault();
        setMenu({ chat, x: point.clientX, y: point.clientY });
      },
      renaming,
      onRename: (chat, title) => {
        setRenaming(null);
        if (title && title !== chat.title) run(() => renameChat(chat.threadId, title), "Couldn't rename the chat.");
      },
    },
    overlays: (
      <>
        {menu && items.length > 0 && <Menu items={items} x={menu.x} y={menu.y} onClose={() => setMenu(null)} />}
        {deleting && (
          <DeleteChat
            chat={deleting}
            onClose={() => setDeleting(null)}
            onDelete={() => deleteChat(bot, deleting.threadId)}
          />
        )}
      </>
    ),
  };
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
