// fork: the pieces of the Needs you page that only draw (header, rows, the context bar, the bot's last message, the
// reply box, the key hints). NeedsYou.tsx keeps the page's state and keys. Frames: g9JD5T, Uu6TU, Mb3DK, PVCls.
import { clsx } from "clsx";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ArrowUpRight,
  CircleHelp,
  Hand,
  MessageSquare,
  Shield,
  TriangleAlert,
} from "lucide-react";
import { type RefObject, useState } from "react";
import { botTokens } from "../../lib/fork/botTokens";
import { replyDeclines } from "../../lib/fork/needsDetail";
import { keyHints, type NeedsItem, type NeedsKind, type requestInfo } from "../../lib/fork/needsYou";
import { chatDraft } from "../../lib/chatDrafts";
import { timeAgo } from "../../lib/projects";
import { respondRequest, toast } from "../../store";
import { StatusFace } from "./StatusFace";

export const KIND_LABEL = { approval: "Approval", question: "Question", failed: "Failed" } as const;
export const DEFAULT_TITLE = {
  approval: "Wants your approval",
  question: "Has a question",
  failed: "Run failed",
} as const;
const KIND_ICON = { approval: Shield, question: CircleHelp, failed: TriangleAlert } as const;

export const domId = (id: string) => `needs-${id}`;

/** The hand tile of the header: amber, because the hand always means something is waiting on you. */
export function HandTile({ size = 40 }: { size?: number }) {
  return (
    <span
      aria-hidden="true"
      style={{ width: size, height: size }}
      className="kin-hand-tile grid shrink-0 place-items-center rounded-xl bg-warn-bg text-warn-text"
    >
      <Hand size={Math.round(size * 0.5)} />
    </span>
  );
}

export function PageHeader({ narrow, onBack, total }: { narrow: boolean; onBack: () => void; total: number }) {
  return (
    <header className="shrink-0 px-4 pt-3 pb-3">
      <div className="flex items-center gap-3">
        {narrow && (
          <button
            className="-ml-2 grid size-11 place-items-center rounded-full hover:bg-hover"
            aria-label="Back"
            onClick={onBack}
          >
            <ArrowLeft size={20} aria-hidden="true" />
          </button>
        )}
        <HandTile />
        <div className="min-w-0">
          <h1 className="font-display text-[20px] leading-6 font-semibold">Needs you</h1>
          <p className="text-[12.5px] text-muted" aria-live="polite">
            {total ? `${total} ${total === 1 ? "thing is" : "things are"} waiting on you` : "Nothing is waiting on you"}
          </p>
        </div>
      </div>
    </header>
  );
}

/** The kind as a small badge at the face's bottom-right: a shield, a question mark or a warning. It pops when the kind changes. */
export function KindBadge({ kind, size = 16 }: { kind: NeedsKind; size?: number }) {
  const Icon = KIND_ICON[kind];
  return (
    <span
      key={kind}
      aria-hidden="true"
      data-kind={kind}
      style={{ width: size, height: size }}
      className="kin-kind-badge kin-tag absolute -right-1 -bottom-1 grid place-items-center rounded-full"
    >
      <Icon size={Math.round(size * 0.62)} strokeWidth={2.4} />
    </span>
  );
}

export function KindFace({ item, size }: { item: Pick<NeedsItem, "bot" | "kind">; size: number }) {
  return (
    <span className="relative shrink-0" style={{ width: size, height: size }}>
      <StatusFace bot={item.bot} status={item.kind === "failed" ? "failed" : "waiting"} size={size} badge={false} />
      <KindBadge kind={item.kind} size={Math.max(14, Math.round(size * 0.46))} />
    </span>
  );
}

export function NeedsRow({
  item,
  now,
  selected,
  info,
  onPick,
}: {
  item: NeedsItem;
  now: number;
  selected: boolean;
  info: ReturnType<typeof requestInfo>;
  onPick: () => void;
}) {
  return (
    <li role="presentation" style={botTokens(item.bot.color)}>
      <button
        type="button"
        id={domId(item.id)}
        role="option"
        aria-selected={selected}
        data-kind={item.kind}
        onClick={onPick}
        className={clsx(
          "kin-needs-row flex min-h-14 w-full min-w-0 items-start gap-2.5 rounded-xl px-2.5 py-2 text-left focus-visible:outline-2 focus-visible:outline-focus",
          selected ? "bg-active" : "hover:bg-hover",
        )}
      >
        <KindFace item={item} size={32} />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-baseline gap-1.5 text-[12.5px] leading-[18px] text-muted">
            <span className="shrink-0 font-display font-semibold text-bot-text">{item.bot.name}</span>
            <span className="min-w-0 flex-1 truncate">· {item.thread}</span>
            <time dateTime={item.at} className="tabular shrink-0">
              {timeAgo(item.at, now)}
            </time>
          </span>
          <span className="block truncate text-[13.5px] leading-5">
            <span className="sr-only">{KIND_LABEL[item.kind]}: </span>
            {info?.title ?? DEFAULT_TITLE[item.kind]}
          </span>
          {info?.detail && (
            <span
              className={clsx(
                "block truncate text-[12.5px] leading-[18px] text-muted",
                item.kind === "approval" && "font-mono text-[12px]",
              )}
            >
              {info.detail}
            </span>
          )}
        </span>
      </button>
    </li>
  );
}

function Key({ children }: { children: string }) {
  return (
    <kbd className="rounded-md border border-line bg-fill-1 px-1.5 py-0.5 font-mono text-[11px] text-fg">
      {children}
    </kbd>
  );
}

/** Only keys that do something now: ↵ and Esc approve and decline while an approval waits here, else open and back. */
export function KeyHints({ approving }: { approving: boolean }) {
  return (
    <footer className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-line px-4 py-2.5 text-[12px] text-muted">
      {keyHints(approving).map(({ key, label }) => (
        <span key={`${key}:${label}`} className="kin-swap flex items-center gap-1.5">
          <Key>{key}</Key> {label}
        </span>
      ))}
    </footer>
  );
}

const arrowButton =
  "grid shrink-0 place-items-center rounded-lg border border-line text-muted hover:bg-hover hover:text-fg disabled:opacity-40 size-9 max-sm:size-11";

/** The bar above the detail: ↑ ↓ and "1 of 6", then Open chat. On a phone it carries Back and the hand tile too. */
export function DetailBar({
  narrow,
  position,
  total,
  onBack,
  onStep,
  onOpen,
}: {
  narrow: boolean;
  position: number;
  total: number;
  onBack: () => void;
  onStep: (key: "next" | "previous") => void;
  onOpen: () => void;
}) {
  const arrows = (
    <>
      <button
        type="button"
        className={arrowButton}
        aria-label="Previous"
        disabled={position <= 1}
        onClick={() => onStep("previous")}
      >
        <ArrowUp size={16} aria-hidden="true" />
      </button>
      <button
        type="button"
        className={arrowButton}
        aria-label="Next"
        disabled={position >= total}
        onClick={() => onStep("next")}
      >
        <ArrowDown size={16} aria-hidden="true" />
      </button>
    </>
  );
  if (narrow) {
    return (
      <header className="flex min-h-14 shrink-0 items-center gap-2 border-b border-line px-3">
        <button
          className="grid size-11 shrink-0 place-items-center rounded-full hover:bg-hover"
          aria-label="Back to the list"
          onClick={onBack}
        >
          <ArrowLeft size={20} aria-hidden="true" />
        </button>
        <HandTile size={32} />
        <div className="min-w-0 flex-1 leading-tight">
          <div className="font-display text-[15px] font-semibold">Needs you</div>
          <div className="tabular text-[12px] text-muted">
            {position} of {total}
          </div>
        </div>
        {arrows}
      </header>
    );
  }
  return (
    <header className="flex min-h-14 shrink-0 items-center gap-2 border-b border-line px-5">
      {arrows}
      <span className="tabular ml-1 text-[12.5px] text-muted">
        {position} of {total}
      </span>
      <span className="flex-1" />
      <button
        type="button"
        onClick={onOpen}
        className="flex h-9 items-center gap-1.5 rounded-lg border border-line px-3 text-[13px] hover:bg-hover"
      >
        <ArrowUpRight size={14} aria-hidden="true" /> Open chat
      </button>
    </header>
  );
}

/** "Atlas · Production server · asked 2 min ago", with "Earlier messages hidden" when the thread says more than it shows. */
export function ContextBar({
  item,
  now,
  earlierHidden,
  onOpen,
}: {
  item: NeedsItem;
  now: number;
  earlierHidden: boolean;
  /** A phone opens the chat from here; the wide page has Open chat in its top bar. */
  onOpen?: () => void;
}) {
  const content = (
    <>
      <span className="min-w-0 flex-1 truncate">
        <span className="font-display font-semibold text-bot-text">{item.bot.name}</span> · {item.thread} ·{" "}
        {item.kind === "failed" ? "failed" : "asked"} {timeAgo(item.at, now)}
      </span>
      {earlierHidden && <span className="kin-swap shrink-0 text-text-subtle">Earlier messages hidden</span>}
      {onOpen && <ArrowUpRight size={14} aria-hidden="true" className="shrink-0" />}
    </>
  );
  const className = "flex min-h-9 w-full items-center gap-2 rounded-lg bg-fill-1 px-3 text-[12.5px] text-muted";
  return onOpen ? (
    <button type="button" onClick={onOpen} aria-label={`Open chat: ${item.thread}`} className={className}>
      {content}
    </button>
  ) : (
    <div className={className}>{content}</div>
  );
}

/** The bot's last message in the thread, from what the thread has loaded. */
export function LastMessage({ item, text }: { item: NeedsItem; text: string }) {
  return (
    <div className="flex gap-3" style={botTokens(item.bot.color)}>
      <StatusFace bot={item.bot} status="idle" size={32} badge={false} />
      <div className="min-w-0 flex-1">
        <p className="font-display text-[13px] font-semibold text-bot-text">{item.bot.name}</p>
        <p className="line-clamp-6 text-[14px] leading-[22px] break-words whitespace-pre-wrap">{text}</p>
      </div>
    </div>
  );
}

/** "Reply to Atlas instead … (R)". Sending an answer to an approval declines the approval first. */
export function ReplyBox({ item, inputRef }: { item: NeedsItem; inputRef: RefObject<HTMLTextAreaElement | null> }) {
  const [text, setText] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "error">("idle");
  const declines = replyDeclines(item.kind, item.requestId);
  const send = async () => {
    const words = text.trim();
    if (!words || state === "sending") return;
    setState("sending");
    try {
      if (declines && item.requestId) await respondRequest(item.id, item.requestId, "decline");
      const draft = chatDraft(item.bot, item.id);
      draft.setText(words);
      draft.submit();
      setText("");
      setState("idle");
      toast(`Sent to ${item.bot.name}.`);
    } catch {
      setState("error");
    }
  };
  return (
    <div className="kin-reply shrink-0 px-3 pb-3 sm:px-5 sm:pb-4">
      <div className="mx-auto max-w-[640px]">
        <div className="kin-reply-box flex items-center gap-2.5 rounded-xl border border-line bg-fill-1 px-3.5">
          <MessageSquare size={16} aria-hidden="true" className="shrink-0 text-muted" />
          <textarea
            ref={inputRef}
            rows={1}
            value={text}
            disabled={state === "sending"}
            aria-label={`Reply to ${item.bot.name} instead`}
            aria-describedby={declines ? `reply-note-${item.id}` : undefined}
            placeholder={`Reply to ${item.bot.name} instead…`}
            onChange={(event) => {
              setText(event.target.value);
              if (state === "error") setState("idle");
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                event.currentTarget.blur();
              } else if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void send();
              }
            }}
            className="min-h-11 flex-1 resize-none bg-transparent py-3 text-[13.5px] outline-none placeholder:text-text-placeholder"
          />
          <kbd className="hidden rounded-md border border-line px-1.5 font-mono text-[11px] text-muted sm:block">R</kbd>
        </div>
        {(text.trim() || state === "error") && (
          <p
            id={`reply-note-${item.id}`}
            role={state === "error" ? "alert" : undefined}
            className={clsx("kin-swap mt-1.5 px-1 text-[12px]", state === "error" ? "text-danger-text" : "text-muted")}
          >
            {state === "error"
              ? "Couldn't send your reply. Try again."
              : declines
                ? `↵ sends it and declines this request.`
                : `↵ sends it to ${item.bot.name}.`}
          </p>
        )}
      </div>
    </div>
  );
}
