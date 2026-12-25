// One chat of the All chats list: the bot's face (a checkbox while selecting), the title, the bot's name and the
// last words, what the chat is doing, and when. A search shows the lines it found under the title.
import { clsx } from "clsx";
import {
  ArchiveIcon,
  CheckIcon,
  CircleHelpIcon,
  HandIcon,
  HourglassIcon,
  MessageSquareIcon,
  TriangleAlertIcon,
} from "../../icons";
import type { CSSProperties, ReactNode } from "react";
import { rowTime, type AllChatRow, type ChatState } from "../../lib/kinbot/allChats";
import { botTokens } from "../../lib/kinbot/botTokens";
import { excerpt } from "../../lib/kinbot/chatSearch";
import type { Bot } from "../../lib/types";
import { faceStatusOf } from "../../lib/kinbot/faceBadge";
import { StatusFace } from "./StatusFace";
import { HoldButton, type MenuPoint } from "../ui";
import { Highlight } from "./Highlight";
import { TitleMark } from "./ChatRename"; // (#293) Whose name it is
import { enterOnce } from "../../lib/kinbot/enter";
import { t } from "../../lib/i18n";

const PILL: Record<ChatState | "archived", { label: string; className: string; icon: ReactNode }> = {
  running: {
    get label() {
      return t("words.running");
    },
    className: "bg-success-bg text-success-text",
    icon: <span className="kin-live-dot size-1.5 rounded-full bg-current" />,
  },
  approval: {
    get label() {
      return t("words.approval");
    },
    className: "bg-warn-bg text-warn-text",
    icon: <HandIcon size={12} />,
  },
  question: {
    get label() {
      return t("words.question");
    },
    className: "bg-warn-bg text-warn-text",
    icon: <CircleHelpIcon size={12} />,
  },
  failed: {
    get label() {
      return t("words.failed");
    },
    className: "bg-danger-bg text-danger-text",
    icon: <TriangleAlertIcon size={12} />,
  },
  plan: {
    get label() {
      return t("reserve.waitLine");
    },
    className: "bg-warn-bg text-warn-text",
    icon: <HourglassIcon size={12} />,
  },
  archived: {
    get label() {
      return t("words.archivedOne");
    },
    className: "bg-fill-1 text-muted",
    icon: <ArchiveIcon size={12} />,
  },
};

const matches = (count: number) => t("memSearch.matches", { count });

export function StatePill({ kind }: { kind: ChatState | "archived" }) {
  const pill = PILL[kind];
  return (
    // Keyed on the kind: a chat that goes from Running to Approval pops a new chip in.
    <span
      key={kind}
      data-state={kind}
      className={clsx(
        "kin-state-chip kin-tag inline-flex h-6 items-center gap-1.5 rounded-lg px-2.5 text-[12px] font-medium whitespace-nowrap",
        pill.className,
      )}
    >
      <span aria-hidden="true" className="grid place-items-center">
        {pill.icon}
      </span>
      {pill.label}
    </span>
  );
}

/** A quick action on a row's hover: rename, pin, archive (reopen and delete on an archived one). */
export type RowAction = {
  id: string;
  label: string;
  icon: ReactNode;
  danger?: boolean;
  disabled?: boolean;
  run: () => void;
};

export type RowProps = {
  row: AllChatRow;
  bot: Bot;
  now: number;
  narrow: boolean;
  /** The row the keys are on (its preview is open on a wide screen). */
  cursor: boolean;
  selecting: boolean;
  checked: boolean;
  /** A row that just came back or moved: lit for a moment in the bot's colour. */
  flash: boolean;
  /** What a search found in this chat. */
  found?: { query: string; count: number; snippets: readonly string[] };
  renaming: boolean;
  onPick: (event: { shiftKey: boolean }) => void;
  onOpen: () => void;
  onToggle: (event: { shiftKey: boolean }) => void;
  onMenu: (point: MenuPoint) => void;
  onRename: (title: string) => void;
  /** What the row's hover buttons do; none for the main conversation and on a phone. */
  actions?: readonly RowAction[];
};

export function AllChatRowItem(props: RowProps) {
  const { row, bot, now, narrow, cursor, selecting, checked, flash, found, renaming } = props;
  const style: CSSProperties = botTokens(bot.color);
  const pill = row.archived ? "archived" : row.state;
  const time = rowTime(row.at, now);
  const preview = row.empty ? t("words.noMessages") : row.preview;
  const inlineBot = !!found && found.snippets.length > 0;
  const face = (
    <StatusFace
      bot={bot}
      status={row.archived ? "idle" : faceStatusOf(row.state)}
      size={38}
      threadId={row.threadId}
      badgeSilent
    />
  );
  const box = (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={t("words.selectNamed", { title: row.title })}
      onClick={(event) => {
        event.stopPropagation();
        props.onToggle(event);
      }}
      className={clsx("grid shrink-0 place-items-center", "size-11")}
    >
      <span
        className={clsx(
          "grid size-[18px] place-items-center rounded-[6px] border-[1.5px] transition-colors",
          checked ? "all-tick" : "border-line-strong",
        )}
      >
        {checked && <CheckIcon size={11} aria-hidden="true" />}
      </span>
    </button>
  );
  if (renaming)
    return (
      <form
        onSubmit={(event) => {
          event.preventDefault();
          props.onRename(String(new FormData(event.currentTarget).get("title") ?? "").trim());
        }}
        className="kin-all-row gap-3 bg-active"
      >
        {face}
        <input
          name="title"
          aria-label={t("words.chatName")}
          defaultValue={row.title}
          autoFocus
          maxLength={120}
          onBlur={(event) => props.onRename(event.currentTarget.value.trim())}
          onKeyDown={(event) => {
            if (event.key === "Escape") props.onRename("");
          }}
          className="min-w-0 flex-1 rounded-md border border-focus bg-chat px-2 py-1 text-[13.5px] text-fg outline-none"
        />
      </form>
    );
  return (
    <div
      style={style}
      data-chat-row={row.threadId}
      data-lit={cursor ? "" : undefined}
      data-state={row.archived ? undefined : (row.state ?? undefined)}
      ref={enterOnce}
      className={clsx("kin-all-row group relative", (cursor || checked) && "bg-active", flash && "kin-flash")}
    >
      {selecting ? (
        <>
          {box}
          {face}
        </>
      ) : (
        <span className="relative grid shrink-0 place-items-center" style={{ width: 44, height: 44 }}>
          <span className={clsx(!narrow && "group-hover:opacity-0 group-focus-within:opacity-0")}>{face}</span>
          {!narrow && (
            <span className="absolute inset-0 hidden place-items-center group-hover:grid group-focus-within:grid">
              {box}
            </span>
          )}
        </span>
      )}
      <HoldButton
        type="button"
        id={`chat-${row.threadId}`}
        data-row=""
        aria-current={cursor || undefined}
        aria-label={`${row.title}, ${row.botName}`}
        onMenu={props.onMenu}
        onClick={(event) => (selecting ? props.onToggle(event) : narrow ? props.onOpen() : props.onPick(event))}
        onDoubleClick={() => !selecting && props.onOpen()}
        className="flex min-h-[62px] min-w-0 flex-1 items-center gap-3 rounded-xl py-2 pr-1.5 text-left"
      >
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-baseline gap-2">
            <span
              className={clsx(
                "kf-two truncate text-[14px] leading-5",
                row.unread ? "font-semibold" : "font-medium",
                row.archived ? "text-muted" : "text-fg",
              )}
            >
              {found ? <Highlight text={row.title} query={found.query} /> : row.title}
            </span>
            {!row.main && <TitleMark threadId={row.threadId} className="self-center" />}
            {/* A search result names its bot beside the title, then lists the lines it found below. */}
            {inlineBot && (
              <span className="max-w-[65%] shrink-0 truncate font-display text-[12px] font-semibold text-bot-text">
                {row.botName}
              </span>
            )}
            {found && row.archived && <StatePill kind="archived" />}
          </span>
          {!inlineBot && (
            <span className="kf-meta flex min-w-0 items-baseline gap-1.5 text-[12.5px] leading-5">
              <span className="max-w-[65%] shrink-0 truncate font-display font-semibold text-bot-text">
                {row.botName}
              </span>
              {found && row.archived && <StatePill kind="archived" />}
              <span
                className={clsx(
                  "min-w-0 truncate",
                  row.state === "approval" || row.state === "question" ? "text-warn-text" : "text-muted",
                )}
              >
                · {preview}
              </span>
            </span>
          )}
          {narrow &&
            (found && found.count > 0 ? (
              <span className="mt-0.5 block text-[11.5px] text-muted">{matches(found.count)}</span>
            ) : pill ? (
              <span className="mt-0.5 block">
                <StatePill kind={pill} />
              </span>
            ) : null)}
        </span>
        {!narrow && (
          <span className="flex shrink-0 items-center justify-end">
            {found && found.count > 0 ? (
              <span className="tabular text-[12px] text-muted">{matches(found.count)}</span>
            ) : pill ? (
              <StatePill kind={pill} />
            ) : row.unread ? (
              <span role="img" aria-label={t("words.unread")} className="size-2 rounded-full bg-bot" />
            ) : null}
          </span>
        )}
        <span className="kin-row-time tabular w-[84px] shrink-0 text-right text-[12px] text-muted max-md:w-auto">
          {narrow && row.unread && (
            <span
              role="img"
              aria-label={t("words.unread")}
              className="mr-1.5 inline-block size-2 rounded-full bg-bot align-middle"
            />
          )}
          {time}
        </span>
      </HoldButton>
      {!narrow && !selecting && !!props.actions?.length && (
        <span role="group" aria-label={t("words.actionsFor", { title: row.title })} className="kin-row-actions">
          {props.actions.map((action) => (
            <button
              key={action.id}
              type="button"
              title={action.label}
              aria-label={`${action.label}: ${row.title}`}
              disabled={action.disabled}
              onClick={() => action.run()}
              className={clsx(
                "grid size-7 place-items-center rounded-md hover:bg-fill-2 disabled:opacity-40",
                action.danger ? "text-danger-text" : "text-muted hover:text-fg",
              )}
            >
              {action.icon}
            </button>
          ))}
        </span>
      )}
    </div>
  );
}

/** A search hit: the row, then the lines T3 found with the match lit, and how many matches the chat has. */
export function FoundLines({ query, snippets }: { query: string; snippets: readonly string[] }) {
  if (!snippets.length) return null;
  return (
    <ul className="flex flex-col gap-1.5 pr-3 pb-3 pl-[68px] text-[12.5px] leading-5 text-muted">
      {snippets.slice(0, 2).map((snippet, index) => (
        <li key={index} className="flex items-start gap-2">
          <MessageSquareIcon size={12} aria-hidden="true" className="mt-[5px] shrink-0 text-text-subtle" />
          <span className="line-clamp-2 min-w-0">
            <Highlight text={excerpt(snippet, query)} query={query} />
          </span>
        </li>
      ))}
    </ul>
  );
}
