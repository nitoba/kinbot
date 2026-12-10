// One chat on the phone's bottom sheet (frames c4wEW, Icvcj, y2dtcJ of "02 · Switch chat"): an icon for what the chat is
// about, its title and last words, and the clock time at the right. A swipe to the left lays the row over Pin, Rename and
// Archive; a long press lifts it for the full menu (SheetMenu). Both have a way that needs no touch: the arrow keys open the
// actions, the menu key opens the menu, and a screen reader finds an "Actions" button after each row.
import { clsx } from "clsx";
import {
  ArchiveIcon,
  CakeIcon,
  CloudIcon,
  FileTextIcon,
  GiftIcon,
  GitPullRequestIcon,
  HammerIcon,
  HomeIcon,
  KeyRoundIcon,
  MessageSquareIcon,
  MonitorIcon,
  PackageIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  ServerIcon,
  type IconComponent,
} from "../../icons";
import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { chatIconKey, sheetTime, type ChatIconKey } from "../../lib/kinbot/chatSheet";
import { ACTIONS_WIDTH } from "../../lib/kinbot/chatSwipe";
import { enterOnce } from "../../lib/kinbot/enter";
import type { ChatRow } from "../../lib/kinbot/chats";
import type { ChatLive } from "../../lib/kinbot/chatStatus";
import { HoldButton, type MenuPoint } from "../ui";
import { ChatSub } from "./ChatItems";
import { useRowSwipe } from "./useRowSwipe";
import { t } from "../../lib/i18n";

const ICONS: Record<ChatIconKey, IconComponent> = {
  server: ServerIcon,
  monitor: MonitorIcon,
  cloud: CloudIcon,
  hammer: HammerIcon,
  gift: GiftIcon,
  key: KeyRoundIcon,
  git: GitPullRequestIcon,
  package: PackageIcon,
  file: FileTextIcon,
  cake: CakeIcon,
  home: HomeIcon,
  pin: PinIcon,
  archive: ArchiveIcon,
  chat: MessageSquareIcon,
};

/** The inside of a row, drawn the same for the list and for the row a menu lifts. `title` replaces the name while renaming. */
export function SheetRowBody({
  chat,
  live,
  selected,
  soleMain = false,
  title,
}: {
  chat: ChatRow;
  live: ChatLive | undefined;
  selected: boolean;
  soleMain?: boolean;
  title?: ReactNode;
}) {
  const Icon = ICONS[chatIconKey(chat, soleMain)];
  const working = live?.kind === "working" && !chat.archived;
  return (
    <>
      <span
        className={clsx(
          "kin-chat-icon grid shrink-0 place-items-center",
          selected ? "bg-bot-bg text-bot-text" : "bg-fill-1 text-text-subtle",
        )}
      >
        <Icon size={18} aria-hidden="true" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          {title ?? (
            <span
              className={clsx(
                "kin-chat-title min-w-0 flex-1 truncate font-semibold",
                chat.archived || working ? "text-muted" : "text-fg",
              )}
            >
              {chat.title}
            </span>
          )}
          {!working && !title && (
            <span className="kin-chat-time tabular shrink-0 text-text-subtle">{sheetTime(chat.at)}</span>
          )}
        </span>
        <ChatSub chat={chat} live={live} selected={selected} />
      </span>
    </>
  );
}

/** Where a menu opened from a button (no touch point) is anchored: the row's left edge. */
const center = (element: HTMLElement | null): MenuPoint => {
  const box = element?.getBoundingClientRect();
  return { clientX: (box?.left ?? 0) + 16, clientY: box?.top ?? 0, preventDefault() {} };
};

export function SheetChatRow({
  chat,
  live,
  selected,
  soleMain,
  renaming,
  open,
  onOpen,
  onMenu,
  onRename,
  onSwipeOpen,
  onSwipeClose,
  onPin,
  onStartRename,
  onArchive,
}: {
  chat: ChatRow;
  live: ChatLive | undefined;
  selected: boolean;
  soleMain: boolean;
  renaming: boolean;
  /** The swipe actions are showing. */
  open: boolean;
  onOpen: () => void;
  onMenu: (point: MenuPoint) => void;
  onRename: (title: string) => void;
  onSwipeOpen: () => void;
  onSwipeClose: () => void;
  onPin: () => void;
  onStartRename: () => void;
  onArchive: () => void;
}) {
  // Main has no menu and no actions: it can't be renamed, archived or deleted. An archived chat's menu has Reopen.
  const swipeable = !chat.main && !chat.archived && !renaming;
  const swipe = useRowSwipe({
    enabled: swipeable,
    open,
    onOpen: onSwipeOpen,
    onClose: onSwipeClose,
    onFull: onArchive,
  });
  const actions = useRef<HTMLDivElement>(null);
  const face = useRef<HTMLButtonElement>(null);

  if (renaming)
    return (
      <form
        ref={enterOnce}
        onSubmit={(event) => {
          event.preventDefault();
          onRename(String(new FormData(event.currentTarget).get("title") ?? "").trim());
        }}
        className="kin-chat-item kin-chat-renaming flex w-full items-start gap-3 rounded-[14px] bg-active px-2.5 py-2"
      >
        <SheetRowBody
          chat={chat}
          live={live}
          selected={selected}
          title={
            <input
              name="title"
              aria-label={t("words.chatName")}
              defaultValue={chat.title}
              autoFocus
              maxLength={120}
              enterKeyHint="done"
              autoComplete="off"
              spellCheck={false}
              onFocus={(event) => event.currentTarget.select()}
              onBlur={(event) => onRename(event.currentTarget.value.trim())}
              onKeyDown={(event) => {
                if (event.key === "Escape") onRename("");
              }}
              className="kin-rename-input min-w-0 flex-1 bg-chat font-semibold text-fg outline-none"
            />
          }
        />
      </form>
    );

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!swipeable) return;
    if (event.key === "ArrowLeft" && !open) {
      event.preventDefault();
      onSwipeOpen();
      // The actions have just become reachable: focus goes to the first, on the next frame, once they are shown.
      requestAnimationFrame(() => actions.current?.querySelector<HTMLElement>("button")?.focus());
    } else if (event.key === "ArrowRight" && open) {
      event.preventDefault();
      onSwipeClose();
      face.current?.focus();
    }
  };
  const act = (action: () => void) => () => {
    onSwipeClose();
    action();
  };

  return (
    <div
      className="kin-swipe relative overflow-hidden rounded-[14px]"
      data-chat-id={chat.threadId}
      data-open={open || undefined}
      data-dragging={swipe.dragging || undefined}
      onKeyDown={onKeyDown}
    >
      {swipeable && (
        <div
          ref={actions}
          role="group"
          aria-label={t("words.actionsFor", { title: chat.title })}
          className="kin-swipe-actions absolute inset-y-0 right-0 flex"
          style={{ width: ACTIONS_WIDTH }}
        >
          <button
            type="button"
            data-action="pin"
            onClick={act(onPin)}
            aria-label={`${chat.pinned ? t("words.unpin") : t("words.pin")} ${chat.title}`}
          >
            {chat.pinned ? <PinOffIcon size={18} aria-hidden="true" /> : <PinIcon size={18} aria-hidden="true" />}
            <span>{chat.pinned ? t("words.unpin") : t("words.pin")}</span>
          </button>
          <button
            type="button"
            data-action="rename"
            onClick={act(onStartRename)}
            aria-label={t("sheetRow.renameNamed", { title: chat.title })}
          >
            <PencilIcon size={18} aria-hidden="true" />
            <span>{t("words.rename")}</span>
          </button>
          <button
            type="button"
            data-action="archive"
            onClick={act(onArchive)}
            aria-label={t("sheetRow.archiveNamed", { title: chat.title })}
          >
            <ArchiveIcon size={18} aria-hidden="true" />
            <span>{t("words.archive")}</span>
          </button>
        </div>
      )}
      <div
        className="kin-swipe-face relative"
        style={{ transform: swipe.offset ? `translateX(${swipe.offset}px)` : undefined }}
        {...swipe.handlers}
      >
        <HoldButton
          ref={(node: HTMLButtonElement | null) => {
            face.current = node;
            enterOnce(node);
          }}
          type="button"
          onClick={() => (open ? onSwipeClose() : onOpen())}
          onMenu={onMenu}
          aria-current={selected ? "page" : undefined}
          aria-haspopup={chat.main ? undefined : "menu"}
          className={clsx(
            "kin-chat-item flex w-full items-start gap-3 rounded-[14px] px-2.5 py-2 text-left",
            selected ? "bg-active" : "bg-transparent hover:bg-hover",
          )}
        >
          <SheetRowBody chat={chat} live={live} selected={selected} soleMain={soleMain} />
        </HoldButton>
      </div>
      {!chat.main && (
        // For a screen reader's swipe-through list: the keyboard has the menu key and the arrows, and a touch has the long press.
        <button
          type="button"
          tabIndex={-1}
          className="sr-only"
          aria-label={t("sheetRow.more", { title: chat.title })}
          aria-haspopup="menu"
          onClick={() => onMenu(center(face.current))}
        />
      )}
    </div>
  );
}
