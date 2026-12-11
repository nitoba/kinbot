// What the collapsed sidebar shows on hover (delivery 3, Guide · Sidebar in docs/design).
// A card beside the bot's face: its live status, what it's waiting on, its chats and quick actions. The pointer opens it
// after 300 ms; the keyboard opens it with → on the face and moves into it (Tab stays inside, Esc or ← goes back to the
// face). One card at a time: moving to the next face swaps it at once.
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { ArrowUpRightIcon, MessageSquareIcon, SquarePenIcon } from "../../icons";
import { selectThread, toast, useApp } from "../../store";
import { botChats, groupChats } from "../../lib/kinbot/chats";
import { createChat } from "../../lib/kinbot/chatActions";
import { botTokens } from "../../lib/kinbot/botTokens";
import { peekActivity, peekAsk, peekMeta } from "../../lib/kinbot/peek";
import { timeAgo } from "../../lib/projects";
import type { Bot } from "../../lib/types";
import { PeekActivityList, PeekAskBlock, PeekCounts } from "./PeekParts";
import { RosterFace } from "./RosterFace";
import { useRosters } from "./useRosters";
import { t } from "../../lib/i18n";

const OPEN_DELAY_MS = 300;
const CLOSE_DELAY_MS = 150;

/** The open card: opening another card closes it first, so there is only ever one. */
let openCard: { owner: string; close: () => void } | null = null;

const FOCUSABLE = "button:not(:disabled), a[href], [tabindex]:not([tabindex='-1'])";

/** Wraps a face in the collapsed sidebar. */
export function BotPeek({ bot, children }: { bot: Bot; children: ReactNode }) {
  // The face's box, read when the pointer or the keyboard opens the card, so the card never reads layout while rendering.
  const [box, setBox] = useState<DOMRect | null>(null);
  const [enter, setEnter] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const owner = useId();
  const close = useCallback(() => {
    clearTimeout(timer.current);
    setBox(null);
    if (openCard?.owner === owner) openCard = null;
  }, [owner]);
  const open = (element: HTMLElement, { now = false, focus = false } = {}) => {
    clearTimeout(timer.current);
    // The card opens just past the sidebar's edge, beside the face.
    const face = element.getBoundingClientRect();
    const edge = element.closest("aside")?.getBoundingClientRect().right ?? face.right;
    const next = new DOMRect(edge, face.top, 0, face.height);
    const show = () => {
      if (openCard && openCard.owner !== owner) openCard.close();
      openCard = { owner, close };
      setEnter(focus);
      setBox(next);
    };
    if (now || (openCard && openCard.owner !== owner)) show();
    else timer.current = setTimeout(show, OPEN_DELAY_MS);
  };
  const hide = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(close, CLOSE_DELAY_MS);
  };
  const keep = () => clearTimeout(timer.current);
  /** Back to the face, the way the keyboard came in. */
  const back = () => {
    close();
    wrap.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
  };
  useEffect(() => close, [close]);
  return (
    <span
      ref={wrap}
      className="relative block"
      onPointerEnter={(event) => open(event.currentTarget)}
      onPointerLeave={hide}
      onKeyDown={(event) => {
        if (event.key !== "ArrowRight" || box || !wrap.current?.contains(event.target as Node)) return;
        event.preventDefault();
        open(wrap.current, { now: true, focus: true });
      }}
      onBlur={() => {
        if (!box) return;
        // Focus moving from the face into the card (or round it) keeps it; anywhere else closes it.
        clearTimeout(timer.current);
        timer.current = setTimeout(() => {
          const here = document.activeElement;
          if (here && (wrap.current?.contains(here) || card.current?.contains(here))) return;
          close();
        }, CLOSE_DELAY_MS);
      }}
    >
      {children}
      {box &&
        createPortal(
          <PeekCard
            bot={bot}
            box={box}
            cardRef={card}
            focusOnOpen={enter}
            onClose={close}
            onBack={back}
            onPointerEnter={keep}
            onPointerLeave={hide}
          />,
          document.body,
        )}
    </span>
  );
}

/** Air between the card and the window's edges. */
const EDGE = 12;

/** Where the card's top goes: beside the face, and always whole inside the window. */
export const peekTop = (face: { top: number; height: number }, height: number, view: number) =>
  Math.max(EDGE, Math.min(face.top + face.height / 2 - 40, view - height - EDGE));

function PeekCard({
  bot,
  box,
  cardRef: card,
  focusOnOpen,
  onClose,
  onBack,
  onPointerEnter,
  onPointerLeave,
}: {
  bot: Bot;
  box: DOMRect;
  cardRef: RefObject<HTMLDivElement | null>;
  focusOnOpen: boolean;
  onClose: () => void;
  onBack: () => void;
  onPointerEnter: () => void;
  onPointerLeave: () => void;
}) {
  const [top, setTop] = useState(0);
  const selected = useApp((s) => s.selected);
  const only = useMemo(() => [bot], [bot]);
  const roster = useRosters(only, selected)[bot.slug];
  const threads = useApp((s) => s.threads);
  const previews = useApp((s) => s.previews);
  const providers = useApp((s) => s.providers);
  const settings = useApp((s) => s.settings);
  const { main: mainRow, open } = botChats(bot, threads, previews);
  const recent = groupChats(mainRow, open)
    .flatMap((group) => group.chats)
    .slice(0, 3);
  // Only the waiting chat's items are read (its question), so a token streaming elsewhere does not re-render the card.
  const waiting = peekAsk(bot, threads, {});
  const askData = useApp((s) => (waiting ? s.threadData[waiting.threadId] : undefined));
  const ask = waiting && askData ? peekAsk(bot, threads, { [waiting.threadId]: askData }) : waiting;
  const activity = peekActivity(bot, threads);
  const meta = peekMeta(bot, threads, providers, settings);
  const chatCount = (mainRow ? 1 : 0) + open.length;
  useLayoutEffect(() => {
    const el = card.current;
    if (!el) return;
    const place = () => setTop(peekTop(box, el.offsetHeight, window.innerHeight));
    place();
    // What the bot did and remembers arrives after the card opens, and makes it taller.
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    observer?.observe(el);
    window.addEventListener("resize", place);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [box, card]);
  useEffect(() => {
    if (focusOnOpen) card.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
  }, [focusOnOpen, card]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  const line = mainRow?.preview ?? "";
  const go = (threadId: string) => {
    selectThread(bot, threadId);
    onClose();
  };
  return (
    <div
      ref={card}
      role="dialog"
      aria-label={t("peek.glance", { name: bot.name })}
      onKeyDown={(event) => {
        if (event.key === "Escape" || event.key === "ArrowLeft") {
          event.preventDefault();
          event.stopPropagation();
          onBack();
          return;
        }
        if (event.key !== "Tab") return;
        // Tab goes round the card's own buttons; Esc or ← is the way out.
        const items = [...(card.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
        const first = items[0];
        const last = items[items.length - 1];
        if (!first || !last) return;
        if (event.shiftKey ? document.activeElement === first : document.activeElement === last) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      className="kin-peek fixed z-50 max-h-[calc(100dvh-24px)] w-[300px] overflow-x-hidden overflow-y-auto rounded-2xl border border-line bg-elevated shadow-[var(--shadow-pop)]"
      style={{ ...botTokens(bot.color), left: box.right + 6, top }}
    >
      <div className="flex items-center gap-3 bg-bot-bg px-3.5 py-3">
        <RosterFace bot={bot} roster={roster} size={40} surface="elevated" />
        <div className="min-w-0 flex-1">
          <div className="font-display truncate text-[16px] font-semibold text-fg">{bot.name}</div>
          <div className="truncate text-[12.5px] text-text-subtle">{meta || t("words.bot")}</div>
        </div>
      </div>
      <div className="kin-peek-body flex flex-col gap-2.5 px-3.5 py-3">
        {ask && <PeekAskBlock ask={ask} onOpen={go} />}
        <PeekActivityList items={activity} onOpen={go} />
        {!ask && activity.length === 0 && (
          <>
            {line && <p className="line-clamp-2 text-[13px] leading-5 text-muted">{line}</p>}
            {recent.length > 0 && (
              <ul aria-label={t("words.chats")} className="flex flex-col gap-0.5">
                {recent.map((chat) => (
                  <li key={chat.threadId}>
                    <button
                      type="button"
                      onClick={() => go(chat.threadId)}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-hover"
                    >
                      <MessageSquareIcon size={13} className="shrink-0 text-text-subtle" aria-hidden="true" />
                      <span className="min-w-0 flex-1 truncate text-[13px] text-fg">{chat.title}</span>
                      <span className="tabular shrink-0 text-[11px] text-text-subtle">{timeAgo(chat.at)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        <PeekCounts bot={bot} chats={chatCount} />
      </div>
      <div className="flex gap-2 border-t border-line px-3.5 py-2.5">
        <button
          type="button"
          disabled={!bot.projectId}
          onClick={() => {
            onClose();
            createChat(bot).catch((error) => toast(error instanceof Error ? error.message : t("words.newChatFailed")));
          }}
          className="flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg border border-line text-[12.5px] font-medium text-fg hover:bg-hover disabled:opacity-50"
        >
          <SquarePenIcon size={14} aria-hidden="true" /> {t("words.newChat")}
        </button>
        <button
          type="button"
          onClick={() => go(bot.mainThreadId ?? "")}
          disabled={!bot.mainThreadId}
          aria-label={t("words.openNamedBot", { name: bot.name })}
          className="flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg bg-bot text-[12.5px] font-semibold text-on-bot disabled:opacity-50"
        >
          <ArrowUpRightIcon size={14} aria-hidden="true" /> {t("words.open")}
        </button>
      </div>
    </div>
  );
}
