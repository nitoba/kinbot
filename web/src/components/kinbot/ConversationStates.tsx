// The conversation's states that are not "a chat with messages" (frames 01 · Empty, Loading, Couldn't load, Offline,
// Archived): the welcome of a chat with nothing in it, the skeleton while T3 answers, the failure with Retry, the strip
// that says T3 can't be reached, the bar of an archived chat, and what waits in line under your own bubble.
// Each comes in with a short motion and goes with the state; reduced motion stops them (conversation.css).
import {
  ArchiveIcon,
  CalendarDaysIcon,
  ClockIcon,
  ExternalLinkIcon,
  GitBranchIcon,
  RepeatIcon,
  RotateCwIcon,
  ServerIcon,
  UserRoundIcon,
  WifiOffIcon,
} from "../../icons";
import { useEffect, useState, type ReactNode } from "react";
import { clsx } from "clsx";
import { archiveChat, createChat } from "../../lib/kinbot/chatActions";
import { chatDraft } from "../../lib/chatDrafts";
import { t3AppLink } from "../../lib/botThreads";
import { useOfflineSince, useOutbox } from "../../lib/kinbot/offline";
import { botTokens } from "../../lib/kinbot/botTokens";
import { clockTime } from "../../lib/messageTime";
import { queuedSender, queuedWork, useRuntimeWork } from "../../lib/runtimeApi";
import { parseRedo } from "../../lib/kinbot/redo";
import { useBotsByThread } from "../Cards";
import { retryThread, toast, useApp } from "../../store";
import type { Bot } from "../../lib/types";
import { Avatar } from "../Avatar";
import { Skeleton, Spinner } from "./Shimmer";
import { StatusFace } from "./StatusFace";
import { t } from "../../lib/i18n";

/** After this long a skeleton says it is still waiting, so a slow T3 does not read as a frozen page. */
export const SLOW_MS = 2000;

/** Frame "Loading": the conversation's shape in grey, one sweep across all of it. */
export function LoadingChat() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), SLOW_MS);
    return () => window.clearTimeout(timer);
  }, []);
  return (
    <div role="status" aria-label={t("convStates.loading")} className="kin-loading-chat py-4">
      <div className="shimmer-container flex flex-col gap-6" aria-hidden="true">
        <div className="flex justify-end">
          <Skeleton width="62%" height={64} radius={18} />
        </div>
        <div className="flex gap-3">
          <Skeleton width={32} height={32} radius={16} className="shrink-0" />
          <div className="flex min-w-0 flex-1 flex-col gap-2.5 pt-1">
            <Skeleton width={72} height={10} radius={5} />
            <Skeleton width="88%" height={10} radius={5} />
            <Skeleton width="94%" height={10} radius={5} />
            <Skeleton width="76%" height={10} radius={5} />
            <Skeleton width="52%" height={10} radius={5} />
          </div>
        </div>
        <div className="flex gap-3">
          <Skeleton width={32} height={32} radius={16} className="shrink-0" />
          <div className="flex min-w-0 flex-1 flex-col gap-2.5 pt-1">
            <Skeleton width={72} height={10} radius={5} />
            <Skeleton width="86%" height={100} radius={14} />
          </div>
        </div>
      </div>
      {slow && <p className="kin-swap mt-6 text-[12.5px] text-muted">{t("convStates.slow")}</p>}
    </div>
  );
}

/** Frame "Couldn't load": the bot's face failed, what happened in words, Try again and the way out to T3 Code. */
export function LoadFailedChat({
  bot,
  threadId,
  title,
  message,
}: {
  bot: Bot;
  threadId: string;
  title: string;
  message: string;
}) {
  const local = useApp((state) => state.machines?.find((machine) => machine.local)?.environmentId);
  const coarse = typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches === true;
  const [retrying, setRetrying] = useState(false);
  return (
    <div role="alert" className="kin-state-in mx-auto flex max-w-[440px] flex-col items-center py-16 text-center">
      <StatusFace bot={bot} status="failed" size={64} badge={false} />
      <h2 className="font-display mt-4 text-[18px] font-semibold text-fg">{t("convStates.loadFailed")}</h2>
      <p className="mt-2 text-[13.5px] leading-5 text-muted">{t("convStates.noAnswer", { title })}</p>
      <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
        <button
          type="button"
          disabled={retrying}
          aria-busy={retrying}
          onClick={() => {
            setRetrying(true);
            retryThread(threadId);
          }}
          className="kin-state-btn inline-flex h-9 items-center gap-2 rounded-lg bg-fill-2 px-4 text-[13px] font-medium text-fg hover:bg-hover disabled:opacity-60"
        >
          {retrying ? <Spinner size={13} /> : <RotateCwIcon size={14} aria-hidden="true" />} {t("words.tryAgain")}
        </button>
        {local && (
          <a
            href={t3AppLink(local, threadId, coarse)}
            target="_blank"
            rel="noreferrer"
            className="kin-state-btn inline-flex h-9 items-center gap-2 rounded-lg border border-line px-4 text-[13px] font-medium text-fg hover:bg-hover"
          >
            <ExternalLinkIcon size={14} aria-hidden="true" /> {t("convStates.openT3")}
          </a>
        )}
      </div>
      <code className="mt-4 max-w-full truncate rounded-md bg-fill-1 px-2 py-1 font-mono text-[11.5px] text-muted">
        thread {threadId.replace(/^thread-/, "").slice(0, 6)} · {message}
      </code>
    </div>
  );
}

/** Frame "Offline": an amber strip over the conversation. Retry now asks every connection to check itself again. */
export function OfflineBanner({ onRetry, threadId }: { onRetry: () => void; threadId?: string | null }) {
  const since = useOfflineSince();
  const waiting = useOutbox(threadId).length;
  return (
    <div
      role="status"
      className="kin-offline-bar flex min-h-12 shrink-0 items-center gap-3 border-b border-warn bg-warn-bg px-4 py-2 text-[13px] text-warn-text"
    >
      <WifiOffIcon size={15} aria-hidden="true" className="shrink-0" />
      <p className="min-w-0 flex-1">
        <strong className="font-semibold">
          {t("convStates.cantReach", {
            since: since !== null ? t("convStates.since", { time: clockTime(new Date(since)) }) : "",
          })}
        </strong>
        <span className="max-sm:hidden">
          {" "}
          · {waiting > 0 ? t("convStates.willSend", { count: waiting }) : t("convStates.draftStays")}
        </span>
      </p>
      <button
        type="button"
        onClick={onRetry}
        className="kin-state-btn inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-line bg-fill-1 px-3 text-[12.5px] font-medium text-fg hover:bg-hover"
      >
        <RotateCwIcon size={13} aria-hidden="true" /> {t("convStates.retryNow")}
      </button>
    </div>
  );
}

/** What your own message looks like while it waits: the bubble, and a line saying why it has not gone yet. */
export function WaitingBubble({ text, label, kind }: { text: string; label: ReactNode; kind: "outbox" | "queued" }) {
  return (
    <div className="kin-waiting fade-up mt-3 flex flex-col items-end" data-waiting={kind}>
      <div className="kin-user-bubble bubble max-w-[85%] rounded-[18px] px-3.5 py-[7px] text-[14px] leading-[22px] whitespace-pre-wrap [overflow-wrap:anywhere]">
        {text}
      </div>
      <p className="mt-1 flex items-center gap-1.5 px-1 text-[11.5px] text-muted">{label}</p>
    </div>
  );
}

/** Messages queued on this device because T3 was away: shown under the conversation until they go out. */
export function OutboxBubbles({ threadId }: { threadId: string }) {
  const entries = useOutbox(threadId);
  return (
    <>
      {entries.map((entry) => (
        <WaitingBubble key={entry.id} kind="outbox" text={entry.text} label={<>{t("convStates.queued")}</>} />
      ))}
    </>
  );
}

/**
 * Frame "Working": a message sent while the bot works waits in line after the current step, as your own bubble with
 * "In line · Atlas reads it after this step" under it. T3 keeps it as a queued run and its message, not a turn item,
 * so it is drawn from the runtime queue (Kinbot's "1 queued message" block is left out of a bot's chat for it).
 */
export function QueuedBubbles({ bot, threadId }: { bot: Bot; threadId: string }) {
  const queue = queuedWork(useRuntimeWork(threadId));
  const tasks = useApp((s) => s.tasks);
  const botsByThread = useBotsByThread();
  if (!queue.length) return null;
  const names = {
    routine: (id: string) => tasks.find((task) => task.id === id)?.title,
    thread: (id: string) => botsByThread.get(id)?.name,
  };
  return (
    <>
      {queue.map(({ run, message }) => {
        const sender = queuedSender(message, names);
        const text =
          sender?.text ||
          message?.text ||
          (message?.attachments.length
            ? message.attachments.map((a) => a.name).join(", ")
            : t("convStates.messageGone"));
        // A redo's block is for the bot: the person sees their note, under "Redo".
        const redo = sender ? null : parseRedo(text); // only the person's own message is a redo
        const shownText = redo?.redo ? redo.note.trim() || t("convStates.notRight") : text;
        const from = sender
          ? `${sender.kind === "routine" ? t("words.routine") : t("words.from")} · ${sender.label} · `
          : "";
        return (
          <WaitingBubble
            key={run.id}
            kind="queued"
            text={shownText}
            label={
              <>
                <ClockIcon size={12} aria-hidden="true" />
                {t("convStates.inLine", { from, name: bot.name })}
              </>
            }
          />
        );
      })}
    </>
  );
}

/** Frame "Archived": the bar that takes the composer's place. Reopen puts the chat back; New chat from here links to it. */
export function ArchivedBar({ bot, threadId, title }: { bot: Bot; threadId: string; title: string }) {
  const [busy, setBusy] = useState<"reopen" | "fork" | null>(null);
  const run = async (kind: "reopen" | "fork") => {
    if (busy) return;
    setBusy(kind);
    try {
      if (kind === "reopen") await archiveChat(bot, threadId, false);
      else {
        const created = await createChat(bot);
        chatDraft(bot, created).addRef({ threadId, title });
      }
    } catch (error) {
      toast(
        error instanceof Error ? error.message : kind === "reopen" ? t("words.reopenFailed") : t("words.newChatFailed"),
      );
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="chat-composer shrink-0 px-5 pb-5" style={botTokens(bot.color)}>
      <div
        role="region"
        aria-label={t("words.chatArchived")}
        className="kin-state-in mx-auto flex w-full max-w-[820px] flex-wrap items-center gap-3 rounded-[22px] border border-line bg-elevated px-4 py-3"
      >
        <ArchiveIcon size={16} aria-hidden="true" className="shrink-0 text-muted" />
        <div className="min-w-0 flex-1 basis-56">
          <p className="text-[14px] font-semibold text-fg">{t("words.chatArchived")}</p>
          <p className="text-[12.5px] text-muted">{t("convStates.reopenHint")}</p>
        </div>
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void run("fork")}
          className="kin-state-btn inline-flex h-10 items-center gap-2 rounded-lg border border-line px-3 text-[13px] font-medium text-fg hover:bg-hover disabled:opacity-60"
        >
          {busy === "fork" ? <Spinner size={13} /> : <GitBranchIcon size={14} aria-hidden="true" />}{" "}
          {t("convStates.newFromHere")}
        </button>
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void run("reopen")}
          className="kin-state-btn inline-flex h-10 items-center gap-2 rounded-lg bg-bot px-4 text-[13px] font-semibold text-on-bot disabled:opacity-60"
        >
          {busy === "reopen" ? <Spinner size={13} /> : <ArchiveIcon size={14} aria-hidden="true" />} {t("words.reopen")}
        </button>
      </div>
    </div>
  );
}

const STARTERS = [
  {
    icon: CalendarDaysIcon,
    get title() {
      return t("convStates.planTitle");
    },
    get hint() {
      return t("convStates.planSub");
    },
    get prompt() {
      return t("convStates.planPrompt");
    },
  },
  {
    icon: RepeatIcon,
    get title() {
      return t("convStates.morningTitle");
    },
    get hint() {
      return t("convStates.morningSub");
    },
    get prompt() {
      return t("convStates.morningPrompt");
    },
  },
  {
    icon: ServerIcon,
    get title() {
      return t("convStates.serverTitle");
    },
    get hint() {
      return t("convStates.serverSub");
    },
    get prompt() {
      return t("convStates.serverPrompt");
    },
  },
  {
    icon: UserRoundIcon,
    get title() {
      return t("convStates.learnTitle");
    },
    get hint() {
      return t("convStates.learnSub");
    },
    get prompt() {
      return t("convStates.learnPrompt");
    },
  },
] as const;

/**
 * Frame "Empty": a chat with nothing in it opens on the bot, not on a blank page. The four starters only put their
 * sentence in the composer (the draft), so nothing is sent until you send it.
 */
export function ChatWelcome({ bot, threadId }: { bot: Bot; threadId: string | null | undefined }) {
  return (
    <div className="kin-welcome mx-auto flex max-w-[600px] flex-col items-center py-12 text-center">
      <div className="kin-welcome-face">
        <Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={104} state="idle" />
      </div>
      <h2 className="font-display mt-4 text-[24px] font-semibold text-fg">{t("convStates.hi", { name: bot.name })}</h2>
      <p className="mt-2 max-w-[420px] text-[14px] leading-5 text-muted">{t("convStates.intro")}</p>
      <ul className="mt-6 grid w-full grid-cols-2 gap-2.5 max-sm:grid-cols-1">
        {STARTERS.map((starter, index) => (
          <li key={starter.title} className="kin-starter" style={{ ["--kin-step-i" as string]: index }}>
            <button
              type="button"
              onClick={() => {
                const draft = chatDraft(bot, threadId ?? null);
                draft.setText(starter.prompt);
              }}
              className={clsx(
                "flex w-full items-center gap-3 rounded-xl border border-line px-3.5 py-3 text-left hover:bg-hover max-sm:min-h-14",
              )}
            >
              <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-bot-bg text-bot-text">
                <starter.icon size={16} aria-hidden="true" />
              </span>
              <span className="min-w-0">
                <span className="block truncate text-[13.5px] font-medium text-fg">{starter.title}</span>
                <span className="block truncate text-[12px] text-muted">{starter.hint}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
