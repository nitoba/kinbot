import { useEffect, useRef, useState, type ReactNode } from "react";
import { MessageCircleIcon, TrashIcon, XIcon } from "../icons";
import { IconButton } from "./ui";
import { bringBackSideChat, closeSideChat, deleteSideChat, openSideChat, toast, useApp } from "../store";
import { bringBackRun, sideChatSignal, sideChatsOf, threadBusy } from "../lib/sideChats";
import type { Bot } from "../lib/types";
import "./SideChat.css";
import { t } from "../lib/i18n";

/** The conversation itself is the Chat passed as children, embedded over its parent. */
export function SideChatSheet({
  bot,
  parentThreadId,
  threadId,
  children,
}: {
  bot: Bot;
  parentThreadId: string;
  threadId: string;
  children: ReactNode;
}) {
  const shell = useApp((s) => s.threads[threadId]);
  const parent = useApp((s) => s.threads[parentThreadId]);
  const runs = useApp((s) => s.threadData[threadId]?.runs);
  const run = bringBackRun(Object.values(runs ?? {}));
  const [working, setWorking] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const blocked = threadBusy(parent)
    ? t("sideChat.bringWhenIdle", { name: bot.name })
    : !run
      ? t("sideChat.bringAfterReply")
      : null;
  const seen = useRef(false);

  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeSideChat();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, []);
  // Deleted here or on another device: nothing is left to show.
  useEffect(() => {
    if (shell) seen.current = true;
    else if (seen.current) closeSideChat();
  }, [shell]);

  const act = async (action: () => Promise<void>) => {
    setWorking(true);
    try {
      await action();
    } catch (error) {
      toast(error instanceof Error ? error.message : t("sideChat.failed"));
    } finally {
      setWorking(false);
    }
  };
  return (
    <aside className="side-chat-sheet" role="dialog" aria-label={t("sideChat.label")}>
      <header className="side-chat-bar">
        <span className="side-chat-heading">
          <span className="side-chat-title">{shell?.title ?? t("sideChat.label")}</span>
          <span className="side-chat-hint">{blocked ?? t("sideChat.hint", { name: bot.name })}</span>
        </span>
        <button
          type="button"
          className="side-chat-back"
          disabled={!!blocked || !run || working}
          onClick={() =>
            run &&
            void act(async () => {
              await bringBackSideChat(threadId, parentThreadId, run.id);
              toast(t("sideChat.broughtBack", { name: bot.name }));
            })
          }
        >
          {t("sideChat.bringBack")}
        </button>
        {confirming ? (
          <button
            type="button"
            className="side-chat-delete"
            disabled={working}
            onClick={() => void act(() => deleteSideChat(threadId))}
          >
            {t("sideChat.deleteAsk")}
          </button>
        ) : (
          <IconButton
            title={t("sideChat.delete")}
            aria-label={t("sideChat.delete")}
            onClick={() => setConfirming(true)}
          >
            <TrashIcon size={15} />
          </IconButton>
        )}
        <IconButton title={t("sideChat.close")} aria-label={t("sideChat.close")} onClick={closeSideChat}>
          <XIcon size={17} />
        </IconButton>
      </header>
      <div className="side-chat-body">{children}</div>
    </aside>
  );
}

/** A closed side chat that has something to say. The full list lives in details. */
export function SideChatPill({ parentThreadId }: { parentThreadId: string }) {
  const threads = useApp((s) => s.threads);
  const open = useApp((s) => s.sideChat);
  if (open?.parentThreadId === parentThreadId) return null;
  const signal = sideChatsOf(threads, parentThreadId).flatMap((thread) => {
    const text = sideChatSignal(thread);
    return text ? [{ thread, text }] : [];
  })[0];
  if (!signal) return null;
  return (
    <div className="side-chat-pill-row">
      <button type="button" className="side-chat-pill" onClick={() => openSideChat(parentThreadId, signal.thread.id)}>
        <MessageCircleIcon size={13} aria-hidden="true" />
        <span className="truncate">{signal.thread.title}</span>
        <span className="side-chat-pill-state">{signal.text}</span>
      </button>
    </div>
  );
}

export function SideChatList({ parentThreadId }: { parentThreadId: string }) {
  const threads = useApp((s) => s.threads);
  const chats = sideChatsOf(threads, parentThreadId);
  if (!chats.length) return null;
  return (
    <section aria-label={t("sideChat.list")} className="mb-5">
      <h3 className="mb-2 px-1 text-[12.5px] text-muted">{t("sideChat.list")}</h3>
      <div className="overflow-hidden rounded-2xl bg-card p-1">
        {chats.map((chat) => (
          <button
            key={chat.id}
            type="button"
            className="side-chat-row"
            onClick={() => openSideChat(parentThreadId, chat.id)}
          >
            <MessageCircleIcon size={14} aria-hidden="true" />
            <span className="truncate">{chat.title}</span>
            {sideChatSignal(chat) && <span className="side-chat-pill-state">{sideChatSignal(chat)}</span>}
          </button>
        ))}
      </div>
    </section>
  );
}
