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
  MessageSquareDotIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  TrashIcon,
} from "../../icons";
import { toast } from "../../store";
import { chatHasNews, chatUnread, setUnread } from "../../lib/kinbot/unread";
import { archiveChat, deleteChat, deleteOpenChat, pinChat, renameChat } from "../../lib/kinbot/chatActions";
import { chatLink } from "../../lib/kinbot/chatRefs";
import type { ChatRow } from "../../lib/kinbot/chats";
import type { Bot } from "../../lib/types";
import { Menu, type MenuItem, type MenuPoint } from "../ui";
import { DeleteChatsDialog } from "./DeleteChats";
import { t } from "../../lib/i18n";

/** Runs a chat action and tells the user, without a crash, when T3 refuses it. */
function run(action: () => Promise<unknown>, failure: string) {
  void action().catch(() => toast(failure));
}

/** Puts a chat's link on the clipboard, in the form a chat reference carries. Says so, or says why not. */
export async function copyChatLink(threadId: string) {
  try {
    await navigator.clipboard.writeText(chatLink(threadId));
    toast(t("words.linkCopied"));
  } catch {
    toast(t("words.couldntCopyLink"));
  }
}

type MenuHandlers = {
  rename: () => void;
  remove: () => void;
  /** The phone's menu: archive through the sheet (which offers Undo), and copy the link. */
  sheet?: { archive: () => void };
};

export function chatMenuItems(bot: Bot, chat: ChatRow, on: MenuHandlers): MenuItem[] {
  const sheet = on.sheet;
  const unread = chatUnread(chat.threadId);
  const read: MenuItem = {
    label: unread ? t("words.markRead") : t("words.markUnread"),
    icon: unread ? <CheckCheckIcon size={14} /> : <MessageSquareDotIcon size={14} />,
    // U is the desktop's key.
    ...(sheet || unread ? {} : { detail: t("unread.key") }),
    disabled: !unread && !chatHasNews(chat.threadId),
    onSelect: () => void setUnread({ chat: chat.threadId }, !unread),
  };
  if (chat.main) return [read];
  const copy: MenuItem = {
    label: t("words.copyLink"),
    icon: <LinkIcon size={14} />,
    onSelect: () => void copyChatLink(chat.threadId),
  };
  if (chat.archived)
    return [
      {
        label: t("words.reopen"),
        icon: <ArchiveRestoreIcon size={14} />,
        onSelect: () => run(() => archiveChat(bot, chat.threadId, false), t("chatMenu.reopenFailed")),
      },
      ...(sheet ? [copy] : []),
      "divider",
      { label: t("words.deleteMore"), icon: <TrashIcon size={14} />, danger: true, onSelect: on.remove },
    ];
  return [
    {
      label: t("words.rename"),
      icon: <PencilIcon size={14} />,
      // F2 is the desktop's key: the phone's sheet has no keyboard to name it.
      ...(sheet ? {} : { detail: t("chatName.key") }),
      onSelect: on.rename,
    },
    {
      label: chat.pinned ? t("words.unpin") : t("words.pinTop"),
      icon: chat.pinned ? <PinOffIcon size={14} /> : <PinIcon size={14} />,
      onSelect: () => run(() => pinChat(chat.threadId, !chat.pinned), t("chatMenu.pinFailed")),
    },
    ...(sheet ? [copy] : []),
    read,
    "divider",
    {
      label: t("words.archive"),
      icon: <ArchiveIcon size={14} />,
      onSelect:
        sheet?.archive ?? (() => run(() => archiveChat(bot, chat.threadId, true), t("words.archiveChatFailed"))),
    },
    ...(sheet
      ? [
          {
            label: t("words.deleteMore"),
            icon: <TrashIcon size={14} />,
            danger: true,
            onSelect: on.remove,
          } satisfies MenuItem,
        ]
      : []),
  ];
}

/** What the phone sheet gives the menu: its Undo-offering archive. */
export type SheetMenuOptions = { archive: (chat: ChatRow) => void };

export function useChatMenu(bot: Bot, sheet?: SheetMenuOptions) {
  const [menu, setMenu] = useState<{ chat: ChatRow; x: number; y: number } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<ChatRow | null>(null);
  const items = menu
    ? chatMenuItems(bot, menu.chat, {
        rename: () => setRenaming(menu.chat.threadId),
        remove: () => setDeleting(menu.chat),
        sheet: sheet && { archive: () => sheet.archive(menu.chat) },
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
      /** F2 on a row. */
      onStartRename: (chat: ChatRow) => setRenaming(chat.threadId),
      onRename: (chat: ChatRow, title: string) => {
        setRenaming(null);
        if (title && title !== chat.title) run(() => renameChat(chat.threadId, title), t("chatMenu.renameFailed"));
      },
    },
    /** The sheet draws the open menu itself (lifted over its row); null while none is open or for the column. */
    lifted: sheet && menu && items.length > 0 ? { chat: menu.chat, items, close } : null,
    /** Starts renaming a chat in its row (the swipe's Rename). */
    startRename: (chat: ChatRow) => setRenaming(chat.threadId),
    /** Pins the chat, or unpins it (the swipe's Pin). */
    pin: (chat: ChatRow) => run(() => pinChat(chat.threadId, !chat.pinned), t("chatMenu.pinFailed")),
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
