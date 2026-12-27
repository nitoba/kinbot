// The rows of a bot's chat list (grouped chats, the empty hint, the archived part), drawn once for the desktop
// column and the phone's bottom sheet. The column adds the long-press menu and renaming; the sheet only opens a chat.
import { ReserveBadge } from "./ReserveCard"; // (#423)
import { clsx } from "clsx";
import { ArchiveIcon, ChevronRightIcon } from "../../icons";
import { useMemo, type ReactNode } from "react";
import type { BotChats } from "../../lib/kinbot/useBotChats";
import { chatIconKey } from "../../lib/kinbot/chatSheet";
import type { ChatRow } from "../../lib/kinbot/chats";
import { timeAgo } from "../../lib/projects";
import { useApp } from "../../store";
import { isActiveRun, workingPhrases } from "../../lib/transcript";
import type { ChatLive } from "../../lib/kinbot/chatStatus";
import { ShimmerText } from "./Shimmer";
import { TitleMark } from "./ChatRename";
import { keptIn } from "../../lib/kinbot/pause";
import { usePauses } from "../../lib/kinbot/pauseStore";
import { useNaming } from "./useNaming"; // (#293) "Giving it a name…" while the bot answers the first message
import type { Bot, Run } from "../../lib/types";
import { HoldButton, type MenuPoint } from "../ui";
import { enterOnce } from "../../lib/kinbot/enter";
import { CHAT_ICONS } from "./chatIcons";
import { useListMotion } from "./finish";
import { t } from "../../lib/i18n";

export type ChatItemsProps = {
  bot: Bot;
  chats: BotChats;
  onOpen: (threadId: string) => void;
  /** Long-press / right-click on a chat. Without it, a chat only opens. */
  onMenu?: (point: MenuPoint, chat: ChatRow) => void;
  renaming?: string | null;
  onRename?: (chat: ChatRow, title: string) => void;
  /** F2 on a row (#293). */
  onStartRename?: (chat: ChatRow) => void;
  /** What shows when the bot has only its main conversation. The column's one-line hint by default; null for nothing. */
  empty?: ReactNode;
};

export function ChatItems({
  bot,
  chats,
  onOpen,
  onMenu,
  renaming = null,
  onRename,
  onStartRename,
  empty,
}: ChatItemsProps) {
  const { groups, open, archived, selected, lives, showArchived, toggleArchived } = chats;
  const item = (chat: ChatRow, isRenaming: boolean) => (
    <li key={chat.threadId} data-key={chat.threadId} data-unread-chat={chat.archived ? undefined : chat.threadId}>
      <ChatItem
        chat={chat}
        live={lives[chat.threadId]}
        selected={chat.threadId === selected}
        renaming={isRenaming}
        onOpen={() => onOpen(chat.threadId)}
        onMenu={onMenu && ((point) => onMenu(point, chat))}
        onRename={(title) => onRename?.(chat, title)}
        onStartRename={onStartRename && (() => onStartRename(chat))}
      />
    </li>
  );
  return (
    <>
      {groups.map((group) => (
        <section key={group.id} aria-label={group.label}>
          <h3 className="kin-chat-group">{group.label}</h3>
          <ChatRows>{group.chats.map((chat) => item(chat, renaming === chat.threadId))}</ChatRows>
        </section>
      ))}
      {open.length === 0 &&
        (empty === undefined ? (
          <p className="px-2 pt-4 text-[12.5px] leading-5 text-text-subtle">
            {t("chatList.intro", { name: bot.name })}
          </p>
        ) : (
          empty
        ))}
      {archived.length > 0 && (
        <section aria-label={t("chatList.archivedChats")} className="mt-3 border-t border-line pt-2">
          <button
            type="button"
            aria-expanded={showArchived}
            ref={enterOnce}
            onClick={toggleArchived}
            className="kin-chat-item kin-chat-archived"
          >
            <ArchiveIcon size={13} aria-hidden="true" /> <span className="flex-1 text-left">{t("words.archived")}</span>{" "}
            <span className="tabular text-text-subtle">{archived.length}</span>
            <ChevronRightIcon size={13} aria-hidden="true" className="kin-chat-archived-caret" />
          </button>
          {showArchived && <ChatRows>{archived.map((chat) => item(chat, false))}</ChatRows>}
        </section>
      )}
    </>
  );
}

/** A group's rows: one that comes, goes or changes place moves there. */
function ChatRows({ children }: { children: ReactNode }) {
  const list = useListMotion<HTMLUListElement>();
  return (
    <ul ref={list} className="relative flex flex-col gap-0.5">
      {children}
    </ul>
  );
}

/** What the working chat's latest step says ("Searching the web"), read from the thread if the app holds it. */
export function useWorkingPhrase(threadId: string, on: boolean) {
  // Two narrow reads: the row works the phrase out again only when this chat's own runs or items change.
  const runs = useApp((state) =>
    on && state.threadData[threadId]?.loaded ? state.threadData[threadId]!.runs : undefined,
  );
  const items = useApp((state) =>
    on && state.threadData[threadId]?.loaded ? state.threadData[threadId]!.items : undefined,
  );
  return useMemo(() => {
    if (!runs || !items) return null;
    let run: Run | undefined;
    for (const candidate of Object.values(runs))
      if (isActiveRun(candidate) && candidate.status !== "queued" && (!run || candidate.ordinal > run.ordinal))
        run = candidate;
    return workingPhrases(Object.values(items), run?.id ?? null)[0] ?? null;
  }, [runs, items]);
}

const BADGE: Record<string, string> = {
  get approval() {
    return t("chatList.badgeApproval");
  },
  get question() {
    return t("chatList.badgeQuestion");
  },
  get offer() {
    return t("offer.kind");
  },
};

/** The second line of a row: what the chat is doing right now, else its last words. A change cross-fades. */
export function ChatSub({ chat, live, selected }: { chat: ChatRow; live: ChatLive | undefined; selected: boolean }) {
  const working = live?.kind === "working" && !chat.archived;
  const phrase = useWorkingPhrase(chat.threadId, working);
  const kept = usePauses((state) =>
    Object.values(state.bots).some((pause) => pause.phase === "paused" && keptIn(pause, chat.threadId).length > 0),
  );
  if (kept && !chat.archived)
    return (
      <span className="kin-chat-preview flex min-w-0 items-center gap-2 text-[12.5px]" data-live="paused">
        <span className="kin-swap block min-w-0 flex-1 truncate text-warn-text">{t("pause.keptLine")}</span>
        <span className="kin-chat-badge shrink-0 rounded-md bg-warn-bg px-1.5 py-px text-[10.5px] font-semibold text-warn-text">
          {t("pause.badge")}
        </span>
      </span>
    );
  const kind = chat.archived ? null : (live?.kind ?? null);
  const text = working
    ? phrase
      ? `${phrase}…`
      : (live?.line ?? t("words.working"))
    : kind
      ? (live?.line ?? "")
      : chat.preview;
  if (!text) return null;
  const tone =
    kind === "approval" || kind === "question" || kind === "offer" || kind === "plan"
      ? "text-warn-text"
      : kind === "failed"
        ? "text-danger-text"
        : working
          ? "text-success-text"
          : "text-text-subtle";
  return (
    <span className="kin-chat-preview flex min-w-0 items-center gap-2 text-[12.5px]" data-live={kind ?? undefined}>
      <span key={`${kind}:${text}`} className={clsx("kin-swap block min-w-0 flex-1 truncate", tone)}>
        {working ? <ShimmerText className="kin-chat-live">{text}</ShimmerText> : text}
      </span>
      {kind && BADGE[kind] && (
        <span className="kin-chat-badge shrink-0 rounded-md bg-warn-bg px-1.5 py-px text-[10.5px] font-semibold text-warn-text">
          {BADGE[kind]}
        </span>
      )}
      {!chat.archived && <ReserveBadge threadId={chat.threadId} />}
      {!kind && live?.unread && !chat.archived && !selected && (
        <span role="img" aria-label={t("words.unread")} className="kin-count size-2 shrink-0 rounded-full bg-bot" />
      )}
    </span>
  );
}

function ChatItem({
  chat,
  live,
  selected,
  renaming,
  onOpen,
  onMenu,
  onRename,
  onStartRename,
}: {
  chat: ChatRow;
  live: ChatLive | undefined;
  selected: boolean;
  renaming: boolean;
  onOpen: () => void;
  onMenu?: (point: MenuPoint) => void;
  onRename: (title: string) => void;
  onStartRename?: () => void;
}) {
  const naming = useNaming(chat, live);
  const Icon = CHAT_ICONS[chatIconKey(chat)];
  const tone = chat.archived ? undefined : live?.kind;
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
          aria-label={t("chatList.chatName")}
          defaultValue={chat.title}
          autoFocus
          maxLength={120}
          onBlur={(event) => onRename(event.currentTarget.value.trim())}
          onKeyDown={(event) => {
            if (event.key === "Escape") onRename("");
          }}
          className="min-w-0 flex-1 rounded-md border border-focus bg-chat px-2 py-1 text-[13.5px] text-fg outline-none"
        />
      </form>
    );
  const className = clsx(
    "kin-chat-item flex w-full items-start gap-2.5 rounded-xl px-2 py-2 text-left",
    selected && "is-selected",
  );
  const body: ReactNode = (
    <>
      <span
        className={clsx("kin-chat-icon mt-0.5 grid size-7 shrink-0 place-items-center", selected && "bg-bot-bg")}
        data-tone={tone}
      >
        <Icon size={15} aria-hidden="true" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span
            className={clsx(
              "kin-chat-title kf-two min-w-0 flex-1 truncate text-[13.5px] font-medium",
              chat.archived ? "text-muted" : "text-fg",
            )}
          >
            {naming ? <ShimmerText>{t("chatName.naming")}</ShimmerText> : chat.title}
          </span>
          {!naming && !chat.main && <TitleMark threadId={chat.threadId} className="self-center" />}
          {!(live?.kind === "working" && !chat.archived) && (
            <span className="kin-chat-time tabular shrink-0 text-[11px] text-text-subtle">{timeAgo(chat.at)}</span>
          )}
        </span>
        <ChatSub chat={chat} live={live} selected={selected} />
      </span>
    </>
  );
  const current = selected ? "page" : undefined;
  return onMenu ? (
    <HoldButton
      type="button"
      ref={enterOnce}
      onClick={onOpen}
      onMenu={onMenu}
      onKeyDown={(event) => {
        if (event.key === "F2" && onStartRename && !chat.main && !chat.archived) {
          event.preventDefault();
          onStartRename();
        }
      }}
      aria-current={current}
      className={className}
    >
      {body}
    </HoldButton>
  ) : (
    <button type="button" ref={enterOnce} onClick={onOpen} aria-current={current} className={className}>
      {body}
    </button>
  );
}
