// The All chats page (delivery 5; "05 · All chats" frames in docs/design). Every bot's chats in one searchable list
// with filters, a preview beside it, and several-at-once actions. Titles are matched in memory; message text and files
// by the same T3 search ⌘K uses (lib/kinbot/chatSearch). Rows are the bot chat list's chats and its actions, nothing more.
import { clsx } from "clsx";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ArrowLeftIcon,
  ExternalLinkIcon,
  MessagesSquareIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  SearchIcon,
  TrashIcon,
  XIcon,
} from "../../icons";
import { useEffect, useMemo, useRef, useState, type Ref } from "react";
import {
  applyFilters,
  bulkPlan,
  bulkSummary,
  DEFAULT_FILTERS,
  freezeLayout,
  groupRows,
  isFiltered,
  listKey,
  rangeBetween,
  searchRows,
  stepCursor,
  subtitle,
  type AllChatRow,
  type Filters,
  type RowGroup,
} from "../../lib/kinbot/allChats";
import { archiveRows, deleteRows, pinRows, readRows, reopenRows } from "../../lib/kinbot/allChatsActions";
import { botTokens } from "../../lib/kinbot/botTokens";
import { MESSAGE_LIMIT, type FileHit } from "../../lib/kinbot/chatSearch";
import { createChat, renameChat } from "../../lib/kinbot/chatActions";
import { useAllChats } from "../../lib/kinbot/useAllChats";
import { useChatSearch } from "../../lib/kinbot/useChatSearch";
import type { Bot } from "../../lib/types";
import { navigateSearchHit, selectThread, toast } from "../../store";
import { Menu, type MenuItem } from "../ui";
import { WorkspaceResourceViewer } from "../WorkspaceResource";
import { AllChatRowItem, FoundLines, type RowAction } from "./AllChatRowItem";
import { AllChatsFilters } from "./AllChatsFilters";
import { FilesGroup, FirstTime, ListSkeleton, NoResults, Notice, OfflineNotice, SelectionBar } from "./AllChatsParts";
import { ChatPreview } from "./ChatPreview";
import { DeleteChatsDialog } from "./DeleteChats";
import { useNow } from "./useNeedsYou";
import { fmt, t } from "../../lib/i18n";

const PAGE = 50;
const FLASH_MS = 1500;

const doneRows = (list: readonly AllChatRow[], done: readonly string[]) =>
  list.filter((row) => done.includes(row.threadId));

async function pin(list: readonly AllChatRow[], pinned: boolean) {
  const result = await pinRows(list, pinned);
  toast(bulkSummary({ past: pinned ? "Pinned" : "Unpinned", base: pinned ? "pin" : "unpin" }, list.length, result));
}

async function read(list: readonly AllChatRow[]) {
  const result = await readRows(list);
  toast(bulkSummary({ past: t("words.markedRead"), base: "mark as read" }, list.length, result));
}

export function AllChatsPage({ narrow, onBack }: { narrow: boolean; onBack: () => void }) {
  const { bots, rows, sweep, retry, offline, offlineSince } = useAllChats();
  const botBySlug = useMemo(() => new Map(bots.map((bot) => [bot.slug, bot])), [bots]);
  const starter = bots.find((candidate) => candidate.primary) ?? bots[0];
  const [stored, setStored] = useState<Filters>(DEFAULT_FILTERS);
  // A search looks in archived chats too (frame Y9OQvT: State switches to All), unless the person picked Open meanwhile.
  const [openPinned, setOpenPinned] = useState(false);
  const [text, setText] = useState("");
  const [cursorId, setCursorId] = useState<string | null>(null);
  const [previewOff, setPreviewOff] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [manual, setManual] = useState(false);
  const [pages, setPages] = useState<{ key: string; count: number }>({ key: "", count: PAGE });
  const [renaming, setRenaming] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ row: AllChatRow; x: number; y: number } | null>(null);
  const [deleting, setDeleting] = useState<AllChatRow[] | null>(null);
  const [flash, setFlash] = useState<ReadonlySet<string>>(new Set());
  const [file, setFile] = useState<FileHit | null>(null);
  const [starting, setStarting] = useState(false);
  /** The list as it was when the pointer came over it: a new reply updates its row, but nothing moves under the pointer. */
  const [frozen, setFrozen] = useState<RowGroup[] | null>(null);
  const now = useNow();
  const anchor = useRef<string | null>(null);
  const searchBox = useRef<HTMLInputElement>(null);

  const workspaces = useMemo(
    () =>
      bots
        .filter((bot) => stored.bots.length === 0 || stored.bots.includes(bot.slug))
        .map((bot) => ({ slug: bot.slug, name: bot.name, workspaceRoot: bot.workspaceRoot })),
    [bots, stored.bots],
  );
  const search = useChatSearch(text, workspaces);
  const searchActive = !!search.query;
  const filters = useMemo<Filters>(
    () => (searchActive && !openPinned && stored.state === "open" ? { ...stored, state: "all" } : stored),
    [searchActive, openPinned, stored],
  );
  const setFilters = (next: Filters) => {
    if (searchActive && next.state === "open" && filters.state !== "open") setOpenPinned(true);
    // The State the bar shows while searching is not the one kept: only a different pick changes it.
    setStored(next.state === filters.state ? { ...next, state: stored.state } : next);
  };
  // Emptying the search forgets the pick: the next search looks in archived chats again.
  const changeText = (value: string) => {
    if (!value.trim()) setOpenPinned(false);
    setText(value);
  };
  const filtered = useMemo(() => applyFilters(rows, filters, now), [rows, filters, now]);
  const found = useMemo(
    () => (search.query ? searchRows(filtered, search.query, search.hits) : null),
    [filtered, search.query, search.hits],
  );
  // A new filter or search starts again from the top: the count belongs to the search it was made under.
  const pageKey = `${JSON.stringify(filters)}\n${search.query}`;
  const shown = pages.key === pageKey ? pages.count : PAGE;
  const groups = useMemo(() => groupRows(filtered.slice(0, shown), filters, now), [filtered, shown, filters, now]);
  const shownGroups = frozen ? freezeLayout(frozen, filtered) : groups;
  const order = useMemo(
    () => (found ? found.map((item) => item.row) : shownGroups.flatMap((group) => group.rows)),
    [found, shownGroups],
  );
  const ids = useMemo(() => order.map((row) => row.threadId), [order]);
  // No row is lit, and no preview open, until the person picks one (a click, J/K or the arrows).
  const cursor = order.find((row) => row.threadId === cursorId) ?? null;
  // Rows that are gone (deleted, or no longer a chat) are no longer selected.
  const chosen = useMemo(() => rows.filter((row) => picked.has(row.threadId)), [rows, picked]);
  const selecting = manual || chosen.length > 0;
  const plan = useMemo(() => bulkPlan(chosen), [chosen]);

  const openRow = (row: AllChatRow, messageId?: string) => {
    const bot = botBySlug.get(row.slug);
    if (!bot) return;
    if (messageId && search.query)
      void navigateSearchHit(bot, { threadId: row.threadId, messageId, query: search.query }).catch((error: Error) =>
        toast(error.message),
      );
    else selectThread(bot, row.threadId);
  };

  const flashRows = (list: readonly AllChatRow[]) => {
    const keys = new Set(list.map((row) => row.threadId));
    setFlash(keys);
    window.setTimeout(() => setFlash((was) => (was === keys ? new Set() : was)), FLASH_MS);
  };
  const drop = (done: readonly string[]) => setPicked((was) => new Set([...was].filter((id) => !done.includes(id))));

  const archive = async (list: readonly AllChatRow[]) => {
    const result = await archiveRows(list);
    drop(result.done);
    const moved = doneRows(list, result.done);
    const message =
      list.length === 1 && !result.failed.length
        ? t("allChats.archivedOne", { title: list[0]!.title })
        : bulkSummary({ past: "Archived", base: "archive" }, list.length, result);
    toast(message, moved.length ? { href: "#", label: t("sm.undo"), open: () => void reopen(moved) } : null);
  };
  const reopen = async (list: readonly AllChatRow[]) => {
    const result = await reopenRows(list);
    drop(result.done);
    flashRows(doneRows(list, result.done));
    toast(
      list.length === 1 && !result.failed.length
        ? t("allChats.reopenedOne", { title: list[0]!.title })
        : bulkSummary({ past: "Reopened", base: "reopen" }, list.length, result),
    );
  };
  const remove = async (list: readonly AllChatRow[]) => {
    const result = await deleteRows(list);
    drop(result.done);
    if (result.failed.length) throw new Error(bulkSummary({ past: "Deleted", base: "delete" }, list.length, result));
    toast(bulkSummary({ past: "Deleted", base: "delete" }, list.length, result));
  };

  const toggle = (row: AllChatRow, event: { shiftKey: boolean }) => {
    setPicked((was) => {
      const next = new Set(was);
      if (event.shiftKey && anchor.current && anchor.current !== row.threadId) {
        for (const id of rangeBetween(ids, anchor.current, row.threadId)) next.add(id);
      } else if (next.has(row.threadId)) next.delete(row.threadId);
      else next.add(row.threadId);
      return next;
    });
    anchor.current = row.threadId;
  };

  const startChat = async () => {
    const bot = starter;
    if (!bot || starting) return;
    setStarting(true);
    try {
      await createChat(bot);
    } catch (error) {
      toast(error instanceof Error ? error.message : t("words.newChatFailed"));
    } finally {
      setStarting(false);
    }
  };

  // Keys: one listener for the page; typing and any open menu or dialog keep theirs.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const action = listKey(event, document);
      if (!action) return;
      if (action === "search") {
        event.preventDefault();
        searchBox.current?.focus();
      } else if (action === "next" || action === "previous") {
        const to = stepCursor(ids, cursorId, action);
        if (to) {
          event.preventDefault();
          setCursorId(to);
          setPreviewOff(false);
          document.getElementById(`chat-${to}`)?.scrollIntoView?.({ block: "nearest" });
        }
      } else if (action === "open") {
        if (cursor) {
          event.preventDefault();
          openRow(cursor, found?.find((item) => item.row === cursor)?.messageId);
        }
      } else if (action === "preview") {
        event.preventDefault();
        setPreviewOff((was) => !was);
      } else if (action === "select") {
        if (cursor) {
          event.preventDefault();
          toggle(cursor, { shiftKey: false });
        }
      } else if (chosen.length || manual) {
        event.preventDefault();
        setPicked(new Set());
        setManual(false);
      } else if (previewOff === false && cursor && !narrow) {
        event.preventDefault();
        setPreviewOff(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const rowMenu = (row: AllChatRow): MenuItem[] => {
    const items: MenuItem[] = [
      { label: t("words.openChat"), icon: <ExternalLinkIcon size={14} />, onSelect: () => openRow(row) },
    ];
    if (row.main) return items;
    if (row.archived)
      return [
        ...items,
        {
          label: t("words.reopen"),
          icon: <ArchiveRestoreIcon size={14} />,
          disabled: offline,
          onSelect: () => void reopen([row]),
        },
        "divider",
        {
          label: t("words.deleteMore"),
          icon: <TrashIcon size={14} />,
          danger: true,
          disabled: offline,
          onSelect: () => setDeleting([row]),
        },
      ];
    return [
      ...items,
      {
        label: t("words.rename"),
        icon: <PencilIcon size={14} />,
        disabled: offline,
        onSelect: () => setRenaming(row.threadId),
      },
      {
        label: row.pinned ? t("words.unpin") : t("words.pinTop"),
        icon: row.pinned ? <PinOffIcon size={14} /> : <PinIcon size={14} />,
        disabled: offline,
        onSelect: () => void pin([row], !row.pinned),
      },
      "divider",
      {
        label: t("words.archive"),
        icon: <ArchiveIcon size={14} />,
        disabled: offline,
        onSelect: () => void archive([row]),
      },
    ];
  };

  /** The row's hover buttons: the quick ones of its menu, as icons. None for the main conversation. */
  const rowActions = (row: AllChatRow): RowAction[] => {
    if (row.main) return [];
    if (row.archived)
      return [
        {
          id: "reopen",
          label: t("words.reopen"),
          icon: <ArchiveRestoreIcon size={14} aria-hidden="true" />,
          disabled: offline,
          run: () => void reopen([row]),
        },
        {
          id: "delete",
          label: t("words.deleteMore"),
          icon: <TrashIcon size={14} aria-hidden="true" />,
          danger: true,
          disabled: offline,
          run: () => setDeleting([row]),
        },
      ];
    return [
      {
        id: "rename",
        label: t("words.rename"),
        icon: <PencilIcon size={14} aria-hidden="true" />,
        disabled: offline,
        run: () => setRenaming(row.threadId),
      },
      {
        id: "pin",
        label: row.pinned ? t("words.unpin") : t("words.pinTop"),
        icon: row.pinned ? <PinOffIcon size={14} aria-hidden="true" /> : <PinIcon size={14} aria-hidden="true" />,
        disabled: offline,
        run: () => void pin([row], !row.pinned),
      },
      {
        id: "archive",
        label: t("words.archive"),
        icon: <ArchiveIcon size={14} aria-hidden="true" />,
        disabled: offline,
        run: () => void archive([row]),
      },
    ];
  };

  const searching = !!search.query;
  const messageFailure = search.failures.find((failure) => failure.source === "messages");
  const fileFailures = search.failures.filter((failure) => failure.source === "files");
  const noRows = order.length === 0;
  const onlyMains = rows.length > 0 && rows.every((row) => row.main);
  const subline = subtitle(
    rows,
    found
      ? {
          query: search.query!,
          results: found.reduce((sum, item) => sum + Math.max(item.count, 1), 0),
          chats: found.length,
          archived: filters.state !== "open",
          capped: search.hits.reduce((sum, h) => sum + h.count, 0) >= MESSAGE_LIMIT,
        }
      : null,
  );
  const header = (
    <header className="shrink-0">
      <div className="flex items-center gap-3 px-4 pt-3 pb-2 md:px-5">
        {narrow ? (
          <button
            type="button"
            aria-label={t("words.back")}
            onClick={onBack}
            className="-ml-2 grid size-11 shrink-0 place-items-center rounded-full hover:bg-hover"
          >
            <ArrowLeftIcon size={20} aria-hidden="true" />
          </button>
        ) : (
          <span className="grid size-9 shrink-0 place-items-center rounded-[11px] bg-fill-2 text-muted">
            <MessagesSquareIcon size={18} aria-hidden="true" />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <h1 className="font-display text-[20px] leading-6 font-semibold">{t("words.allChats")}</h1>
          <p className="truncate text-[12.5px] text-muted" aria-live="polite">
            {sweep === "loading" && rows.length === 0 ? t("words.loadingChats") : subline}
          </p>
        </div>
        {!narrow && <SearchBox text={text} onChange={changeText} ref={searchBox} narrow={false} />}
      </div>
      {narrow && (
        <div className="px-4 pb-1">
          <SearchBox text={text} onChange={changeText} ref={searchBox} narrow />
        </div>
      )}
    </header>
  );

  const rowFor = (row: AllChatRow, item?: ReturnType<typeof searchRows>[number]) => {
    const bot = botBySlug.get(row.slug);
    if (!bot) return null;
    const hit =
      item && search.query
        ? {
            query: search.query,
            count: item.count,
            snippets: item.snippets,
          }
        : undefined;
    return (
      <li key={row.threadId}>
        <AllChatRowItem
          row={row}
          bot={bot}
          now={now}
          narrow={narrow}
          cursor={!narrow && row.threadId === cursor?.threadId}
          selecting={selecting}
          checked={picked.has(row.threadId)}
          flash={flash.has(row.threadId)}
          found={hit}
          actions={rowActions(row)}
          renaming={renaming === row.threadId}
          onPick={() => {
            setCursorId(row.threadId);
            setPreviewOff(false);
          }}
          onOpen={() => openRow(row, item?.messageId)}
          onToggle={(event) => toggle(row, event)}
          onMenu={(point) => {
            point.preventDefault();
            setMenu({ row, x: point.clientX, y: point.clientY });
          }}
          onRename={(title) => {
            setRenaming(null);
            if (title && title !== row.title)
              void renameChat(row.threadId, title).catch(() => toast(t("chatMenu.renameFailed")));
          }}
        />
        {hit && <FoundLines query={hit.query} snippets={hit.snippets} />}
      </li>
    );
  };

  const list = (
    // A plain list of rows (each a button, its checkbox and its actions beside it): J and K move the row marked
    // aria-current, and a selection is the rows' own checkboxes.
    <div
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse") setFrozen(groups);
      }}
      onPointerLeave={() => setFrozen(null)}
      // The bar of selected chats floats over the last rows; a search's files follow its chats closely.
      className={clsx("px-2 md:px-3", searching && !selecting ? "pb-3" : "pb-24")}
    >
      {found
        ? found.length > 0 && (
            <ul className="flex flex-col gap-0.5 pt-1">{found.map((item) => rowFor(item.row, item))}</ul>
          )
        : shownGroups.map((group) => (
            <section key={group.id} aria-label={group.label}>
              <h2 className="flex items-baseline gap-2 px-2.5 pt-3 pb-1.5 text-[11.5px] font-semibold text-muted md:sticky md:top-0 md:z-10 md:bg-chat">
                {group.label} <span className="tabular font-normal text-text-subtle">{group.rows.length}</span>
              </h2>
              <ul className="flex flex-col gap-px">{group.rows.map((row) => rowFor(row))}</ul>
            </section>
          ))}
    </div>
  );

  const empty = !searching
    ? noRows &&
      sweep !== "loading" && (
        <NoResults
          title={isFiltered(filters) ? t("allPage.noneHere") : t("words.noChats")}
          detail={isFiltered(filters) ? t("allPage.noFilterMatch") : t("allPage.startHint")}
          actions={
            isFiltered(filters) ? [{ label: t("words.clearFilters"), run: () => setFilters(DEFAULT_FILTERS) }] : []
          }
        />
      )
    : noRows &&
      search.files.length === 0 &&
      !search.loading && (
        <NoResults
          title={t("allPage.noMatch", {
            query: search.query ?? "",
            scope: filters.state === "open" ? t("allPage.inOpen") : "",
          })}
          detail={filters.state === "open" ? t("allPage.notSearched") : undefined}
          actions={[
            { label: t("words.clearFilters"), run: () => setFilters(DEFAULT_FILTERS) },
            ...(filters.state === "open"
              ? [{ label: t("allPage.searchArchived"), run: () => setFilters({ ...filters, state: "all" as const }) }]
              : []),
          ]}
        />
      );

  const body = (
    <div className="scroll-thin min-h-0 flex-1 overflow-y-auto" data-all-chats-scroll>
      {offlineSince && (
        <OfflineNotice since={fmt.date(new Date(offlineSince), "time")} />
      )}
      {sweep === "error" && (
        <Notice tone="danger" action={{ label: t("words.retry"), run: () => void retry() }}>
          {t("allPage.archivedFailed")}
        </Notice>
      )}
      {messageFailure && (
        <Notice tone="danger" action={{ label: t("words.retry"), run: search.retry }}>
          {t("allPage.searchFailed", { message: messageFailure.message })}
        </Notice>
      )}
      {fileFailures.map((failure) => (
        <Notice key={failure.botSlug} tone="danger" action={{ label: t("words.retry"), run: search.retry }}>
          {t("allPage.filesFailed", {
            name: botBySlug.get(failure.botSlug ?? "")?.name ?? t("allPage.aBot"),
            message: failure.message,
          })}
        </Notice>
      ))}
      {!searching && onlyMains && filters.state === "open" && (
        <FirstTime bots={bots.length} onNewChat={() => void startChat()} busy={starting} />
      )}
      {sweep === "loading" && rows.length === 0 ? <ListSkeleton /> : list}
      {searching && search.loading && (
        <p role="status" className="px-4 py-2 text-[12.5px] text-muted">
          <span className="kin-shimmer-text shimmer">{t("allPage.searching")}</span>
        </p>
      )}
      {searching && <FilesGroup files={search.files} bots={botBySlug} query={search.query!} onOpen={setFile} />}
      {empty}
      {!searching && filtered.length > shown && (
        <div className="grid place-items-center gap-1 px-4 pb-24 text-[12.5px] text-muted">
          <p className="tabular">{t("words.showingOf", { shown, total: filtered.length })}</p>
          <button
            type="button"
            onClick={() => setPages({ key: pageKey, count: shown + PAGE })}
            className="min-h-9 rounded-lg border border-line px-3.5 font-medium text-fg hover:bg-hover max-md:min-h-11"
          >
            {t("words.loadMore")}
          </button>
        </div>
      )}
    </div>
  );

  const previewBot = cursor ? botBySlug.get(cursor.slug) : undefined;
  const preview =
    !narrow && !selecting && cursor && previewBot && !previewOff ? ( // Frame MmbSe has no preview while chats are selected
      <ChatPreview
        row={cursor}
        bot={previewBot}
        query={search.query}
        offline={offline}
        onClose={() => setPreviewOff(true)}
        onOpen={() => openRow(cursor, found?.find((item) => item.row === cursor)?.messageId)}
        onArchive={() => void archive([cursor])}
        onReopen={() => void reopen([cursor])}
        onDelete={() => setDeleting([cursor])}
      />
    ) : null;

  return (
    <section
      aria-label={t("words.allChats")}
      className="flex min-w-0 flex-1 flex-col bg-chat"
      style={botTokens((previewBot ?? starter)?.color)}
    >
      {header}
      <AllChatsFilters
        bots={bots}
        filters={filters}
        onChange={setFilters}
        narrow={narrow}
        selecting={selecting}
        chosen={chosen.length}
        onSelecting={(on) => {
          setManual(on);
          if (!on) setPicked(new Set());
        }}
      />
      <div className="flex min-h-0 flex-1">
        {body}
        {preview}
      </div>
      {!narrow && !selecting && order.length > 0 && (
        <p className="tabular shrink-0 border-t border-line px-5 py-2 text-[11.5px] text-muted" aria-hidden="true">
          {t("allPage.keys", {
            count: searching
              ? t("allChats.chats", { count: order.length })
              : t("words.showingOf", { shown: Math.min(shown, filtered.length), total: filtered.length }),
          })}
        </p>
      )}
      {chosen.length > 0 && (
        <SelectionBar
          count={chosen.length}
          plan={plan}
          offline={offline}
          narrow={narrow}
          onRead={() => void read(plan.read)}
          onPin={() => void pin(plan.pin, !plan.unpin)}
          onArchive={() => void archive(plan.archive)}
          onReopen={() => void reopen(plan.reopen)}
          onDelete={() => setDeleting(plan.remove)}
          onClear={() => {
            setPicked(new Set());
            setManual(false);
          }}
        />
      )}
      {menu && <Menu items={rowMenu(menu.row)} x={menu.x} y={menu.y} onClose={() => setMenu(null)} />}
      {deleting && (
        <DeleteChatsDialog
          titles={deleting.map((row) => row.title)}
          botName={new Set(deleting.map((row) => row.slug)).size === 1 ? deleting[0]!.botName : undefined}
          onClose={() => setDeleting(null)}
          onDelete={() => remove(deleting)}
        />
      )}
      {file && <FileViewer file={file} bot={botBySlug.get(file.botSlug)} onClose={() => setFile(null)} />}
    </section>
  );
}

function FileViewer({ file, bot, onClose }: { file: FileHit; bot: Bot | undefined; onClose: () => void }) {
  return (
    <WorkspaceResourceViewer
      resource={bot?.mainThreadId ? { _tag: "workspace-file", threadId: bot.mainThreadId, path: file.path } : null}
      title={file.path.split("/").at(-1) ?? file.path}
      onClose={onClose}
    />
  );
}

function SearchBox({
  text,
  onChange,
  ref,
  narrow,
}: {
  text: string;
  onChange: (text: string) => void;
  ref: Ref<HTMLInputElement>;
  narrow: boolean;
}) {
  return (
    <label
      className={clsx(
        "flex items-center gap-2 rounded-lg border border-line bg-fill-1 px-3 focus-within:border-focus",
        narrow ? "h-11 w-full" : "h-9 w-[380px] max-w-[40vw]",
      )}
    >
      <SearchIcon size={14} aria-hidden="true" className="shrink-0 text-muted" />
      <input
        ref={ref}
        type="text"
        value={text}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && text) {
            event.preventDefault();
            event.stopPropagation();
            onChange("");
          }
        }}
        placeholder={t("allPage.searchPlaceholder")}
        aria-label={t("allPage.searchPlaceholder")}
        maxLength={200}
        autoComplete="off"
        spellCheck={false}
        className="min-w-0 flex-1 bg-transparent text-[13.5px] outline-none placeholder:text-text-placeholder"
      />
      {text ? (
        <button
          type="button"
          aria-label={t("words.clearSearch")}
          onClick={() => onChange("")}
          className="grid size-6 place-items-center rounded text-muted hover:bg-hover"
        >
          <XIcon size={14} aria-hidden="true" />
        </button>
      ) : (
        !narrow && <kbd className="rounded border border-line px-1.5 font-mono text-[10.5px] text-text-subtle">/</kbd>
      )}
    </label>
  );
}
