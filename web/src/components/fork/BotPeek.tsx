// fork: what the collapsed sidebar shows on hover (delivery 3, Guide · Sidebar in docs/design).
// A card beside the bot's face: its live status, what it's waiting on, its chats and quick actions.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ArrowUpRight, MessageSquare, SquarePen } from "lucide-react";
import { botStatus, selectThread, toast, useApp } from "../../store";
import { botChats, groupChats } from "../../lib/fork/chats";
import { createChat } from "../../lib/fork/chatActions";
import { botTokens } from "../../lib/fork/botTokens";
import { peekActivity, peekAsk, peekMeta } from "../../lib/fork/peek";
import { timeAgo } from "../../lib/projects";
import type { Bot } from "../../lib/types";
import { ActivityAvatar } from "../ActivityAvatar";
import { PeekActivityList, PeekAskBlock, PeekCounts } from "./PeekParts";

const OPEN_DELAY_MS = 300;
const CLOSE_DELAY_MS = 150;

/** Wraps a face in the collapsed sidebar. Pointer or keyboard focus opens the card after a short delay. */
export function BotPeek({ bot, children }: { bot: Bot; children: ReactNode }) {
  // The face's box, read when the pointer or focus arrives, so the card never reads layout while rendering.
  const [box, setBox] = useState<DOMRect | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const show = (element: HTMLElement) => {
    clearTimeout(timer.current);
    // The card opens just past the sidebar's edge, beside the face.
    const face = element.getBoundingClientRect();
    const edge = element.closest("aside")?.getBoundingClientRect().right ?? face.right;
    timer.current = setTimeout(() => setBox(new DOMRect(edge, face.top, 0, face.height)), OPEN_DELAY_MS);
  };
  const hide = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setBox(null), CLOSE_DELAY_MS);
  };
  const keep = () => clearTimeout(timer.current);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <span
      className="relative block"
      onPointerEnter={(event) => show(event.currentTarget)}
      onPointerLeave={hide}
      onFocus={(event) => show(event.currentTarget)}
      onBlur={hide}
    >
      {children}
      {box &&
        createPortal(
          <PeekCard bot={bot} box={box} onClose={() => setBox(null)} onPointerEnter={keep} onPointerLeave={hide} />,
          document.body,
        )}
    </span>
  );
}

function PeekCard({
  bot,
  box,
  onClose,
  onPointerEnter,
  onPointerLeave,
}: {
  bot: Bot;
  box: DOMRect;
  onClose: () => void;
  onPointerEnter: () => void;
  onPointerLeave: () => void;
}) {
  const card = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  const status = useApp(() => botStatus(bot));
  const threads = useApp((s) => s.threads);
  const threadData = useApp((s) => s.threadData);
  const providers = useApp((s) => s.providers);
  const settings = useApp((s) => s.settings);
  const main = bot.mainThreadId ? threads[bot.mainThreadId] : undefined;
  const { main: mainRow, open } = botChats(bot, threads);
  const recent = groupChats(mainRow, open)
    .flatMap((group) => group.chats)
    .slice(0, 3);
  const ask = peekAsk(bot, threads, threadData);
  const activity = peekActivity(bot, threads);
  const meta = peekMeta(bot, threads, providers, settings);
  const chatCount = (mainRow ? 1 : 0) + open.length;
  useLayoutEffect(() => {
    const height = card.current?.offsetHeight ?? 0;
    setTop(Math.max(8, Math.min(box.top + box.height / 2 - 40, window.innerHeight - height - 8)));
  }, [box]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  const line = main?.latestVisibleMessage?.text ?? "";
  const go = (threadId: string) => {
    selectThread(bot, threadId);
    onClose();
  };
  return (
    <div
      ref={card}
      role="dialog"
      aria-label={`${bot.name} at a glance`}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      className="kin-peek fixed z-50 w-[300px] overflow-hidden rounded-2xl border border-line bg-elevated shadow-[var(--shadow-pop)]"
      style={{ ...botTokens(bot.color), left: box.right + 6, top }}
    >
      <div className="flex items-center gap-3 bg-bot-bg px-3.5 py-3">
        <ActivityAvatar
          threadId={bot.mainThreadId}
          status={status}
          shape={bot.shape}
          color={bot.color}
          material={bot.material}
          picture={bot.avatarImage}
          size={40}
          badge
          badgeSurface="elevated"
        />
        <div className="min-w-0 flex-1">
          <div className="font-display truncate text-[16px] font-semibold text-fg">{bot.name}</div>
          <div className="truncate text-[12.5px] text-text-subtle">{meta || "Bot"}</div>
        </div>
      </div>
      <div className="kin-peek-body flex flex-col gap-2.5 px-3.5 py-3">
        {ask && <PeekAskBlock ask={ask} onOpen={go} />}
        <PeekActivityList items={activity} onOpen={go} />
        {!ask && activity.length === 0 && (
          <>
            {line && <p className="line-clamp-2 text-[13px] leading-5 text-muted">{line}</p>}
            {recent.length > 0 && (
              <ul aria-label="Chats" className="flex flex-col gap-0.5">
                {recent.map((chat) => (
                  <li key={chat.threadId}>
                    <button
                      type="button"
                      onClick={() => go(chat.threadId)}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-hover"
                    >
                      <MessageSquare size={13} className="shrink-0 text-text-subtle" aria-hidden="true" />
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
            createChat(bot).catch((error) =>
              toast(error instanceof Error ? error.message : "Couldn't start a new chat."),
            );
          }}
          className="flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg border border-line text-[12.5px] font-medium text-fg hover:bg-hover disabled:opacity-50"
        >
          <SquarePen size={14} aria-hidden="true" /> New chat
        </button>
        <button
          type="button"
          onClick={() => go(bot.mainThreadId ?? "")}
          disabled={!bot.mainThreadId}
          className="flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg bg-bot text-[12.5px] font-semibold text-on-bot disabled:opacity-50"
        >
          <ArrowUpRight size={14} aria-hidden="true" /> Open {bot.name}
        </button>
      </div>
    </div>
  );
}
