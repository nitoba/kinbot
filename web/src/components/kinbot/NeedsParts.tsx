// The pieces of the Needs you page that only draw (header, rows, the context bar, the bot's last message, the
// reply box, the key hints). NeedsYou.tsx keeps the page's state and keys. Frames: g9JD5T, Uu6TU, Mb3DK, PVCls.
import { t } from "../../lib/i18n";
import { clsx } from "clsx";
import {
  ArrowLeftIcon,
  ArrowUpRightIcon,
  CalendarXIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronUpIcon,
  CircleHelpIcon,
  HandIcon,
  HourglassIcon,
  MessageSquareIcon,
  ShieldIcon,
  TriangleAlertIcon,
} from "../../icons";
import { type RefObject, useState } from "react";
import { botTokens } from "../../lib/kinbot/botTokens";
import { replyDeclines, replyInstead, requestWaiting } from "../../lib/kinbot/needsDetail";
import { keyHints, type NeedsItem, type NeedsKind, type requestInfo } from "../../lib/kinbot/needsYou";
import { timeAgo } from "../../lib/projects";
import { uuid } from "../../lib/t3";
import { respondRequest, sendMessage, toast, useApp } from "../../store";
import type { ApprovalHandle } from "./approvalKeys";
import { StatusFace } from "./StatusFace";
import { EXTRA_ICON, EXTRA_LABEL, type NeedsExtra } from "./NeedsExtras";

export const KIND_LABEL: Record<"approval" | "question" | "failed" | "stuck" | "missed", string> = {
  get approval() {
    return t("needs.kindLabel.approval");
  },
  get question() {
    return t("needs.kindLabel.question");
  },
  get failed() {
    return t("needs.kindLabel.failed");
  },
  get stuck() {
    return t("needs.kindLabel.stuck");
  },
  get missed() {
    return t("needs.kindLabel.missed");
  },
};
export const DEFAULT_TITLE: Record<"approval" | "question" | "failed" | "stuck" | "missed", string> = {
  get approval() {
    return t("needs.defaultTitle.approval");
  },
  get question() {
    return t("needs.defaultTitle.question");
  },
  get failed() {
    return t("needs.defaultTitle.failed");
  },
  get stuck() {
    return t("needs.defaultTitle.stuck");
  },
  get missed() {
    return t("needs.defaultTitle.missed");
  },
};
const KIND_ICON = {
  approval: ShieldIcon,
  question: CircleHelpIcon,
  failed: TriangleAlertIcon,
  stuck: HourglassIcon,
  missed: CalendarXIcon,
} as const;

export const domId = (id: string) => `needs-${id}`;

/** The hand tile of the header: amber, because the hand always means something is waiting on you. */
export function HandTile({ size = 44 }: { size?: number }) {
  return (
    <span
      aria-hidden="true"
      style={{ width: size, height: size }}
      className="kin-hand-tile grid shrink-0 place-items-center rounded-xl bg-warn-bg text-warn-text"
    >
      <HandIcon size={Math.round(size * 0.5)} />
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
            aria-label={t("needs.back")}
            onClick={onBack}
          >
            <ArrowLeftIcon size={20} aria-hidden="true" />
          </button>
        )}
        <HandTile />
        <div className="min-w-0">
          <h1 className="font-display text-[22px] leading-7 font-semibold">{t("needs.title")}</h1>
          <p className="text-[13.5px] text-muted" aria-live="polite">
            {t("needs.waitingCount", { count: total })}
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
      <Icon size={Math.round(size * 0.62)} />
    </span>
  );
}

export function KindFace({ item, size }: { item: Pick<NeedsItem, "bot" | "kind">; size: number }) {
  return (
    <span className="relative shrink-0" style={{ width: size, height: size }}>
      {/* A failed run is a bot that failed; a missed one slept through its time. */}
      <StatusFace
        bot={item.bot}
        status={
          item.kind === "failed"
            ? "failed"
            : item.kind === "stuck"
              ? "stuck"
              : item.kind === "missed"
                ? "sleeping"
                : "waiting"
        }
        size={size}
        badge={false}
      />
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
        className="kin-needs-row needs-row"
      >
        <KindFace item={item} size={40} />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-baseline gap-2 text-[13px] leading-[18px]">
            <span aria-hidden="true" className="needs-kind" data-kind={item.kind}>
              {KIND_LABEL[item.kind]}
            </span>
            <time dateTime={item.at} className="tabular ml-auto shrink-0 text-muted">
              {timeAgo(item.at, now)}
            </time>
          </span>
          <span className="block truncate text-[15px] leading-[22px] font-medium">
            <span className="sr-only">{KIND_LABEL[item.kind]}: </span>
            {info?.title ?? DEFAULT_TITLE[item.kind]}
          </span>
          <span className="flex min-w-0 items-baseline gap-1.5 text-[13px] leading-[18px] text-muted">
            <span className="shrink-0 font-display font-semibold text-bot-text">{item.bot.name}</span>
            <span className="min-w-0 flex-1 truncate">· {item.thread}</span>
          </span>
          {item.detail && <span className="block truncate text-[12.5px] leading-[18px] text-muted">{item.detail}</span>}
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

/** The row of what waits on you and is no chat's (a sign-in, a limit, a size, a helper bot): a tile in place of the face. */
export function ExtraRow({
  extra,
  now,
  selected,
  onPick,
}: {
  extra: NeedsExtra;
  now: number;
  selected: boolean;
  onPick: () => void;
}) {
  const Icon = EXTRA_ICON[extra.kind];
  const label = EXTRA_LABEL[extra.kind]();
  return (
    <li role="presentation">
      <button
        type="button"
        id={domId(extra.id)}
        role="option"
        aria-selected={selected}
        data-kind={extra.kind}
        onClick={onPick}
        className="kin-needs-row needs-row"
      >
        <span aria-hidden="true" className="home-row-tile needs-extra-tile">
          <Icon size={20} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-baseline gap-2 text-[13px] leading-[18px]">
            <span aria-hidden="true" className="needs-kind" data-kind="approval">
              {label}
            </span>
            {extra.at && (
              <time dateTime={extra.at} className="tabular ml-auto shrink-0 text-muted">
                {timeAgo(extra.at, now)}
              </time>
            )}
          </span>
          <span className="block truncate text-[15px] leading-[22px] font-medium">
            <span className="sr-only">{label}: </span>
            {extra.title}
          </span>
          {extra.subtitle && (
            <span className="block truncate text-[13px] leading-[18px] text-muted">{extra.subtitle}</span>
          )}
        </span>
      </button>
    </li>
  );
}

function Key({ children }: { children: string }) {
  return (
    <kbd className="min-w-[18px] rounded border border-line bg-fill-1 px-1 text-center font-mono text-[10.5px] leading-4 text-fg">
      {children}
    </kbd>
  );
}

/**
 * Only keys that do something now, on one line: ↵ and Esc approve and decline (in the card's own word for no) while an
 * approval waits here, else open and back.
 */
export function KeyHints({ decline }: { decline: string | null }) {
  return (
    <footer className="flex shrink-0 items-center gap-x-3 overflow-hidden border-t border-line px-4 py-2.5 text-[12px] whitespace-nowrap text-muted">
      {keyHints(decline).map(({ keys, label }) => (
        <span key={`${keys.join()}:${label}`} className="kin-swap flex items-center gap-1">
          {keys.map((key) => (
            <Key key={key}>{key}</Key>
          ))}{" "}
          {label}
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
  openLabel = t("needs.openChat"),
}: {
  narrow: boolean;
  position: number;
  total: number;
  onBack: () => void;
  onStep: (key: "next" | "previous") => void;
  /** null: there is nothing to open (a sign-in, a limit). */
  onOpen: (() => void) | null;
  /** "Open routine" for a missed run, which has no chat. */
  openLabel?: string;
}) {
  const arrows = (
    <>
      <button
        type="button"
        className={arrowButton}
        aria-label={t("needs.previous")}
        disabled={position <= 1}
        onClick={() => onStep("previous")}
      >
        <ChevronUpIcon size={16} aria-hidden="true" />
      </button>
      <button
        type="button"
        className={arrowButton}
        aria-label={t("needs.next")}
        disabled={position >= total}
        onClick={() => onStep("next")}
      >
        <ChevronDownIcon size={16} aria-hidden="true" />
      </button>
    </>
  );
  if (narrow) {
    return (
      <header className="flex min-h-14 shrink-0 items-center gap-2 border-b border-line px-3">
        <button
          className="grid size-11 shrink-0 place-items-center rounded-full hover:bg-hover"
          aria-label={t("needs.backToList")}
          onClick={onBack}
        >
          <ChevronLeftIcon size={22} aria-hidden="true" />
        </button>
        <HandTile size={32} />
        <div className="min-w-0 flex-1 leading-tight">
          <div className="font-display text-[15px] font-semibold">{t("needs.title")}</div>
          <div className="tabular text-[12px] text-muted">{t("needs.position", { position, total })}</div>
        </div>
        {arrows}
      </header>
    );
  }
  return (
    <header className="flex min-h-14 shrink-0 items-center gap-2 border-b border-line px-5">
      {arrows}
      <span className="tabular ml-1 text-[12.5px] text-muted">{t("needs.position", { position, total })}</span>
      <span className="flex-1" />
      {onOpen && (
        <button
          type="button"
          onClick={onOpen}
          className="flex h-10 items-center gap-1.5 rounded-xl border border-line px-3.5 text-[13.5px] transition-[background-color,transform] duration-[var(--motion-fast)] hover:bg-hover active:scale-[0.97]"
        >
          <ArrowUpRightIcon size={14} aria-hidden="true" /> {openLabel}
        </button>
      )}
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
      <StatusFace bot={item.bot} status="idle" size={22} badge={false} />
      <span className="min-w-0 flex-1 truncate">
        <span className="font-display font-semibold text-bot-text">{item.bot.name}</span> · {item.thread} ·{" "}
        {item.kind === "failed"
          ? t("needs.ctx.failed")
          : item.kind === "stuck"
            ? t("needs.ctx.stuck")
            : item.kind === "missed"
              ? t("needs.ctx.missed")
              : t("needs.ctx.asked")}{" "}
        {timeAgo(item.at, now)}
      </span>
      {earlierHidden && <span className="kin-swap shrink-0 text-text-subtle">{t("needs.earlierHidden")}</span>}
      {onOpen && <ArrowUpRightIcon size={14} aria-hidden="true" className="shrink-0" />}
    </>
  );
  const className = "flex min-h-11 w-full items-center gap-2.5 rounded-xl bg-fill-1 px-3 text-[13px] text-muted";
  return onOpen ? (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`${item.kind === "missed" ? t("needs.openRoutine") : t("needs.openChat")}: ${item.thread}`}
      className={className}
    >
      {content}
    </button>
  ) : (
    <div className={className}>{content}</div>
  );
}

/** The bot's last message in the thread, from what the thread has loaded. */
export function LastMessage({ item, text, narrow = false }: { item: NeedsItem; text: string; narrow?: boolean }) {
  // On a phone the words take the full width: no face column (frame PVCls).
  if (narrow)
    return (
      <p
        aria-label={t("needs.lastMessage", { bot: item.bot.name })}
        className="line-clamp-6 text-[15px] leading-[23px] break-words whitespace-pre-wrap"
      >
        {text}
      </p>
    );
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

/** Unsent words per request, so moving to another item (or the list refreshing) never loses them. */
const unsent = new Map<string, { text: string; messageId: string }>();
const replyKey = (item: NeedsItem) => `${item.id}:${item.requestId ?? ""}`;

type ReplyState = "idle" | "sending" | "failed" | "still-waiting" | "queued";

/**
 * "Reply to Atlas instead … (R)". The words go to the chat as their own message (the chat's composer draft is left
 * alone), and only once they're delivered is an approval declined, through its card so the card waits meanwhile.
 */
export function ReplyBox({
  item,
  inputRef,
  decline,
}: {
  item: NeedsItem;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  /** The card's no while it waits on screen; null when it isn't there. */
  decline: ApprovalHandle["decline"];
}) {
  const key = replyKey(item);
  const [text, setText] = useState(() => unsent.get(key)?.text ?? "");
  const [state, setState] = useState<ReplyState>("idle");
  const declines = replyDeclines(item.kind, item.requestId);
  const no = decline?.label ?? t("approval.decline");
  const edit = (value: string) => {
    setText(value);
    const saved = unsent.get(key);
    if (value) unsent.set(key, { text: value, messageId: saved?.messageId ?? uuid() });
    else unsent.delete(key);
    if (state !== "sending") setState("idle");
  };
  const send = async () => {
    const words = text.trim();
    if (!words || state === "sending") return;
    // One id per message: a retry after a reply that did arrive is the same message, not a second one.
    const messageId = unsent.get(key)?.messageId ?? uuid();
    unsent.set(key, { text, messageId });
    const requestId = item.requestId;
    setState("sending");
    const outcome = await replyInstead({
      send: async () => {
        const offline = useApp.getState().offline || (typeof navigator !== "undefined" && navigator.onLine === false);
        await sendMessage(item.bot.slug, words, [], item.id, messageId);
        return offline ? "queued" : "delivered";
      },
      decline:
        !declines || !requestId
          ? null
          : (decline?.send ??
            (() =>
              respondRequest(item.id, requestId, "decline").then(
                () => true,
                () => false,
              ))),
      waiting: () => !!requestId && requestWaiting(useApp.getState().threadData[item.id], requestId),
    });
    if (outcome !== "failed") {
      unsent.delete(key);
      setText("");
    }
    if (outcome === "sent" || outcome === "still-waiting") toast(t("needs.reply.sent", { bot: item.bot.name }));
    setState(outcome === "sent" ? "idle" : outcome);
  };
  const note =
    state === "failed"
      ? t(declines ? "needs.reply.failedUntouched" : "needs.reply.failed")
      : state === "still-waiting"
        ? t("needs.reply.stillWaiting")
        : state === "queued"
          ? t("needs.reply.queued")
          : !text.trim()
            ? null
            : declines
              ? t("needs.reply.sendsDecline", { no })
              : t("needs.reply.sends", { bot: item.bot.name });
  return (
    <div className="kin-reply shrink-0 px-3 pb-3 sm:px-5 sm:pb-4">
      <div className="mx-auto max-w-[720px]">
        <div className="kin-reply-box flex items-center gap-2.5 rounded-xl border border-line bg-fill-1 px-3.5">
          <MessageSquareIcon size={16} aria-hidden="true" className="shrink-0 text-muted" />
          <textarea
            ref={inputRef}
            rows={1}
            value={text}
            readOnly={state === "sending"}
            aria-busy={state === "sending" || undefined}
            aria-label={t("needs.reply.label", { bot: item.bot.name })}
            aria-describedby={note ? `reply-note-${item.id}` : undefined}
            placeholder={t("needs.reply.placeholder", { bot: item.bot.name })}
            onChange={(event) => edit(event.target.value)}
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
          {state === "failed" ? (
            <button
              type="button"
              onClick={() => void send()}
              className="kin-swap h-8 shrink-0 rounded-lg border border-line-strong px-2.5 text-[12.5px] font-medium hover:bg-hover"
            >
              {t("needs.retry")}
            </button>
          ) : (
            <kbd className="hidden rounded-md border border-line px-1.5 font-mono text-[11px] text-muted sm:block">
              R
            </kbd>
          )}
        </div>
        {note && (
          <p
            key={state}
            id={`reply-note-${item.id}`}
            role={state === "failed" ? "alert" : state === "idle" ? undefined : "status"}
            className={clsx("kin-swap mt-1.5 px-1 text-[12px]", state === "failed" ? "text-danger-text" : "text-muted")}
          >
            {note}
          </p>
        )}
      </div>
    </div>
  );
}
