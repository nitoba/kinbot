// fork: the top of the conversation on a wide screen (frame 01 · Conversation): "Atlas › Production server ▾" with the
// title opening the chat switcher, then the chips (the thread's model and effort, the subagents running now), Open
// computer and the details toggle. The details panel is closed until this toggle (or the bot's ⋯ menu) opens it.
import { clsx } from "clsx";
import { Archive, ChevronDown, ChevronRight, Cpu, GitBranch, Monitor, PanelRight } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { openDialog, setDetailsOpen, useApp } from "../../store";
import { modelChip, runningSubagents, subagentLabel } from "../../lib/fork/chatStatus";
import { NEW_CHAT_TITLE } from "../../lib/fork/chats";
import { usePresence } from "../../lib/fork/presence";
import { threadTarget } from "../../lib/t3";
import type { Bot } from "../../lib/types";
import { MachineBadge } from "../MachineBadge";
import { ChatSwitcher } from "./ChatSwitcher";
import { ShimmerText } from "./Shimmer";

/** A chip that arrives and leaves with the thread's facts; `children` change in place when its text does. */
function Chip({
  show,
  tone,
  title,
  children,
}: {
  show: boolean;
  tone: "quiet" | "live" | "warn";
  title?: string;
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
        "kin-chip inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md px-2 text-[12px] leading-none whitespace-nowrap",
        tone === "live"
          ? "bg-success-bg text-success-text"
          : tone === "warn"
            ? "bg-fill-1 text-muted"
            : "bg-fill-1 font-mono text-muted",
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
  const providers = useApp((state) => state.providers);
  const [switching, setSwitching] = useState(false);
  const titleButton = useRef<HTMLButtonElement>(null);
  const main = !!threadId && threadId === bot.mainThreadId;
  const title = main ? "Main" : shell?.title || NEW_CHAT_TITLE;
  const model = modelChip(shell?.modelSelection, providers);
  const subagents = runningSubagents(threads, threadId);
  // While the chip leaves, it keeps the last count it showed.
  const [shownSubagents, setShownSubagents] = useState(subagents);
  if (subagents > 0 && subagents !== shownSubagents) setShownSubagents(subagents);
  const live = working && !statusText;
  const environmentId = threadId ? threadTarget(threadId).environmentId : undefined;
  return (
    <header className="kin-conv-head chat-header flex h-16 shrink-0 items-center gap-3 border-b border-line bg-chat px-5">
      <nav aria-label="Conversation" className="flex min-w-0 flex-1 items-center gap-1.5 text-[13.5px]">
        <span className="shrink-0 text-muted">{bot.name}</span>
        <ChevronRight size={13} aria-hidden="true" className="shrink-0 text-text-subtle" />
        <button
          ref={titleButton}
          type="button"
          aria-haspopup="dialog"
          aria-expanded={switching}
          onClick={() => setSwitching(true)}
          title="Switch chat"
          className="chat-title kin-crumb flex min-w-0 items-center gap-1 rounded-md px-1.5 py-1 font-semibold text-fg hover:bg-hover"
        >
          <span className="truncate">{title}</span>
          <ChevronDown size={14} aria-hidden="true" className="kin-crumb-caret shrink-0 text-muted" />
          <span className="sr-only">, switch chat</span>
        </button>
        {environmentId && <MachineBadge environmentId={environmentId} />}
        {(live || statusText) && (
          <span key={live ? "live" : statusText} className="kin-swap chat-status truncate pl-1 text-[12px] text-muted">
            {live ? <ShimmerText>Working…</ShimmerText> : statusText}
          </span>
        )}
      </nav>
      <div className="flex shrink-0 items-center gap-2">
        {shell?.archivedAt && (
          <Chip show tone="warn">
            <Archive size={12} aria-hidden="true" /> Archived
          </Chip>
        )}
        <Chip show={!!model} tone="quiet" title="Model and reasoning effort for this chat">
          <Cpu size={12} aria-hidden="true" /> {model}
        </Chip>
        <Chip show={subagents > 0} tone="live">
          <GitBranch size={12} aria-hidden="true" />
          <span key={shownSubagents} className="kin-count">
            {subagentLabel(shownSubagents)}
          </span>
        </Chip>
        <button
          type="button"
          title="Open computer"
          aria-label="Open computer"
          onClick={() => openDialog({ kind: "computer", slug: bot.slug })}
          className="chat-computer grid size-8 place-items-center rounded-lg text-muted hover:bg-hover hover:text-fg"
        >
          <Monitor size={16} aria-hidden="true" />
        </button>
        <button
          type="button"
          aria-pressed={detailsOpen}
          aria-label={detailsOpen ? "Hide details" : "Show details"}
          title={detailsOpen ? "Hide details" : "Show details"}
          onClick={() => setDetailsOpen(!detailsOpen)}
          className={clsx(
            "kin-details-toggle grid h-8 w-11 place-items-center rounded-lg border border-line hover:bg-hover hover:text-fg",
            detailsOpen ? "bg-active text-fg" : "text-muted",
          )}
        >
          <PanelRight size={16} aria-hidden="true" />
        </button>
      </div>
      {switching && <ChatSwitcher bot={bot} returnFocus={titleButton} onClose={() => setSwitching(false)} />}
    </header>
  );
}
