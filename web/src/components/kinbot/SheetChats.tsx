// The chats of one bot on the phone's bottom sheet (the part under the bot faces): the search and "New", the groups of
// chats, the Archived row pinned to the sheet's bottom, the Undo toast after an archive and the lifted long-press menu. The
// sheet remounts this per bot (`key`), so every bot starts with its own search, its own archived part and its own menu.
import {
  ArchiveIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  MessagesSquareIcon,
  SearchIcon,
  SquarePenIcon,
} from "../../icons";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "../../store";
import { archiveChat } from "../../lib/kinbot/chatActions";
import { hasOnlyMain, sheetGroups } from "../../lib/kinbot/chatSheet";
import type { ChatRow } from "../../lib/kinbot/chats";
import { useBotChats } from "../../lib/kinbot/useBotChats";
import type { Bot } from "../../lib/types";
import { useChatMenu } from "./ChatMenu";
import { SheetChatRow } from "./SheetChatRow";
import { SheetMenu } from "./SheetMenu";
import { SheetUndo } from "./SheetUndo";
import { Spinner } from "./Shimmer";
import { t } from "../../lib/i18n";

type Archived = { threadId: string; title: string };

/** Brings an archived chat back (Undo), or says it couldn't. */
async function restoreChat(bot: Bot, done: Archived) {
  try {
    await archiveChat(bot, done.threadId, false);
  } catch {
    toast(t("sheetChats.restoreFailed", { title: done.title }));
  }
}

export function SheetChats({
  bot,
  selectedHere,
  onOpen,
  onClose,
}: {
  bot: Bot;
  /** The chat that is open behind the sheet, when it is this bot's. */
  selectedHere: boolean;
  onOpen: (bot: Bot, threadId: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const chats = useBotChats(bot, query);
  const [swiped, setSwiped] = useState<string | null>(null);
  const [undo, setUndo] = useState<Archived | null>(null);
  const pending = useRef<Archived | null>(null);
  useEffect(() => {
    pending.current = undo;
  });

  const archive = (chat: ChatRow) => {
    setSwiped(null);
    void archiveChat(bot, chat.threadId, true).then(
      () => setUndo({ threadId: chat.threadId, title: chat.title }),
      () => toast(t("words.archiveChatFailed")),
    );
  };
  // Closing the sheet (or looking at another bot) doesn't take Undo away: it moves to the app's own toast.
  useEffect(
    () => () => {
      const done = pending.current;
      if (done)
        toast(t("words.titleArchived", { title: done.title }), {
          href: "#",
          label: t("words.undo"),
          open: () => void restoreChat(bot, done),
        });
    },
    [bot],
  );

  const menu = useChatMenu(bot, {
    archive,
    unread: (chat) => !!chats.lives[chat.threadId]?.unread,
  });

  // The search box is always there (frame AdBRU draws it over a bot's lone Main); "New" beside it only once the bot has chats.
  const searching = !!query.trim();
  const noMatch = searching && chats.noMatch;
  const groups = useMemo(() => sheetGroups(chats.groups, chats.lives), [chats.groups, chats.lives]);
  const soleMain = hasOnlyMain(groups);
  const selected = selectedHere ? chats.selected : null;

  // A row left open closes on a tap elsewhere, a scroll or Esc: one row's actions at a time.
  const list = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!swiped) return;
    const away = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest(".kin-swipe[data-open]")) setSwiped(null);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setSwiped(null);
      list.current?.querySelector<HTMLElement>(".kin-swipe[data-open] .kin-chat-item")?.focus();
    };
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("keydown", key, true);
    };
  }, [swiped]);

  // Opening the archived part shows what it holds: the list scrolls down to it.
  const archivedPart = useRef<HTMLElement>(null);
  useEffect(() => {
    if (chats.showArchived) archivedPart.current?.scrollIntoView?.({ block: "nearest" });
  }, [chats.showArchived]);

  const startChat = async () => {
    if (await chats.startChat()) onClose();
  };
  const newChat = (className: string, wide = false) => (
    <button
      type="button"
      onClick={() => void startChat()}
      disabled={chats.creating || !chats.canCreate}
      className={`${className} flex items-center justify-center gap-1.5 rounded-xl bg-bot px-4 text-on-bot disabled:opacity-50`}
    >
      {chats.creating ? <Spinner size={14} /> : <SquarePenIcon size={15} aria-hidden="true" />}
      {wide ? (
        t("words.newChat")
      ) : (
        <>
          {t("sheetChats.newShort")}
          <span className="sr-only"> {t("sheetChats.chatShort")}</span>
        </>
      )}
    </button>
  );

  const row = (chat: ChatRow) => (
    <li key={chat.threadId}>
      <SheetChatRow
        chat={chat}
        live={chats.lives[chat.threadId]}
        selected={chat.threadId === selected}
        soleMain={soleMain}
        renaming={menu.rows.renaming === chat.threadId}
        open={swiped === chat.threadId}
        onOpen={() => onOpen(bot, chat.threadId)}
        onMenu={(point) => {
          setSwiped(null);
          menu.rows.onMenu(point, chat);
        }}
        onRename={(title) => menu.rows.onRename(chat, title)}
        onSwipeOpen={() => setSwiped(chat.threadId)}
        onSwipeClose={() => setSwiped((was) => (was === chat.threadId ? null : was))}
        onPin={() => menu.pin(chat)}
        onStartRename={() => menu.startRename(chat)}
        onArchive={() => archive(chat)}
      />
    </li>
  );

  return (
    <>
      <div className="kin-sheet-find flex items-center gap-2.5 px-4 pb-3">
        <label className="kin-sheet-search flex h-11 min-w-0 flex-1 items-center gap-2 rounded-xl border border-line bg-fill-1 px-3 text-muted focus-within:border-bot">
          <SearchIcon size={16} aria-hidden="true" className="shrink-0" />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("sheetChats.searchNamed", { name: bot.name })}
            aria-label={t("sheetChats.searchNamedLabel", { name: bot.name })}
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="search"
            className="min-w-0 flex-1 bg-transparent text-[14px] text-fg outline-none placeholder:text-faint"
          />
        </label>
        {chats.chatCount > 0 && newChat("h-11 text-[14px] font-semibold")}
      </div>
      <nav
        ref={list}
        aria-label={t("words.chatsOf", { name: bot.name })}
        className="kin-sheet-list scroll-thin min-h-0 flex-1 overflow-y-auto px-3"
        onScroll={() => swiped && setSwiped(null)}
      >
        {/* Always here, filled when the words find nothing anywhere, so a screen reader hears it. */}
        <p role="status" className={noMatch ? "fade-up px-2 pt-4 text-[13px] leading-5 text-muted" : undefined}>
          {noMatch ? t("sheetChats.noMatch", { query: query.trim() }) : ""}
        </p>
        {groups.map((group) => (
          <section key={group.id} aria-label={group.label}>
            {!soleMain && (
              <h3 className="kin-group-head" data-needs={group.id === "needs" || undefined}>
                <span>{group.label}</span>
                {group.count !== null && <span className="tabular">{group.count}</span>}
              </h3>
            )}
            <ul className="flex flex-col gap-0.5">{group.chats.map(row)}</ul>
          </section>
        ))}
        {chats.open.length === 0 && !searching && (
          <div className="kin-sheet-invite">
            <span className="kin-sheet-invite-icon" aria-hidden="true">
              <MessagesSquareIcon size={20} />
            </span>
            <h3 className="text-[15px] font-semibold text-fg">{t("sheetChats.apart")}</h3>
            <p className="text-[13px] leading-5 text-muted">{t("sheetChats.apartText", { name: bot.name })}</p>
            {newChat("h-10 text-[14px] font-semibold", true)}
          </div>
        )}
        {chats.showArchived && chats.archived.length > 0 && (
          <section ref={archivedPart} aria-label={t("words.archivedChats")}>
            <h3 className="kin-group-head">
              <span>{t("words.archived")}</span>
              <span className="tabular">{chats.archived.length}</span>
            </h3>
            <ul className="flex flex-col gap-0.5">{chats.archived.map(row)}</ul>
          </section>
        )}
      </nav>
      {chats.archived.length > 0 && (
        <button
          type="button"
          aria-expanded={chats.showArchived}
          onClick={chats.toggleArchived}
          className="kin-sheet-archived"
        >
          <ArchiveIcon size={16} aria-hidden="true" />
          <span className="flex-1 text-left">{t("words.archived")}</span>
          <span className="tabular text-text-subtle">{chats.archived.length}</span>
          {chats.showArchived ? (
            <ChevronDownIcon size={16} aria-hidden="true" />
          ) : (
            <ChevronRightIcon size={16} aria-hidden="true" />
          )}
        </button>
      )}
      <div role="status" className="kin-sheet-toast-slot">
        {undo && (
          <SheetUndo
            message={t("words.titleArchived", { title: undo.title })}
            onUndo={() => {
              setUndo(null);
              void restoreChat(bot, undo);
            }}
            onExpire={() => setUndo(null)}
          />
        )}
      </div>
      {menu.lifted && (
        <SheetMenu
          chat={menu.lifted.chat}
          live={chats.lives[menu.lifted.chat.threadId]}
          selected={menu.lifted.chat.threadId === selected}
          soleMain={soleMain}
          items={menu.lifted.items}
          onClose={menu.lifted.close}
        />
      )}
      {menu.overlays}
    </>
  );
}
