// The conversation's states that are not "a chat with messages" (frames 01 · Empty, Loading, Couldn't load, Offline,
// Archived): the welcome of a chat with nothing in it, the skeleton while T3 answers, the failure with Retry, the strip
// that says T3 can't be reached, the bar of an archived chat, and what waits in line under your own bubble.
// Each comes in with a short motion and goes with the state; reduced motion stops them (conversation.css).
import { QueuedMessage } from "./QueuedButtons";
import {
  ArchiveIcon,
  ArrowUpRightIcon,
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
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useEditsOut } from "../../lib/kinbot/queueEdits";
import { archiveChat, createChat } from "../../lib/kinbot/chatActions";
import { chatDraft } from "../../lib/chatDrafts";
import { t3AppLink } from "../../lib/botThreads";
import { useOfflineSince, useOutbox } from "../../lib/kinbot/offline";
import { useBrowserOffline } from "./PlainAlerts";
import { botTokens } from "../../lib/kinbot/botTokens";
import { clockTime } from "../../lib/messageTime";
import { queuedSender, queuedWork, useRuntimeWork } from "../../lib/runtimeApi";
import { parseRedo } from "../../lib/kinbot/redo";
import { useBotsByThread } from "../Cards";
import { retryThread, toast, useApp } from "../../store";
import type { Bot } from "../../lib/types";
import { Avatar } from "../Avatar";
import { Pill } from "../ui";
import { Skeleton } from "./Shimmer";
import { Card, Tile, useLoading } from "./finish";
import { StatusFace } from "./StatusFace";
import { t } from "../../lib/i18n";

/** After this long a skeleton says it is still waiting, so a slow T3 does not read as a frozen page. */
export const SLOW_MS = 2000;

/**
 * Frame "Loading": the conversation's shape, over the place it comes to. It lies on top of the real conversation, which
 * is drawn (and scrolled to its end) under it, and fades out once it is there: nothing jumps. The bot waits with its face on.
 */
export function LoadingChat({
  bot,
  loading,
}: {
  bot: Pick<Bot, "shape" | "color" | "avatarImage" | "name">;
  loading: boolean;
}) {
  const phase = useLoading(loading);
  const holding = phase === "waiting" || phase === "shown";
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!loading) return;
    const timer = window.setTimeout(() => setSlow(true), SLOW_MS);
    return () => window.clearTimeout(timer);
  }, [loading]);
  if (phase === "ready") return null;
  const face = (state: "idle" | "working") => (
    <span className="kin-bone-face" data-live={state === "working" ? "" : undefined}>
      <Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={32} state={state} />
    </span>
  );
  return (
    <div
      role={holding ? "status" : undefined}
      aria-label={holding ? t("convStates.loading") : undefined}
      aria-hidden={holding ? undefined : true}
      data-phase={phase}
      className="kin-loading-chat"
    >
      <div className="shimmer-container kin-loading-turns" aria-hidden="true">
        <Skeleton width="58%" height={66} radius={18} className="self-end" />
        <div className="kin-loading-turn">
          {face("idle")}
          <div>
            <Skeleton width={96} height={11} radius={5} />
            <Skeleton width="90%" height={11} radius={5} />
            <Skeleton width="96%" height={11} radius={5} />
            <Skeleton width="54%" height={11} radius={5} />
          </div>
        </div>
        <Skeleton width="36%" height={44} radius={18} className="self-end" />
        <div className="kin-loading-turn">
          {face("working")}
          <div>
            <Skeleton width={96} height={11} radius={5} />
            {[46, 58, 38].map((width) => (
              <span key={width} className="flex items-center gap-2.5">
                <Skeleton width={20} height={20} radius={7} />
                <Skeleton width={`${width}%`} height={11} radius={5} />
              </span>
            ))}
            <Skeleton width="94%" height={11} radius={5} className="mt-2" />
            <Skeleton width="72%" height={11} radius={5} />
            <Skeleton width="100%" height={104} radius={20} className="mt-1" />
          </div>
        </div>
        <p className="kin-loading-slow" data-shown={slow ? "" : undefined}>
          {slow ? t("convStates.slow") : "\u00a0"}
        </p>
      </div>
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
    <div
      role="alert"
      className="kin-state-in kin-chat-state mx-auto flex max-w-[440px] flex-col items-center text-center"
    >
      <StatusFace bot={bot} status="failed" size={88} badge={false} />
      <h2 className="font-display mt-6 text-[22px] leading-7 font-semibold text-fg">{t("convStates.loadFailed")}</h2>
      <p className="mt-2 text-[13.5px] leading-5 text-muted">{t("convStates.noAnswer", { title })}</p>
      <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
        <Pill
          loading={retrying}
          onClick={() => {
            setRetrying(true);
            retryThread(threadId);
          }}
        >
          <RotateCwIcon size={14} aria-hidden="true" /> {t("words.tryAgain")}
        </Pill>
        {local && (
          <a
            href={t3AppLink(local, threadId, coarse)}
            target="_blank"
            rel="noreferrer"
            data-pill="soft"
            className="kf-btn"
          >
            <ExternalLinkIcon size={14} aria-hidden="true" /> {t("convStates.openT3")}
          </a>
        )}
      </div>
      <code className="kf-inset mt-6 max-w-full truncate font-mono text-[11.5px] text-muted">
        thread {threadId.replace(/^thread-/, "").slice(0, 6)} · {message}
      </code>
    </div>
  );
}

/** Frame "Offline": an amber strip over the conversation. Retry now asks every connection to check itself again. */
export function OfflineBanner({ onRetry, threadId }: { onRetry: () => void; threadId?: string | null }) {
  const since = useOfflineSince();
  const waiting = useOutbox(threadId).length;
  const deviceDown = useBrowserOffline(); // (#291) the device has no network at all: say so plainly
  return (
    <div
      role="status"
      className="kin-offline-bar flex min-h-12 shrink-0 items-center gap-3 px-4 py-2 text-[13px] text-warn-text"
    >
      <WifiOffIcon size={15} aria-hidden="true" className="shrink-0" />
      <p className="min-w-0 flex-1">
        <strong className="font-semibold">
          {deviceDown
            ? t("alert.offline.title")
            : t("convStates.cantReach", {
                since: since !== null ? t("convStates.since", { time: clockTime(new Date(since)) }) : "",
              })}
        </strong>
        <span className="max-sm:hidden">
          {" "}
          ·{" "}
          {deviceDown
            ? waiting > 0
              ? t("alert.offline.text")
              : t("alert.offline.draft")
            : waiting > 0
              ? t("convStates.willSend", { count: waiting })
              : t("convStates.draftStays")}
        </span>
      </p>
      <Pill variant="soft" onClick={onRetry} className="kin-offline-retry">
        <RotateCwIcon size={13} aria-hidden="true" /> {t("convStates.retryNow")}
      </Pill>
    </div>
  );
}

/** What your own message looks like while it waits: the bubble, and a line saying why it has not gone yet. */
export function WaitingBubble({ text, label, kind }: { text: string; label: ReactNode; kind: "outbox" | "queued" }) {
  return (
    <div className="kin-waiting fade-up mt-3 flex flex-col items-end" data-waiting={kind}>
      <div
        className="kin-user-bubble bubble rounded-[18px] whitespace-pre-wrap [overflow-wrap:anywhere]"
        data-message-body="plain"
      >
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
        <WaitingBubble
          key={entry.id}
          kind="outbox"
          text={entry.text}
          label={
            <>
              <ClockIcon size={12} aria-hidden="true" />
              {t("alert.kept")}
            </>
          }
        />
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
  const state = useRuntimeWork(threadId);
  const queue = queuedWork(state);
  const line = state.loaded && !state.error ? queue.map(({ run }) => run.id).join() : null;
  useEditsOut(
    bot,
    threadId,
    useMemo(() => (line === null ? null : line.split(",").filter(Boolean)), [line]),
  );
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
        const label = (
          <>
            <ClockIcon size={12} aria-hidden="true" />
            {t(run.queueHeld ? "queue.held" : "convStates.inLine", { from, name: bot.name })}
          </>
        );
        // The person's own message: sent now, changed or taken out. What a routine or another bot sent isn't theirs to change.
        if (!sender && message)
          return (
            <QueuedMessage
              key={run.id}
              threadId={threadId}
              runId={run.id}
              text={shownText}
              label={label}
              editable={!redo?.redo && !!message.text}
            />
          );
        return <WaitingBubble key={run.id} kind="queued" text={shownText} label={label} />;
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
        className="kf-card kin-state-in composer-content mx-auto flex w-full flex-wrap items-center gap-x-3 gap-y-3 p-3.5"
      >
        <Tile>
          <ArchiveIcon size={18} aria-hidden="true" />
        </Tile>
        <div className="min-w-0 flex-1 basis-52">
          <p className="text-[14px] leading-5 font-semibold text-fg">{t("words.chatArchived")}</p>
          <p className="text-[12.5px] leading-[18px] text-balance text-muted">{t("convStates.reopenHint")}</p>
        </div>
        <div className="flex flex-wrap gap-2 max-sm:w-full max-sm:*:flex-1">
          <Pill
            variant="soft"
            disabled={busy !== null && busy !== "fork"}
            loading={busy === "fork"}
            onClick={() => void run("fork")}
          >
            <GitBranchIcon size={14} aria-hidden="true" /> {t("convStates.newFromHere")}
          </Pill>
          <Pill
            disabled={busy !== null && busy !== "reopen"}
            loading={busy === "reopen"}
            onClick={() => void run("reopen")}
          >
            <ArchiveIcon size={14} aria-hidden="true" /> {t("words.reopen")}
          </Pill>
        </div>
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
  // Looking at what it could do, the bot cheers up.
  const [tempted, setTempted] = useState(false);
  return (
    <div className="kin-welcome kin-chat-state mx-auto flex w-full max-w-[600px] flex-col items-center text-center">
      <div className="kin-welcome-stage" aria-hidden="true">
        <div className="kin-welcome-face">
          <Avatar
            shape={bot.shape}
            color={bot.color}
            picture={bot.avatarImage}
            size={116}
            state={tempted ? "excited" : "happy"}
          />
        </div>
        <span className="kin-welcome-floor" />
      </div>
      <h2 className="font-display mt-5 text-[28px] leading-9 font-semibold tracking-[-0.015em] text-fg">
        {t("convStates.hi", { name: bot.name })}
      </h2>
      <p className="mt-1.5 max-w-[420px] text-[14px] leading-[22px] text-balance text-muted">{t("convStates.intro")}</p>
      <ul
        className="mt-7 grid w-full grid-cols-2 gap-3 max-sm:grid-cols-1 max-sm:gap-2"
        onPointerEnter={() => setTempted(true)}
        onPointerLeave={() => setTempted(false)}
      >
        {STARTERS.map((starter, index) => (
          <li key={starter.title} className="kin-starter" style={{ ["--kin-step-i" as string]: index }}>
            <Card
              tint="var(--bot)"
              onClick={() => {
                const draft = chatDraft(bot, threadId ?? null);
                draft.setText(starter.prompt);
                document.querySelector<HTMLTextAreaElement>(".chat-composer textarea")?.focus({ preventScroll: true });
              }}
              className="flex h-full w-full items-center gap-3 p-3.5"
            >
              <Tile tint="bot">
                <starter.icon size={18} aria-hidden="true" />
              </Tile>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[14px] leading-5 font-medium text-fg">{starter.title}</span>
                <span className="block truncate text-[12.5px] leading-[18px] text-muted">{starter.hint}</span>
              </span>
              <ArrowUpRightIcon size={15} aria-hidden="true" className="kin-starter-go" />
            </Card>
          </li>
        ))}
      </ul>
    </div>
  );
}
