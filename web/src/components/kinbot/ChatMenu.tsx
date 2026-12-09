// What a chat's long-press / right-click menu does, shared by the desktop column (ChatList) and the phone's bottom
// sheet (ChatSwitcher): rename, pin, archive, reopen and delete, with the delete confirmation. A chat is renamed in place,
// on its own row, so the hook hands the rows the `renaming` id and the callbacks; the menu and the dialog it opens are
// `overlays`, drawn wherever the caller puts them. The phone's menu (frame J41DrP) adds Copy link, Mark as read and Delete…
// for an open chat, and lifts the row it belongs to (SheetMenu), so it asks for `sheet`; the column's menu is unchanged.
import { useState, type ReactNode } from "react";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  CheckCheckIcon,
  LinkIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  TrashIcon,
} from "../../icons";
import { markThreadRead, toast } from "../../store";
import { archiveChat, deleteChat, deleteOpenChat, pinChat, renameChat } from "../../lib/kinbot/chatActions";
import { chatLink } from "../../lib/kinbot/chatRefs";
import type { ChatRow } from "../../lib/kinbot/chats";
import type { Bot } from "../../lib/types";
import { Menu, type MenuItem, type MenuPoint } from "../ui";
import { DeleteChatsDialog } from "./DeleteChats";

/** Runs a chat action and tells the user, without a crash, when T3 refuses it. */
function run(action: () => Promise<unknown>, failure: string) {
  void action().catch(() => toast(failure));
}

/** Puts a chat's link on the clipboard, in the form a chat reference carries. Says so, or says why not. */
export async function copyChatLink(threadId: string) {
  try {
    await navigator.clipboard.writeText(chatLink(threadId));
    toast("Link copied");
  } catch {
    toast("Couldn't copy the link.");
  }
}

type MenuHandlers = {
  rename: () => void;
  remove: () => void;
  /** The phone's menu: archive through the sheet (which offers Undo), copy the link, and whether there is news to read. */
  sheet?: { archive: () => void; unread: boolean };
};

export function chatMenuItems(bot: Bot, chat: ChatRow, on: MenuHandlers): MenuItem[] {
  if (chat.main) return [];
  const sheet = on.sheet;
  const copy: MenuItem = {
    label: "Copy link",
    icon: <LinkIcon size={14} />,
    onSelect: () => void copyChatLink(chat.threadId),
  };
  if (chat.archived)
    return [
      {
        label: "Reopen",
        icon: <ArchiveRestoreIcon size={14} />,
        onSelect: () => run(() => archiveChat(bot, chat.threadId, false), "Couldn't reopen the chat."),
      },
      ...(sheet ? [copy] : []),
      "divider",
      { label: "Delete…", icon: <TrashIcon size={14} />, danger: true, onSelect: on.remove },
    ];
  return [
    { label: "Rename", icon: <PencilIcon size={14} />, onSelect: on.rename },
    {
      label: chat.pinned ? "Unpin" : "Pin to top",
      icon: chat.pinned ? <PinOffIcon size={14} /> : <PinIcon size={14} />,
      onSelect: () => run(() => pinChat(chat.threadId, !chat.pinned), "Couldn't change the pin."),
    },
    ...(sheet
      ? [
          copy,
          {
            label: "Mark as read",
            icon: <CheckCheckIcon size={14} />,
            disabled: !sheet.unread,
            onSelect: () => run(() => markThreadRead(chat.threadId), "Couldn't mark the chat as read."),
          } satisfies MenuItem,
        ]
      : []),
    "divider",
    {
      label: "Archive",
      icon: <ArchiveIcon size={14} />,
      onSelect:
        sheet?.archive ?? (() => run(() => archiveChat(bot, chat.threadId, true), "Couldn't archive the chat.")),
    },
    ...(sheet
      ? [{ label: "Delete…", icon: <TrashIcon size={14} />, danger: true, onSelect: on.remove } satisfies MenuItem]
      : []),
  ];
}

/** What the phone sheet gives the menu: its Undo-offering archive, and which chats have something unread. */
export type SheetMenuOptions = { archive: (chat: ChatRow) => void; unread: (chat: ChatRow) => boolean };

export function useChatMenu(bot: Bot, sheet?: SheetMenuOptions) {
  const [menu, setMenu] = useState<{ chat: ChatRow; x: number; y: number } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<ChatRow | null>(null);
  const items = menu
    ? chatMenuItems(bot, menu.chat, {
        rename: () => setRenaming(menu.chat.threadId),
        remove: () => setDeleting(menu.chat),
        sheet: sheet && { archive: () => sheet.archive(menu.chat), unread: sheet.unread(menu.chat) },
      })
    : [];
  const close = () => setMenu(null);
  return {
    /** For ChatItems: open the menu, and which chat is being renamed. */
    rows: {
      onMenu: (point: MenuPoint, chat: ChatRow) => {
        point.preventDefault();
        setMenu({ chat, x: point.clientX, y: point.clientY });
      },
      renaming,
      onRename: (chat: ChatRow, title: string) => {
        setRenaming(null);
        if (title && title !== chat.title) run(() => renameChat(chat.threadId, title), "Couldn't rename the chat.");
      },
    },
    /** The sheet draws the open menu itself (lifted over its row); null while none is open or for the column. */
    lifted: sheet && menu && items.length > 0 ? { chat: menu.chat, items, close } : null,
    /** Starts renaming a chat in its row (the swipe's Rename). */
    startRename: (chat: ChatRow) => setRenaming(chat.threadId),
    /** Pins the chat, or unpins it (the swipe's Pin). */
    pin: (chat: ChatRow) => run(() => pinChat(chat.threadId, !chat.pinned), "Couldn't change the pin."),
    /** The menu and the delete confirmation, when one is up. */
    overlays: (
      <>
        {!sheet && menu && items.length > 0 && <Menu items={items} x={menu.x} y={menu.y} onClose={close} />}
        {deleting && (
          <DeleteChatsDialog
            titles={[deleting.title]}
            botName={bot.name}
            onClose={() => setDeleting(null)}
            onDelete={() =>
              deleting.archived ? deleteChat(bot, deleting.threadId) : deleteOpenChat(bot, deleting.threadId)
            }
          />
        )}
      </>
    ) as ReactNode,
  };
}
