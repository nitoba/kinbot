import { ScrollStrip } from "./kinbot/ScrollStrip";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import {
  ClockIcon,
  CornerDownLeftIcon,
  FileTextIcon,
  Grid2x2PlusIcon,
  SearchIcon,
  SparklesIcon,
  XIcon,
} from "../icons"; // CornerDownLeft
import { Avatar, GroupAvatar } from "./Avatar";
import { Modal } from "./ui";
import { Tile } from "./kinbot/finish";
import { ShimmerText } from "./kinbot/Shimmer";
import { botTokens } from "../lib/kinbot/botTokens";
import {
  botReferenceKey,
  loadArchivedThreads,
  navigateSearchHit,
  openDialog,
  selectThread,
  showRoom,
  toast,
  useApp,
  type SearchFilter,
} from "../store"; // The actions moved to lib/kinbot/searchActions
import { allChatRows, chatResults, type ChatResult } from "../lib/kinbot/allChats";
import { foldHits, roomThreadsOf, searchFiles, searchMessages } from "../lib/kinbot/chatSearch";
import { Highlight } from "./kinbot/Highlight";
import { searchActions } from "../lib/kinbot/searchActions";
import { t3Search } from "../lib/kinbot/useChatSearch";
import {
  ActionKeys,
  ChatDetail,
  ChatMeta,
  FileDetail,
  FilterStatus,
  GroupHeading,
  SearchEmpty,
  SearchFooter,
  filterLabel,
} from "./kinbot/SearchResultParts";
import { executorApi, type ExecutorApp } from "../lib/executor";
import { WorkspaceResourceViewer } from "./WorkspaceResource";
import type { Bot } from "../lib/types";
import type { RoomSummary } from "../lib/rooms";
import { t } from "../lib/i18n";
import { foldIncludes } from "../../../shared/fold.mts";
import { OrgSearchMore, OrgSearchScope } from "./kinbot/Organizations";

type Filter = SearchFilter;
const FILTERS: Filter[] = ["All", "Messages", "Bots", "Rooms", "Routines", "Files", "Apps"];
const MIN_MESSAGE_QUERY = 2;

type MessageMatch = { threadId: string; projectId: string; snippet: string; messageId?: string };
type Result =
  | { kind: "bot"; key: string; bot: Bot; detail: string }
  | { kind: "room"; key: string; room: RoomSummary; detail: string }
  | { kind: "message"; key: string; bot: Bot; detail: string; threadId: string; messageId?: string; chat: ChatResult } // a chat, with its match count and excerpts
  | {
      kind: "file";
      key: string;
      bot: Bot;
      title: string;
      detail: string;
      path: string;
      line?: { number: number; text: string } | null;
    }
  | { kind: "app"; key: string; title: string; detail: string }
  | { kind: "routine"; key: string; bot: Bot; title: string; detail: string }
  | { kind: "action"; key: string; title: string; detail: string; keys?: string; run: () => void }; // keys

// The heading a result sits under.
const GROUPS = {
  bot: "Bots",
  room: "Rooms",
  message: "Chats",
  routine: "Routines",
  file: "Files",
  app: "Apps",
  action: "Actions",
} as const;
// a hit in a routine or side chat of a bot's project is a message, not a chat
const groupOf = (result: Result) => (result.kind === "message" && !result.chat.chat ? "Messages" : GROUPS[result.kind]);

export function SearchDialog() {
  // (#306) The organization in view, or with "All" every one of them.
  const [everywhere, setEverywhere] = useState(false);
  const orgBots = useApp((s) => s.bots);
  const allBots = useApp((s) => s.allBots);
  const orgRooms = useApp((s) => s.rooms);
  const allRooms = useApp((s) => s.allRooms);
  const bots = everywhere ? allBots : orgBots;
  const rooms = everywhere ? allRooms : orgRooms;
  const historicalBots = useApp((s) => s.historicalBots);
  const previews = useApp((s) => s.previews);
  const tasks = useApp((s) => s.tasks);
  const threads = useApp((s) => s.threads);
  const archivedThreads = useApp((s) => s.archivedThreads);
  const [session] = useState(() => useApp.getState().searchSession);
  const [q, setQ] = useState(session.query);
  const [i, setI] = useState(session.index);
  const [filter, setFilter] = useState<Filter>(session.filter);
  const [files, setFiles] = useState<Extract<Result, { kind: "file" }>[]>([]);
  const [apps, setApps] = useState<ExecutorApp[]>([]);
  const [loading, setLoading] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [resource, setResource] = useState<Extract<Result, { kind: "file" }> | null>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const [matches, setMatches] = useState<MessageMatch[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const emptyRef = useRef<HTMLDivElement>(null);
  const needle = q.trim();
  const workspaceKey = JSON.stringify(Object.values(bots).map((bot) => [bot.slug, bot.workspaceRoot]));

  useEffect(() => {
    setMatches([]);
    setFiles([]);
    setErrors([]);
    setLoading(false);
    if (needle.length < MIN_MESSAGE_QUERY) return;
    let current = true;
    const timer = setTimeout(async () => {
      setLoading(true);
      const failures: string[] = [];
      const jobs: Promise<void>[] = [];
      // The same search source as the All chats page (lib/kinbot/chatSearch): one T3 search for message text.
      if (filter === "All" || filter === "Messages")
        jobs.push(
          searchMessages(t3Search, needle, roomThreadsOf(rooms)).then((r) => {
            if (current) setMatches(r.matches);
            failures.push(...r.failures.map((failure) => `Messages: ${failure.message}`));
          }),
        );
      // File names and the lines inside files, a few bots at a time, a failing bot named and never fatal.
      if (filter === "All" || filter === "Files")
        jobs.push(
          searchFiles(t3Search, Object.values(bots), needle).then((r) => {
            failures.push(
              ...r.failures.map(
                (failure) => `${bots[failure.botSlug ?? ""]?.name ?? t("words.files")}: ${failure.message}`,
              ),
            );
            if (current)
              setFiles(
                r.files.flatMap((hit) => {
                  const bot = bots[hit.botSlug];
                  return bot
                    ? [
                        {
                          kind: "file" as const,
                          key: `file:${bot.slug}:${hit.path}`,
                          bot,
                          title: hit.path.split("/").at(-1) ?? hit.path,
                          detail: `${bot.name} · ${hit.path}`,
                          path: hit.path,
                          line: hit.line,
                        },
                      ]
                    : [];
                }),
              );
          }),
        );
      if (filter === "All" || filter === "Apps")
        jobs.push(
          executorApi
            .status()
            .then((r) => {
              if (current) setApps(r.connections);
              if (r.error) failures.push(`Apps: ${r.error}`);
            })
            .catch((error: Error) => {
              failures.push(`Apps: ${error.message}`);
            }),
        );
      await Promise.all(jobs);
      if (current) {
        setErrors(failures);
        setLoading(false);
      }
    }, 200);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [needle, filter, workspaceKey]);

  const results = useMemo(() => {
    const list = [
      ...Object.values(bots),
      ...Object.values(historicalBots).filter((bot) => bots[bot.slug]?.mainThreadId !== bot.mainThreadId),
    ];
    const byProject = new Map(
      [...Object.values(historicalBots), ...Object.values(bots)].map((bot) => [bot.projectId, bot]),
    );
    const byThread = new Map(list.map((bot) => [bot.mainThreadId, bot]));
    const matching = (text: string | null | undefined) => foldIncludes(text, needle);
    const found: Result[] = [];
    if (filter === "All" || filter === "Bots") {
      for (const bot of list) {
        const detail = (bot.mainThreadId ? previews[bot.mainThreadId]?.text : null) ?? bot.label ?? "";
        if (matching(bot.name) || matching(detail) || matching(bot.label))
          found.push({ kind: "bot", key: `bot:${botReferenceKey(bot)}`, bot, detail });
      }
    }
    if (filter === "All" || filter === "Rooms") {
      for (const room of Object.values(rooms)) {
        const detail = t("search.roomBots", {
          count: room.members.length,
          mode: room.mode === "roundtable" ? t("search.roundtable") : t("search.panel"),
        });
        if (matching(room.name) || matching(room.description))
          found.push({ kind: "room", key: `room:${room.id}`, room, detail });
      }
    }
    if (filter === "All" || filter === "Messages") {
      // One result per chat, titles included, with the number of matches and the excerpts (not one per message).
      if (needle.length >= MIN_MESSAGE_QUERY) {
        const rows = allChatRows(
          Object.values(bots).filter((bot) => !bot.hidden && bot.projectId),
          { ...archivedThreads, ...threads },
        );
        for (const chat of chatResults(rows, { ...archivedThreads, ...threads }, foldHits(matches), needle)) {
          const bot =
            byThread.get(chat.threadId) ??
            byProject.get(chat.projectId) ??
            Object.values(bots).find((candidate) =>
              rows.some((row) => row.threadId === chat.threadId && row.slug === candidate.slug),
            );
          if (bot)
            found.push({
              kind: "message",
              key: `message:${chat.threadId}`,
              bot,
              detail: chat.snippets[0] ?? "",
              threadId: chat.threadId,
              messageId: chat.messageId,
              chat,
            });
        }
      }
    }
    if (filter === "All" || filter === "Routines") {
      for (const task of tasks) {
        const bot = byProject.get(task.projectId);
        if (bot && (matching(task.title) || matching(task.prompt)))
          found.push({ kind: "routine", key: `routine:${task.id}`, bot, title: task.title, detail: bot.name });
      }
    }
    if (filter === "All" || filter === "Files") found.push(...files);
    if (filter === "All" || filter === "Apps")
      for (const app of apps)
        if (matching(app.name))
          found.push({
            kind: "app",
            key: `app:${app.id}`,
            title: app.name,
            detail:
              app.status === "connected" || app.status === "ready"
                ? t("search.installedApp")
                : t("search.connectionNeeded"),
          });
    if (filter === "All") {
      // The Actions group (lib/kinbot/searchActions): all of it for an empty query, else what matches
      const chatBot = bots[useApp.getState().selected ?? ""] ?? Object.values(bots).find((bot) => bot.primary); // where "New chat" starts
      for (const action of searchActions(chatBot)) {
        if (matching(action.title) || matching(action.detail))
          found.push({
            kind: "action",
            key: `action:${action.id}`,
            title: action.title,
            detail: action.detail,
            keys: action.keys,
            run: action.run,
          });
      }
    }
    return found;
  }, [bots, rooms, historicalBots, previews, tasks, matches, files, apps, filter, needle, threads, archivedThreads]);

  useEffect(() => {
    void loadArchivedThreads();
  }, []); // Archived chats are searched by title too
  useEffect(() => {
    if (q !== session.query || filter !== session.filter) setI(0);
  }, [q, filter, session]);
  const restoreScroll = useRef(true);
  useEffect(() => {
    if (restoreScroll.current && results.length && !loading && resultsRef.current) {
      resultsRef.current.scrollTop = session.scrollTop;
      restoreScroll.current = false;
    }
  }, [results.length, loading, session]);
  useEffect(() => {
    useApp.setState({ searchSession: { query: q, filter, index: i, scrollTop: resultsRef.current?.scrollTop ?? 0 } });
  }, [q, filter, i]);
  // Reopening restores the last search; select it so typing starts a new one.
  useEffect(() => {
    input.current?.select();
  }, []);

  useEffect(() => {
    resultsRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [i]);
  const go = (result: Result) => {
    if (result.kind === "action") {
      result.run();
      return;
    }
    if (result.kind === "file") {
      setResource(result);
      return;
    }
    if (result.kind === "app") {
      openDialog("connect-apps");
      return;
    }
    if (result.kind === "room") {
      showRoom(result.room.id);
      return;
    }
    if (result.kind === "message" && result.chat.count === 0)
      selectThread(result.bot, result.threadId, true); // a title match has no message to find
    else if (result.kind === "message")
      void navigateSearchHit(result.bot, {
        threadId: result.threadId,
        messageId: result.messageId,
        query: needle,
      }).catch((error: Error) => toast(error.message));
    else if (result.bot.mainThreadId) {
      selectThread(result.bot, result.bot.mainThreadId, true);
      if (result.kind === "routine") useApp.setState({ detailsOpen: true, detailsTab: "details" });
    }
  };
  return (
    <Modal
      onClose={() => openDialog(null)}
      className="search-dialog mt-[calc(var(--screen-h)*-0.16)] w-[640px]"
      backdropClassName="kin-search-backdrop"
    >
      {/* Blur and dim, so the palette is the focus */}
      <div className="search-field flex items-center gap-3 border-b border-line px-5">
        <span className="search-input flex min-w-0 flex-1 items-center gap-2.5">
          <SearchIcon size={19} className="shrink-0 text-muted" />
          <input
            ref={input}
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if ((e.key === "ArrowDown" || (e.ctrlKey && e.key === "n")) && !results.length) {
                e.preventDefault();
                emptyRef.current?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
                return;
              } // Into the empty state's buttons
              if (e.key === "ArrowDown" || (e.ctrlKey && e.key === "n")) {
                e.preventDefault();
                setI((x) => Math.max(0, Math.min(x + 1, results.length - 1)));
              }
              if (e.key === "ArrowUp" || (e.ctrlKey && e.key === "p")) {
                e.preventDefault();
                setI((x) => Math.max(x - 1, 0));
              }
              if (e.key === "Enter" && results[i]) go(results[i]);
              // Tab and Shift+Tab step the filter (the chips below stay for the mouse and a phone, which has no Tab)
              if (e.key === "Tab" && !e.ctrlKey && !e.metaKey && !e.altKey) {
                e.preventDefault();
                e.stopPropagation();
                setFilter(FILTERS[(FILTERS.indexOf(filter) + (e.shiftKey ? FILTERS.length - 1 : 1)) % FILTERS.length]!);
              }
            }}
            placeholder={t("words.search")}
            aria-label={t("search.placeholder")}
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            maxLength={200}
            className="h-[58px] min-w-0 flex-1 bg-transparent text-[16px] outline-none placeholder:text-text-placeholder"
          />
        </span>
        <OrgSearchScope everywhere={everywhere} onChange={setEverywhere} />
        <kbd aria-hidden="true" className="kin-esc-chip kin-kbd shrink-0">
          Esc
        </kbd>
        <FilterStatus filter={filter} />
        {/* Tab changes the filter without moving focus */}
        <button
          type="button"
          className="search-close hidden"
          aria-label={t("search.close")}
          onClick={() => openDialog(null)}
        >
          <XIcon size={20} aria-hidden="true" />
        </button>
      </div>
      <ScrollStrip
        outer="search-strip order-1"
        className="search-filters gap-1 px-4 py-2.5"
        role="group"
        aria-label={t("search.filterResults")}
      >
        {FILTERS.map((name) => (
          <button
            key={name}
            type="button"
            aria-pressed={filter === name}
            onClick={() => {
              setFilter(name);
              input.current?.focus({ preventScroll: true });
            }}
            className="search-chip"
          >
            {filterLabel(name)}
          </button>
        ))}
        {/* The lit chip is filled, the rest are bare */}
      </ScrollStrip>
      <div
        ref={resultsRef}
        onScroll={(event) =>
          useApp.setState({
            searchSession: { ...useApp.getState().searchSession, scrollTop: event.currentTarget.scrollTop },
          })
        }
        style={{ order: 2 }}
        role="listbox"
        aria-label={t("search.results")}
        className="search-results scroll-thin max-h-[min(440px,calc(var(--screen-h)*0.56))] overflow-y-auto px-2 pb-2"
      >
        {loading && (
          <p role="status" className="px-3 py-2.5 text-[13px] text-muted">
            <ShimmerText>{t("words.searching")}</ShimmerText>
          </p>
        )}
        {errors.length > 0 && (
          <p role="alert" className="px-3 py-2 text-[12px] text-muted">
            {errors.slice(0, 3).join(" ")}
          </p>
        )}
        {/* Results come in groups (Chats, Files, Actions, ...), a chat shows its match count and the excerpt lit up */}
        {results.map((r, idx) => (
          <Fragment key={r.key}>
            {(idx === 0 || groupOf(results[idx - 1]!) !== groupOf(r)) && (
              <GroupHeading label={filterLabel(groupOf(r))} />
            )}
            <button
              role="option"
              aria-selected={idx === i}
              onMouseEnter={() => setI(idx)}
              onClick={() => go(r)}
              style={"bot" in r ? botTokens(r.bot.color) : undefined}
              className="kin-search-row"
            >
              {/* kin-search-row */}
              {r.kind === "room" ? (
                <GroupAvatar members={r.room.members} size={34} />
              ) : r.kind === "action" ? (
                <Tile size={34}>
                  <SparklesIcon size={18} />
                </Tile>
              ) : r.kind === "app" || r.kind === "file" ? (
                <Tile size={34}>{r.kind === "file" ? <FileTextIcon size={18} /> : <Grid2x2PlusIcon size={18} />}</Tile>
              ) : r.kind === "routine" ? (
                <Tile size={34}>
                  <ClockIcon size={18} />
                </Tile>
              ) : (
                <Avatar shape={r.bot.shape} color={r.bot.color} picture={r.bot.avatarImage} size={34} />
              )}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[14px]">
                  {r.kind === "room" ? (
                    r.room.name
                  ) : r.kind === "message" ? (
                    <Highlight text={r.chat.title} query={needle} />
                  ) : "title" in r ? (
                    r.title
                  ) : (
                    r.bot.name
                  )}
                </span>
                <span className="flex min-w-0 items-center gap-1.5 text-[12.5px] text-muted">
                  {r.kind === "message" ? (
                    <ChatDetail chat={r.chat} bot={r.bot.name} query={needle} />
                  ) : r.kind === "file" ? (
                    <FileDetail file={{ path: r.path, line: r.line }} bot={r.bot.name} query={needle} />
                  ) : (
                    <span className="min-w-0 truncate">{r.detail}</span>
                  )}
                </span>
              </span>
              {r.kind === "message" ? (
                <ChatMeta chat={r.chat} />
              ) : r.kind === "action" ? (
                <ActionKeys keys={r.keys} />
              ) : (
                <span className="shrink-0 text-[12px] text-muted">
                  {r.kind === "bot"
                    ? t("words.bot")
                    : r.kind === "room"
                      ? t("words.room")
                      : r.kind === "file"
                        ? t("words.file")
                        : r.kind === "app"
                          ? t("words.app")
                          : t("words.routine")}
                </span>
              )}
              {/* An action shows its shortcut, not "Action" */}
              {idx === i && (
                <kbd aria-hidden="true" className="kin-enter-hint kin-kbd kin-swap shrink-0">
                  <CornerDownLeftIcon size={11} />
                </kbd>
              )}
              {/* The key that opens the lit row */}
            </button>
          </Fragment>
        ))}
      </div>
      {!everywhere && needle && <OrgSearchMore needle={needle} onAll={() => setEverywhere(true)} />}
      {/* What was asked, what was searched, and the way out. Outside the listbox (it holds buttons, not options); ↓ from the field reaches them, ↑ goes back */}
      {!loading && results.length === 0 && (
        <div
          ref={emptyRef}
          style={{ order: 2 }}
          className="search-empty-slot"
          onKeyDown={(e) => {
            if (e.key === "ArrowUp") {
              e.preventDefault();
              input.current?.focus({ preventScroll: true });
            }
          }}
        >
          <SearchEmpty
            query={q.trim()}
            filter={filter}
            onClear={() => {
              setQ("");
              input.current?.focus({ preventScroll: true });
            }}
            onAll={() => {
              setFilter("All"); // i18n-ok: the filter's own name
              input.current?.focus({ preventScroll: true });
            }}
          />
        </div>
      )}
      <SearchFooter
        scope={t("search.scope", {
          count: Object.values(bots).length,
          noun: Object.values(bots).length === 1 ? "bot" : "bots",
        })}
      />
      {resource && (
        <WorkspaceResourceViewer
          resource={
            resource.bot.mainThreadId
              ? { _tag: "workspace-file", threadId: resource.bot.mainThreadId, path: resource.path }
              : null
          }
          title={resource.title}
          onClose={() => setResource(null)}
        />
      )}
    </Modal>
  );
}
