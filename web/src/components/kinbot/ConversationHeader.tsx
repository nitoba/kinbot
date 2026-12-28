// The top of the conversation on a wide screen (frame 01 · Conversation): "Atlas › Production server ▾" with the
// title opening the chat switcher, then the chips (the subagents running now; the model is in the composer), Open
// computer and the details toggle. The details panel is closed until this toggle (or the bot's ⋯ menu) opens it.
import { useCut } from "../../lib/kinbot/cutAnswer";
import { ReserveChip, useReserveModel } from "./ReserveCard"; // (#423)
import { clsx } from "clsx";
import {
  ArchiveIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  GitBranchIcon,
  MonitorIcon,
  PanelRightIcon,
  PencilIcon,
  SquarePenIcon,
} from "../../icons";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { openDialog, setDetailsOpen, toast, useApp } from "../../store";
import { botTextColor } from "../../lib/character";
import { botTokens } from "../../lib/kinbot/botTokens";
import { createChat } from "../../lib/kinbot/chatActions";
import { t } from "../../lib/i18n";
import { chatLive, phoneLine, runningSubagents, subagentLabel } from "../../lib/kinbot/chatStatus";
import { chatTitle } from "../../lib/kinbot/chats";
import { usePauseOf } from "../../lib/kinbot/usePause";
import { usePresence } from "../../lib/kinbot/presence";
import { threadTarget } from "../../lib/t3";
import type { Bot } from "../../lib/types";
import { MachineBadge } from "../MachineBadge";
import { ActivityAvatar } from "../ActivityAvatar";
import { ChatSwitcher } from "./ChatSwitcher";
import { InlineRename, useRename } from "./ChatRename"; // (#293) Rename here: the pencil, a double click, F2
import { ChatContextMeter } from "./ContextMeter"; // #65
import { FocusButton } from "./FocusButton";
import { DevServerChip } from "./DevServerChip"; // #89
import { Spinner } from "./Shimmer";

/** A chip that arrives and leaves with the thread's facts; `children` change in place when its text does. */
function Chip({
  show,
  tone,
  title,
  className,
  children,
}: {
  show: boolean;
  tone: "quiet" | "live" | "warn";
  title?: string;
  className?: string;
  children: ReactNode;
}) {
  const { mounted, leaving } = usePresence(show);
  if (!mounted) return null;
  return (
    <span
      title={title}
      data-leaving={leaving ? "" : undefined}
      data-tone={tone}
      className={clsx(
        "kin-fact", // conversation.css, "The facts at the top"
        className,
      )}
    >
      {children}
    </span>
  );
}

export function ConversationHeader({
  bot,
  threadId,
  working,
  statusText,
}: {
  bot: Bot;
  threadId: string | null | undefined;
  /** A run is going on right now: the title carries the live "Working…". */
  working: boolean;
  /** Offline or a saved copy, when the page is not live. */
  statusText: string;
}) {
  const detailsOpen = useApp((state) => state.detailsOpen);
  const shell = useApp((state) => (threadId ? state.threads[threadId] : undefined));
  const threads = useApp((state) => state.threads);
  const [switching, setSwitching] = useState(false);
  const [editing, setEditing] = useState(false);
  const titleButton = useRef<HTMLButtonElement>(null);
  const opening = useRef<number | undefined>(undefined);
  const rename = useRename();
  const main = !!threadId && threadId === bot.mainThreadId;
  const title = main ? t("words.main") : chatTitle(shell?.title);
  // The main conversation keeps its name; a chat can be renamed from here.
  const canRename = !!threadId && !main && !!shell;
  useEffect(() => () => window.clearTimeout(opening.current), []);
  const subagents = runningSubagents(threads, threadId);
  // While the chip leaves, it keeps the last count it showed.
  const [shownSubagents, setShownSubagents] = useState(subagents);
  if (subagents > 0 && subagents !== shownSubagents) setShownSubagents(subagents);
  const live = working && !statusText;
  const environmentId = threadId ? threadTarget(threadId).environmentId : undefined;
  return (
    <header className="kin-conv-head flex h-[54px] shrink-0 items-center gap-3 px-5">
      <nav aria-label={t("words.conversation")} className="flex min-w-0 flex-1 items-center gap-1.5 text-[13.5px]">
        <span className="kin-conv-bot min-w-[3ch] truncate text-muted">{bot.name}</span>
        <ChevronRightIcon size={13} aria-hidden="true" className="shrink-0 text-text-subtle" />
        {editing && canRename ? (
          <InlineRename
            value={shell?.title || title}
            label={t("chatName.renameHeader")}
            className="kin-crumb-rename"
            onDone={(next) => {
              setEditing(false);
              if (next !== null) rename(threadId!, shell?.title ?? "", next);
              requestAnimationFrame(() => titleButton.current?.focus());
            }}
          />
        ) : (
          <span className="kin-crumb-wrap" data-renamable={canRename ? "" : undefined}>
            <button
              ref={titleButton}
              type="button"
              aria-haspopup="dialog"
              aria-expanded={switching}
              onClick={(event) => {
                // A double click renames, so a single one waits a moment to see whether a second comes. A key press doesn't wait.
                if (!canRename || event.detail === 0) return setSwitching(true);
                if (event.detail > 1) return;
                window.clearTimeout(opening.current);
                opening.current = window.setTimeout(() => setSwitching(true), 220);
              }}
              onDoubleClick={() => {
                if (!canRename) return;
                window.clearTimeout(opening.current);
                setEditing(true);
              }}
              onKeyDown={(event) => {
                if (event.key === "F2" && canRename) {
                  event.preventDefault();
                  setEditing(true);
                }
              }}
              title={t("words.switchChat")}
              className="kin-crumb flex min-w-0 items-center gap-1.5 rounded-lg px-2 py-1 font-semibold text-fg hover:bg-hover"
            >
              <span className="truncate">{title}</span>
              <ChevronDownIcon size={14} aria-hidden="true" className="kin-crumb-caret shrink-0 text-muted" />
              <span className="sr-only">{t("words.switchChatSr")}</span>
            </button>
            {canRename && (
              <button
                type="button"
                className="kin-crumb-pencil"
                aria-label={t("chatName.renameHeader")}
                title={t("chatName.renameHeader")}
                onClick={() => setEditing(true)}
              >
                <PencilIcon size={13} aria-hidden="true" />
              </button>
            )}
          </span>
        )}
        {environmentId && <MachineBadge environmentId={environmentId} />}
        {(live || statusText) && (
          <span
            key={live ? "live" : statusText}
            className="kin-swap kin-conv-status truncate pl-1 text-[12px] text-muted"
          >
            {/* Still: the one loading line is the conversation's */}
            {live ? <span className="text-success-text">{t("chat.line.working")}</span> : statusText}
          </span>
        )}
      </nav>
      <div className="flex shrink-0 items-center gap-2">
        {shell?.archivedAt && (
          <Chip show tone="warn">
            <ArchiveIcon size={12} aria-hidden="true" /> {t("words.archivedOne")}
          </Chip>
        )}
        <Chip show={subagents > 0} tone="live" title={t("chip.helpersWorkingTitle", { count: shownSubagents })}>
          <GitBranchIcon size={12} aria-hidden="true" />
          <span key={shownSubagents} className="kin-count">
            {subagentLabel(shownSubagents)}
          </span>
        </Chip>
        <ReserveChip threadId={threadId} />
        <DevServerChip bot={bot} />
        <ChatContextMeter bot={bot} threadId={threadId} />
        <button
          type="button"
          title={t("words.openComputer")}
          aria-label={t("words.openComputer")}
          onClick={() => openDialog({ kind: "computer", slug: bot.slug })}
          className="kin-conv-computer kin-head-btn"
        >
          <MonitorIcon size={16} aria-hidden="true" />
        </button>
        <FocusButton />
        <button
          type="button"
          aria-pressed={detailsOpen}
          aria-label={detailsOpen ? t("words.hideDetails") : t("words.showDetails")}
          title={detailsOpen ? t("words.hideDetails") : t("words.showDetails")}
          onClick={() => setDetailsOpen(!detailsOpen)}
          className="kin-details-toggle kin-head-btn"
        >
          <PanelRightIcon size={16} aria-hidden="true" />
        </button>
      </div>
      {switching && <ChatSwitcher bot={bot} returnFocus={titleButton} onClose={() => setSwitching(false)} />}
    </header>
  );
}

/**
 * The top of the conversation on a phone (frame 02): back, the bot's face wearing its status, the chat's own title
 * ("Production server ▾", a tap opens the switcher) over "Atlas · waits for you", and New chat in the bot's colour.
 * The face opens the bot's details, where Open computer is.
 */
export function PhoneHeader({
  bot,
  identity,
  threadId,
  status,
  statusText,
  onBack,
}: {
  bot: Bot;
  identity: Pick<Bot, "shape" | "color" | "avatarImage" | "name">;
  threadId: string | null | undefined;
  /** The bot's status for the face (the same one every surface reads). */
  status: string;
  /** Offline or a saved copy, when the page is not live. */
  statusText: string;
  onBack?: () => void;
}) {
  const shell = useApp((state) => (threadId ? state.threads[threadId] : undefined));
  const [switching, setSwitching] = useState(false);
  const [creating, setCreating] = useState(false);
  const titleButton = useRef<HTMLButtonElement>(null);
  const main = !!threadId && threadId === bot.mainThreadId;
  const title = main ? t("words.main") : chatTitle(shell?.title);
  // There is room for a word: until when is in the card at the end of the chat.
  const pause = usePauseOf(bot.slug);
  const held = pause?.phase === "paused" ? t(pause.finishing.length ? "pause.headFinishing" : "pause.headPaused") : "";
  const reserve = useReserveModel(threadId);
  const cut = useCut(threadId);
  const line =
    statusText ||
    held ||
    (cut && t("cut.phoneLine")) ||
    phoneLine(chatLive(shell)) ||
    (reserve && t("reserve.phoneLine"));
  const startChat = async () => {
    if (creating) return;
    setCreating(true);
    try {
      await createChat(bot);
    } catch (error) {
      toast(error instanceof Error ? error.message : t("words.newChatFailed"));
    } finally {
      setCreating(false);
    }
  };
  return (
    <header className="kin-phone-head flex h-16 shrink-0 items-center gap-1.5 px-2" style={botTokens(bot.color)}>
      {onBack && (
        <button
          type="button"
          aria-label={t("words.back")}
          onClick={onBack}
          className="grid size-11 shrink-0 place-items-center rounded-full text-fg hover:bg-hover"
        >
          <ChevronLeftIcon size={24} aria-hidden="true" />
        </button>
      )}
      <button
        type="button"
        aria-label={t("words.detailsFor", { name: bot.name })}
        onClick={() => setDetailsOpen(true)}
        className="grid size-11 shrink-0 place-items-center rounded-full"
      >
        <ActivityAvatar
          threadId={threadId}
          status={status}
          shape={identity.shape}
          color={identity.color}
          picture={identity.avatarImage}
          size={36}
          badge
          workPose
          badgeSilent
        />
      </button>
      <button
        ref={titleButton}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={switching}
        onClick={() => setSwitching(true)}
        className="kin-crumb flex min-h-11 min-w-0 flex-1 flex-col justify-center rounded-lg px-1.5 text-left hover:bg-hover"
      >
        <span className="flex min-w-0 items-center gap-1 text-[15px] leading-5 font-semibold text-fg">
          <span className="truncate">{title}</span>
          <ChevronDownIcon size={15} aria-hidden="true" className="kin-crumb-caret shrink-0 text-muted" />
          <span className="sr-only">{t("words.switchChatSr")}</span>
        </span>
        <span className="flex min-w-0 items-center gap-1 text-[12px] leading-4 text-muted">
          <span className="kin-phone-bot truncate font-semibold" style={{ color: botTextColor(bot.color) }}>
            {bot.name}
          </span>
          {line && (
            <span key={line} className="kin-swap kin-conv-status max-w-[80%] shrink-0 truncate">
              <span className="kin-phone-dot">· </span>
              {line}
            </span>
          )}
        </span>
      </button>
      <ChatContextMeter bot={bot} threadId={threadId} />
      <button
        type="button"
        aria-label={t("words.newChat")}
        title={t("words.newChat")}
        disabled={creating || !bot.projectId}
        aria-busy={creating}
        onClick={() => void startChat()}
        className="kin-phone-new grid size-11 shrink-0 place-items-center rounded-xl bg-bot-bg text-bot-text disabled:opacity-60"
      >
        {creating ? <Spinner size={14} /> : <SquarePenIcon size={18} aria-hidden="true" />}
      </button>
      {switching && <ChatSwitcher bot={bot} returnFocus={titleButton} onClose={() => setSwitching(false)} />}
    </header>
  );
}
