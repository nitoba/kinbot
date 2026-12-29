import {
  createContext,
  Fragment,
  memo,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
} from "react";
import clsx from "clsx";
import type { ExtraProps } from "streamdown";
import { defaultUrlTransform } from "../lib/safeUrl";
import {
  ArrowDownIcon,
  AudioLinesIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  GlobeIcon,
  MonitorIcon,
  PanelRightIcon,
} from "../icons";
import { Avatar } from "./Avatar";
import { botTokens } from "../lib/kinbot/botTokens";
import { ChatSwitcher } from "./kinbot/ChatSwitcher"; // The phone's chat switcher
import { ConversationHeader, PhoneHeader } from "./kinbot/ConversationHeader"; // The wide screen's breadcrumb header
import { BotTurn, LiveWork, RunSteps, WorkingLine, WorkLogProvider } from "./kinbot/WorkLog"; // The message head and the step timeline
import { ChatReceipt, ChatReceiptEnd } from "./kinbot/AppReceipt"; // (section 53) what the turn changed in apps without asking, with Undo
import { RedoMark, WhatIDid } from "./kinbot/WhatIDid"; // (#64) "What I did" under a turn that did something, and the line a redo leaves
import {
  ArchivedBar,
  ChatWelcome,
  LoadFailedChat,
  LoadingChat,
  OfflineBanner,
  OutboxBubbles,
  QueuedBubbles,
} from "./kinbot/ConversationStates"; // Empty, loading, failed, offline, archived, in line
import { BackNotice, LimitNotice } from "./kinbot/PlainAlerts"; // (#291) "Back", and the plan's limit in one line
import { useConversationFrame } from "./kinbot/useConversationFrame";
import { allT3Clients } from "../lib/t3"; // Retry now
import { botTextColor, bubbleColors } from "../lib/character";
import { BotMention, BotEvent, MENTION_FOCUS } from "./BotMention";
import { BotExchange } from "./BotExchange";
import { EmptyReplyNotice } from "./kinbot/SilentTurn"; // a turn that ended with nothing to read (#57)
import { PauseSlot } from "./kinbot/PauseCard"; // (section 54) a paused bot, and the messages that wait for it
import { StuckNotice } from "./kinbot/StuckNotice"; // The watchdog's notice in Kinbot's look (components/WatchdogNotice.tsx is left untouched and unused)
import {
  ApprovalCard,
  AutomatedCard,
  DateSep,
  ErrorLine,
  EventLine,
  FileCard,
  MessageTime,
  PageCard,
  QuestionCard,
  RoutineReportLine,
  SecretCard,
  ToolImage,
  useBotsByThread,
} from "./Cards";
import { McpSignInCard } from "./McpServers";
import { BrowserCard } from "./kinbot/BrowserCard"; // T3's browser, live in the conversation (#119)
import { DevServerPill, runningServers, useDevServers } from "./DevServers";
import { MessageMedia } from "./MessageMedia";
import { WorkspaceFileContext, WorkspaceResourceViewer } from "./WorkspaceResource";
import { messageMediaPath, workspaceFilePath } from "../lib/workspaceLinks";
import {
  fileGlyphKind,
  fileTypeLabel,
  messageFileLinks,
  soloFileLinkParagraph,
  soloMarkdownLink,
  aboutFilePrompt,
} from "../lib/fileCards";
import { FileCard as DocumentCard } from "./FileCard";
import { MessageFileStack } from "./MessageFileStack";
import { RichMarkdown, textOfNode } from "./RichMarkdown";
import { BoardItemChip } from "./BoardItemChip";
import { parseItemLink } from "../lib/projects";
import { ChatMessageActions } from "./ChatMessageActions";
import { ChatAttachmentList } from "./ChatAttachments";
import { PendingVoiceNotes, VoiceNoteBubble, voiceParts } from "./kinbot/VoiceNote";
import { ChatComposer } from "./ChatComposer";
import { CallRequests } from "./kinbot/CallApprovalCard";
import { openBotApps } from "../store";
import { ChatBanners } from "./ChatBanners";
import { ContextStrip } from "./kinbot/ContextStrip"; // (#65) The quiet strip above the composer
import { ContextDivider, ContinuedFromRow, ContinuedInRow } from "./kinbot/ContextDivider";
import { useChatContext } from "../lib/kinbot/useChatContext";
import { MessageImages } from "./ImageViewer";
import { ExecutorConnectCard } from "./ExecutorConnectCard";
import { VoiceDock, voiceChatSupported } from "./VoiceDock";
import { ListenButton } from "./kinbot/ListenButton";
import { ReadingBar } from "./kinbot/ReadingBar";
import { useReadAloud } from "../lib/kinbot/useReadAloud";
import { requestMicrophone } from "../lib/voiceChat";
import { isExecutorUrl } from "../lib/executor";
import { IconButton, Spinner } from "./ui";
import { ActivityAvatar } from "./ActivityAvatar";
import {
  botMainThreadKey,
  botReferenceKey,
  openDialog,
  botStatus,
  conversationStatus,
  loadOlderMessages,
  loadThreadMeta,
  markVisibleThreadRead,
  selectThread,
  sendMessage,
  setDetailsOpen,
  toast,
  useApp,
  useProjectsOn,
  watchThread,
} from "../store";
import { threadKey, threadTarget } from "../lib/t3";
import { threadNewsAt } from "../lib/notificationDots";
import { MachineBadge } from "./MachineBadge";
import { loadedRunFloor, runOrdinal, supplementSubagents, threadIdentity, threadLink } from "../lib/threadFamily";
import { ChangeCard } from "./kinbot/ChangeCard";
import { ReserveCard } from "./kinbot/ReserveCard";
import { useReserveEvents } from "../lib/kinbot/reserve";
import { CutAnswerCard } from "./kinbot/CutAnswerCard";
import { maybeCut, useCut, useWatchCut } from "../lib/kinbot/cutAnswer";
import { SkillOfferSlot } from "./kinbot/SkillOfferCard";
import { AppConnectCard } from "./kinbot/AppConnectCard";
import { UiCardSlot, UiDrawing, UiFailed } from "./kinbot/UiCardSlot";
import { BotPinned, PinBar, PinOffer } from "./kinbot/DashboardPin"; // (#307)
import { LocationCard } from "./kinbot/LocationCard"; // (#303)
import { LinkPreviews } from "./kinbot/LinkPreviews"; // (#302)
import { parseThreadLink } from "../lib/botMessages";
import { localCalendarKey, useLocalCalendar } from "../lib/messageTime";
import { OwnMemoryMissed } from "./kinbot/OwnMemoryLines"; // the owner's part of the memory didn't come
import { MemoryChips } from "./kinbot/MemoryChips";
import { HelperTeam } from "./kinbot/HelperTeam";
import { buildEntries, isActiveRun, modelSwitches, workingPhrases, type Entry } from "../lib/transcript";
import { sameEntry } from "../lib/sameEntry";
import { useKept } from "../lib/kinbot/threadParts";
import { useStableCallback } from "../lib/useStableCallback";
import { ownConversationRoutines, readRoutineReports, reportKey, type RoutineReport } from "../lib/routineReports";
import { threadMode } from "../lib/routines";
import { getTriggerDisplayModelName } from "../lib/modelTraits";
import { SideChatPill, SideChatSheet } from "./SideChat";
import { Sent } from "./kinbot/composer/Sent";
import type { Bot } from "../lib/types";
import { splitBubbles } from "../lib/chatBehavior";
import { chatDraft } from "../lib/chatDrafts";
import { replyLabel, replyText, type ReplyQuote } from "../lib/reply";
import { useRuntimeWork } from "../lib/runtimeApi";
import { QueuedWork } from "./QueuedWork";
import { PlanMessage, PlanItemMessage } from "./PlanMessage";
import { GoalCard } from "./GoalCard";
import { TaskChanges } from "./TaskChanges";
import { ChildApprovals, ForceStop } from "./RunControls";
import { BotThreadsCard } from "./BotThreads";
import { isBotChat } from "../lib/kinbot/chats";
import { MessageChatRefs } from "./kinbot/ChatRefs";
import { UserMessageText } from "./UserMessageText";
import { useChatScroll } from "../lib/chatScroll";
import "../mobile-chat.css";
import { t as tr } from "../lib/i18n";

const ConversationWork = memo(function ConversationWork({
  threadId,
  readOnly,
  queueDrawn = false,
  loadDrawn = false,
}: {
  threadId: string;
  readOnly: boolean;
  queueDrawn?: boolean;
  loadDrawn?: boolean;
}) {
  // a bot's chat draws its queue and its failed load itself
  const state = useRuntimeWork(threadId);
  return (
    <>
      {!queueDrawn && <QueuedWork state={state} />}
      {state.plans.slice(-3).map((plan) => (
        <ArtifactPlan key={plan.id} threadId={threadId} plan={plan} />
      ))}
      <GoalCard threadId={threadId} state={state} readOnly={readOnly} />
      {/* Keyed so a PR linked in two threads gets fresh chip state (read, hide rule, timer) per thread. */}
      <TaskChanges key={threadId} state={state} />
      {state.error && !loadDrawn && (
        <p className="my-2 text-[12px] text-muted" role="status">
          {tr("convo.taskUnavailable")}
        </p>
      )}
    </>
  );
});

const ArtifactPlan = memo(function ArtifactPlan({
  threadId,
  plan,
}: {
  threadId: string;
  plan: Parameters<typeof PlanMessage>[0]["plan"] & { runId?: string };
}) {
  const inTranscript = useApp((s) =>
    Object.values(s.threadData[threadId]?.items ?? {}).some(
      (item) => (item.type === "todo_list" || item.type === "proposed_plan") && item.planId === plan.id,
    ),
  );
  // A plan from a run older than the loaded rows belongs to history not shown yet.
  const beforeLoaded = useApp((s) => {
    const data = s.threadData[threadId];
    const floor = data ? loadedRunFloor(Object.values(data.items), data.runs, data.hasMoreHistory === true) : null;
    return floor !== null && (runOrdinal(plan.runId, data?.runs) ?? Infinity) < floor;
  });
  return inTranscript || beforeLoaded ? null : <PlanMessage plan={plan} />;
});

export function Chat({
  bot,
  threadId = botMainThreadKey(bot),
  onBack,
  embedded = false,
}: {
  bot: Bot;
  threadId?: string | null;
  onBack?: () => void;
  embedded?: boolean;
}) {
  useEffect(() => (threadId ? watchThread(threadId) : undefined), [threadId]);
  const data = useApp((s) => (threadId ? s.threadData[threadId] : undefined));
  const offline = useApp((s) => s.offline);
  const shell = useApp((s) => (threadId ? s.threads[threadId] : undefined));
  const threads = useApp((s) => s.threads);
  const identity = useKept(
    threadId && !(shell && isBotChat(bot, shell)) ? threadIdentity(bot, threadId, threads) : bot,
  ); // a chat of the bot speaks as the bot, not as a subagent
  const isChild = !!threadId && threadId !== bot.mainThreadId && threadId !== botMainThreadKey(bot);
  const tasks = useApp((s) => s.tasks);
  const bots = useApp((s) => s.bots);
  const routineRecords = useApp((s) => s.routineAlerts);
  // Routines that run in their own conversation leave one line each here; the latest few only.
  const ownRoutines = useMemo(
    () => ownConversationRoutines(bot, tasks, threads, Object.values(bots), routineRecords),
    [bot, tasks, threads, bots, routineRecords],
  );
  // The threads' run state is part of the key: T3 marks the task done once the prompt is sent, before the reply.
  const ownRoutineKey = ownRoutines
    .map((task) => reportKey(task, task.threadId ? threads[task.threadId] : undefined))
    .join("|");
  const [routineReports, setRoutineReports] = useState<RoutineReport[]>([]);
  // A new-thread dispatch is recorded before its conversation exists in history. Retry that one
  // read a handful of times while the chat is open instead of leaving a permanent "not found".
  const [routineRetry, setRoutineRetry] = useState(0);
  useEffect(() => {
    setRoutineRetry(0);
  }, [ownRoutineKey]);
  useEffect(() => {
    if (threadId !== bot.mainThreadId || ownRoutines.length === 0) {
      setRoutineReports([]);
      return;
    }
    let live = true;
    readRoutineReports(bot, tasks, threads, Object.values(bots), routineRecords)
      .then((reports) => {
        if (live) setRoutineReports(reports);
      })
      .catch(() => {
        if (live) setRoutineReports([]);
      });
    return () => {
      live = false;
    };
  }, [bot.slug, bot.mainThreadId, threadId, ownRoutineKey, routineRetry]);
  const unresolvedNewThread = routineReports.some(
    (report) =>
      report.threadId === null &&
      report.state === "unavailable" &&
      report.summary === tr("rr.noConversation") &&
      ownRoutines.some((task) => task.id === report.id && threadMode(task) === "new_thread"),
  );
  useEffect(() => {
    if (!unresolvedNewThread || routineRetry >= 10) return;
    const timer = window.setTimeout(() => setRoutineRetry((count) => count + 1), 6_000);
    return () => window.clearTimeout(timer);
  }, [unresolvedNewThread, routineRetry, ownRoutineKey]);
  const detailsOpen = useApp((s) => s.detailsOpen);
  const dialog = useApp((s) => s.dialog);
  const exchangeBotSlug = useApp((s) => s.exchangeBotSlug);
  const exchangeBot = useApp((s) =>
    exchangeBotSlug ? (s.bots[exchangeBotSlug] ?? s.historicalBots[exchangeBotSlug]) : undefined,
  );
  // Read receipts are strict: a hidden tab, a modal or a narrow-screen drawer does not clear unread.
  // Opening, closing an overlay, returning to the tab, or a new completion retries the acknowledgement.
  // Keyed on news, not lastVisitedAt, so marking the open chat unread is not undone at once.
  const newsAt = threadNewsAt(shell);
  useEffect(() => {
    void markVisibleThreadRead();
  }, [threadId, dialog, detailsOpen, exchangeBotSlug, newsAt, shell?.pendingRuntimeRequest?.id]);
  useEffect(() => {
    const read = () => {
      if (document.visibilityState === "visible") void markVisibleThreadRead();
    };
    document.addEventListener("visibilitychange", read);
    window.addEventListener("focus", read);
    return () => {
      document.removeEventListener("visibilitychange", read);
      window.removeEventListener("focus", read);
    };
  }, [threadId]);
  const archived = useApp((s) => s.bots[bot.slug]?.mainThreadId !== bot.mainThreadId);
  const settings = useApp((s) => s.settings);
  const botsByThread = useBotsByThread();
  // The title only gives up room when the dev server pill actually takes it.
  const hasDevServers = runningServers(useDevServers(bot)).length > 0;
  const vault = useApp((s) => s.vault);
  const vaultSites = useMemo(
    () => Object.fromEntries((vault ?? []).flatMap((i) => (i.type === "login" ? [[i.id, i.domain || i.title]] : []))),
    [vault],
  );
  const [openFile, setOpenFile] = useState<string | null>(null);
  // On the phone (onBack is only passed there) the title opens the bot's chats as a bottom sheet
  const [switching, setSwitching] = useState(false);
  const titleButton = useRef<HTMLButtonElement>(null);
  const switcher = !!onBack;
  const [voiceChat, setVoiceChat] = useState(false);
  const voiceCalls = useApp((s) => (threadId ? s.threadMeta?.[threadId]?.voiceCalls : undefined));
  useEffect(() => {
    setVoiceChat(false);
    if (!threadId) return;
    void loadThreadMeta(threadId);
    const refresh = () => {
      if (document.visibilityState === "visible") void loadThreadMeta(threadId);
    };
    document.addEventListener("visibilitychange", refresh);
    return () => document.removeEventListener("visibilitychange", refresh);
  }, [threadId]);

  const items = useMemo(() => {
    const loaded = Object.values(data?.items ?? {});
    return supplementSubagents(
      loaded,
      Object.values(data?.subagents ?? {}),
      threadId ?? "",
      loadedRunFloor(loaded, data?.runs ?? {}, data?.hasMoreHistory === true),
    );
  }, [data?.items, data?.subagents, data?.runs, data?.hasMoreHistory, threadId]);
  const providers = useApp((s) => s.providers);
  const sideChat = useApp((s) => s.sideChat);
  const runs = useMemo(() => Object.values(data?.runs ?? {}), [data?.runs]);
  const switches = useMemo(
    () =>
      modelSwitches(runs, (selection) => {
        const provider = providers.find((p) => p.instanceId === selection.instanceId);
        const model = provider?.models.find((m) => m.slug === selection.model);
        return model ? getTriggerDisplayModelName(model, provider?.driver) : selection.model;
      }),
    [runs, providers],
  );
  // Titles of the local threads that sent reports here; a string, so other threads' updates don't rebuild the chat.
  const senderIds = useMemo(
    () => [
      ...new Set(
        items.flatMap((i) =>
          i.type === "user_message" && typeof i.senderThreadId === "string" ? [i.senderThreadId] : [],
        ),
      ),
    ],
    [items],
  );
  const senderTitles = useApp((s) => JSON.stringify(senderIds.map((id) => s.threads[id]?.title ?? null)));
  const threadTitle = useMemo(() => {
    const titles: (string | null)[] = JSON.parse(senderTitles);
    const byId = new Map(senderIds.map((id, index) => [id, titles[index] ?? undefined]));
    return (id: string) => byId.get(id) ?? undefined;
  }, [senderIds, senderTitles]);
  const reserveEvents = useReserveEvents(threadId); // (#423)
  useWatchCut(threadId, embedded || archived || !data || data.stale === true ? null : maybeCut(runs, items)); // (section 54)
  const cut = useCut(threadId)?.runId;
  const timeZone = useLocalCalendar();
  const calendar = localCalendarKey();
  const entries = useMemo(
    () =>
      buildEntries(items, {
        bot,
        botsByThread,
        tasks,
        requests: data?.requests ?? {},
        vaultSites,
        voiceCalls,
        modelSwitches: switches,
        routineReports,
        reserve: reserveEvents,
        cut,
        threadTitle,
      }),
    [
      items,
      bot,
      botsByThread,
      threadTitle,
      tasks,
      data?.requests,
      vaultSites,
      voiceCalls,
      switches,
      routineReports,
      reserveEvents,
      cut,
      timeZone,
    ],
  );
  useReadAloud({
    threadId,
    entries,
    label: identity.name,
    bot: bot.slug,
    live: !!data && data.stale !== true && !embedded && !archived,
  }); // (#75) Read new replies aloud; remember the replies' words for dictation
  const activeRun = runs
    .filter((run) => isActiveRun(run) && run.status !== "queued")
    .sort((a, b) => b.ordinal - a.ordinal)[0];
  // A stale paint is history: it cannot say a run is going on right now.
  const working = Boolean(activeRun) && !shell?.pendingRuntimeRequest && data?.stale !== true;
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!working) return;
    const t = window.setInterval(() => setTick((x) => x + 1), 3500);
    return () => window.clearInterval(t);
  }, [working]);
  const phrases = working ? workingPhrases(items, activeRun?.id ?? null) : [];
  const phrase =
    activeRun?.status === "preparing" ? tr("words.gettingReady") : phrases.length ? phrases[tick % phrases.length] : "";
  const summarizingNow = useChatContext(threadId).summarizing.state === "running";
  const frame = useConversationFrame({ bot, threadId, embedded, shell, data, activeRunId: activeRun?.id ?? null }); // The Conversation screen's header, states and queue
  const putAway = archived || (!!shell?.archivedAt && threadId !== bot.mainThreadId);
  const status = isChild && threadId ? conversationStatus(threadId) : botStatus(bot);
  // A page that is not live says so where the Bot's status goes. "Offline" is only claimed when the
  // browser says so or a live socket went away; otherwise the rows are simply a saved copy.
  const statusText = offline
    ? data?.stale
      ? tr("convo.offlineSaved")
      : tr("words.offline")
    : data?.stale
      ? tr("convo.savedCopy")
      : statusLine(status);

  const {
    scroller,
    showJump,
    onScrollCapture,
    onUserScrollIntent,
    visibleEntries,
    drawn,
    hiddenCount,
    line,
    loadEarlier,
    revealEntry,
    leaving,
  } = useChatScroll({ threadKey: threadId ?? `bot:${bot.slug}`, loaded: data?.loaded === true, entries });
  // Only the latest messages are mounted, so the day they open on can have its divider further up.
  // (#66) The chips sit under the last answer of each of the last few runs, so a long chat doesn't ask once for every turn it has had.
  const memoryChipRuns = useMemo(() => {
    const last = new Map<string, string>();
    for (const entry of entries) if (entry.kind === "bot" && entry.runId) last.set(entry.runId, entry.id);
    return new Set([...last.values()].slice(-4));
  }, [entries]);
  // All of them, on the page or not: what each message shows of the work stays the same as older ones come in over it.
  const entryIds = useMemo(() => entries.map((entry) => entry.id), [entries]);
  // (#119) Until the run writes, its Browser card sits under the live steps, as the board draws it.
  const liveBrowser =
    working && !embedded && !frame.runHasMessage
      ? visibleEntries.find((e) => e.kind === "browser" && e.runId === (activeRun?.id ?? null))
      : undefined;
  const openDay =
    visibleEntries[0]?.kind === "date" ? undefined : entries.slice(0, hiddenCount).findLast((e) => e.kind === "date");
  // Older rows of a bounded thread come from T3 page by page; reveal them once they've rendered as hidden entries.
  const [olderLoading, setOlderLoading] = useState(false);
  const [revealOlder, setRevealOlder] = useState<string | null>(null);
  const [stuckThread, setStuckThread] = useState<string | null>(null);
  useEffect(() => {
    if (revealOlder && revealOlder === threadId && hiddenCount > 0) {
      setRevealOlder(null);
      loadEarlier();
    }
  }, [revealOlder, threadId, hiddenCount, loadEarlier]);
  const showEarlier = () => {
    if (hiddenCount > 0) return loadEarlier();
    if (!threadId || olderLoading) return;
    setOlderLoading(true);
    void loadOlderMessages(threadId)
      .then((added) => {
        setRevealOlder(added ? threadId : null);
        setStuckThread(added ? null : threadId);
      })
      .finally(() => setOlderLoading(false));
  };
  // Scrolling up asks for earlier messages before the ones here run out. After a failed load, the button is there to try again.
  const earlierButton = useRef<HTMLButtonElement>(null);
  const loadAhead = useEffectEvent((seen: IntersectionObserverEntry[]) => {
    if (seen.at(-1)?.isIntersecting && hiddenCount === 0) showEarlier();
  });
  const hasEarlier = hiddenCount > 0 || (!!data?.hasMoreHistory && !offline && !data.stale);
  useEffect(() => {
    if (!hasEarlier || !earlierButton.current || !showJump || olderLoading || stuckThread === threadId) return;
    const observer = new IntersectionObserver(loadAhead, { root: scroller.current, rootMargin: "800% 0px 0px" });
    observer.observe(earlierButton.current);
    return () => observer.disconnect();
  }, [hasEarlier, showJump, olderLoading, stuckThread, threadId, visibleEntries]);
  const workspace = useMemo(
    () => ({ workspaceRoot: bot.workspaceRoot, threadId, openFile: setOpenFile }),
    [bot.workspaceRoot, threadId],
  );
  // Ask in the conversation on screen (a side chat or child thread, not always the main one); a failed send must not vanish with the closed viewer.
  const askAboutFile = useCallback(
    async (fileName: string, text: string, path: string | null = null) => {
      if (!threadId) throw new Error(tr("convo.unavailable"));
      await sendMessage(bot.slug, aboutFilePrompt(fileName, path, text), [], threadId);
    },
    [bot.slug, threadId],
  );

  const greeting = data?.loaded && !entries.some((e) => e.kind === "user" || e.kind === "bot");
  const reply = useStableCallback((text: string, itemId?: string, partial?: boolean) =>
    chatDraft(bot, threadId).setReply(
      threadId && itemId ? { text, threadId, itemId, ...(partial ? { replyPart: true } : {}) } : text,
    ),
  );
  const [jumpTarget, setJumpTarget] = useState<string | null>(null);
  const [jumpStatus, setJumpStatus] = useState("");
  const jumpThread = useRef(threadId);
  jumpThread.current = threadId;
  useEffect(() => {
    setJumpTarget(null);
    setJumpStatus("");
  }, [threadId]);
  // A jump's result is a live message: clear it so the next, even identical, result is announced again.
  useEffect(() => {
    if (!jumpStatus) return;
    const timer = window.setTimeout(() => setJumpStatus(""), 1000);
    return () => window.clearTimeout(timer);
  }, [jumpStatus]);
  const jumpToQuote = useStableCallback(async (quote: ReplyQuote) => {
    if (typeof quote === "string" || quote.threadId !== threadId || !threadId) {
      setJumpStatus(tr("convo.originalGone"));
      return;
    }
    setJumpStatus(tr("convo.originalLoading"));
    while (!useApp.getState().threadData[threadId]?.items[quote.itemId]) {
      const added = await loadOlderMessages(threadId);
      if (jumpThread.current !== threadId) return;
      if (!added) {
        setJumpStatus(tr("convo.originalGone"));
        return;
      }
    }
    setJumpTarget(quote.itemId);
  });
  useEffect(() => {
    if (!jumpTarget) return;
    const entry = entries.find((candidate) => candidate.id === jumpTarget);
    if (!entry) {
      setJumpStatus(tr("convo.originalGone"));
      setJumpTarget(null);
      return;
    }
    const element = Array.from(scroller.current?.querySelectorAll<HTMLElement>("[data-chat-entry]") ?? []).find(
      (node) => node.dataset.chatEntry === jumpTarget,
    );
    if (!element) {
      revealEntry(jumpTarget);
      return;
    }
    leaving();
    element.scrollIntoView({ block: "center" });
    element.focus({ preventScroll: true });
    element.classList.remove("chat-jump-highlight");
    void element.offsetWidth;
    element.classList.add("chat-jump-highlight");
    window.setTimeout(() => element.classList.remove("chat-jump-highlight"), 2000);
    setJumpStatus(tr("convo.originalReached"));
    setJumpTarget(null);
  }, [jumpTarget, entries, visibleEntries]);
  const citeTo = useRef<((quote: string) => void) | null>(null);
  const cite = useStableCallback((quote: string) => citeTo.current?.(quote));
  const voiceObservation = useMemo(() => {
    const lastUser = entries.findLastIndex((e) => e.kind === "user");
    const replies = entries.slice(lastUser + 1).flatMap((e) => (e.kind === "bot" && e.text ? [e] : []));
    return {
      replyId: replies.at(-1)?.id ?? null,
      replyText: replies.map((e) => e.text).join("\n\n"),
      working,
      waiting: !!shell?.pendingRuntimeRequest,
    };
  }, [entries, working, shell?.pendingRuntimeRequest]);

  return (
    <section
      className="chat-view relative flex h-full min-w-0 flex-1 flex-col bg-chat"
      style={botTokens(bot.color)} // the whole conversation wears its bot's colour
    >
      <div className="contents" inert={!!exchangeBot}>
        <span className="sr-only" role="status">
          {jumpStatus}
        </span>
        {offline && frame.frame && (
          <OfflineBanner
            threadId={threadId}
            onRetry={() => {
              for (const client of allT3Clients()) client.checkAlive();
            }}
          />
        )}
        {frame.frame && <BackNotice threadId={threadId} />}
        {/* (#291) "Back · Message sent." */}
        {frame.frame &&
          (onBack ? (
            <PhoneHeader
              bot={bot}
              identity={identity}
              threadId={threadId}
              status={status}
              statusText={offline || data?.stale ? statusText : ""}
              onBack={onBack}
            />
          ) : (
            <ConversationHeader
              bot={bot}
              threadId={threadId}
              working={working}
              statusText={offline || data?.stale ? statusText : ""}
            />
          ))}
        {!embedded && !frame.frame && (
          <header className="chat-header pointer-events-none absolute inset-x-0 top-0 z-10 flex h-[52px] items-center justify-center bg-gradient-to-b from-[var(--bg-chat)] from-50% to-transparent px-3">
            {(onBack || isChild) && (
              <IconButton
                onClick={
                  isChild
                    ? () => selectThread(bot, shell?.lineage.parentThreadId ?? bot.mainThreadId ?? threadId)
                    : onBack
                }
                className="chat-back pointer-events-auto absolute left-2"
                aria-label={isChild ? tr("convo.backParent") : tr("words.back")}
              >
                <ChevronLeftIcon size={24} />
              </IconButton>
            )}
            <button
              ref={titleButton}
              onClick={switcher ? () => setSwitching(true) : () => setDetailsOpen(!detailsOpen)}
              {...(switcher && { "aria-haspopup": "dialog", "aria-expanded": switching })}
              className={clsx(
                "chat-title pointer-events-auto flex h-8 items-center gap-2 rounded-full border border-line bg-chat/80 pr-3.5 pl-1.5 backdrop-blur hover:bg-hover",
                hasDevServers ? "max-w-[35%] max-sm:max-w-[55%]" : "max-w-[55%]",
              )}
              title={switcher ? tr("words.switchChat") : tr("convo.viewDetails")}
            >
              <ActivityAvatar
                threadId={threadId}
                status={status}
                shape={identity.shape}
                color={identity.color}
                picture={identity.avatarImage}
                size={onBack ? 26 : 24}
                badge
                badgeSilent
              />
              <span className="chat-title-text min-w-0">
                <span className="chat-title-name flex min-w-0 items-center gap-1.5 text-[13.5px]">
                  <span className="truncate">{identity.name}</span>
                  {threadId && threadTarget(threadId).environmentId && (
                    <MachineBadge environmentId={threadTarget(threadId).environmentId!} />
                  )}
                </span>
                {statusText && <span className="chat-status block truncate text-[11px] text-muted">{statusText}</span>}
              </span>
              {switcher && <span className="sr-only">{tr("convo.switchChatSr")}</span>}
              {/* The name says what the button does, after all the visible text */}
            </button>
            <div className="pointer-events-auto absolute right-3 flex items-center gap-1">
              <DevServerPill bot={bot} />
              <IconButton
                className="chat-computer"
                title={tr("words.openComputer")}
                onClick={() => openDialog({ kind: "computer", slug: bot.slug })}
              >
                <MonitorIcon size={16} />
              </IconButton>
              {!detailsOpen && (
                <IconButton
                  className="chat-show-details"
                  title={tr("convo.showDetails")}
                  onClick={() => setDetailsOpen(true)}
                >
                  <PanelRightIcon size={16} />
                </IconButton>
              )}
            </div>
          </header>
        )}
        {switching && <ChatSwitcher bot={bot} returnFocus={titleButton} onClose={() => setSwitching(false)} />}

        <div className="kin-lines-place relative flex min-h-0 flex-1 flex-col">
          <div
            ref={scroller}
            data-keep-place=""
            onScrollCapture={onScrollCapture}
            onWheelCapture={onUserScrollIntent}
            onPointerDownCapture={onUserScrollIntent}
            onTouchStartCapture={onUserScrollIntent}
            onKeyDownCapture={onUserScrollIntent}
            className="chat-scroller scroll-thin min-h-0 flex-1 overflow-y-auto"
            data-summarizing={summarizingNow ? "" : undefined} /* (#65) The chat dims while the summary is written */
          >
            <WorkspaceFileContext value={workspace}>
              <div
                className={clsx(
                  "chat-messages mx-auto flex w-full max-w-[752px] flex-col px-4 pb-4",
                  embedded ? "pt-3" : frame.frame ? "kin-conv pt-4" : "pt-16",
                )}
              >
                {/* kin-conv, the frames' messages; one 720 px column (752 with the gutters) as on the boards */}
                <ChatBanners
                  bot={bot}
                  threadId={threadId}
                  data={data}
                  isChild={isChild}
                  offline={offline}
                  skipLoading
                />
                {/* The loading state below is the frames' */}
                {
                  !data?.loaded &&
                    threadId &&
                    (data?.copyChecked && offline ? (
                      // Nothing kept for this conversation, and no network to ask: say it instead of spinning.
                      // Online, an empty spinner is honest: the snapshot is on its way.
                      <div
                        className="mx-auto flex w-full max-w-[320px] flex-col items-center py-16 text-center"
                        role="status"
                      >
                        <h2 className="text-[16px] font-medium">{tr("words.notOnDevice")}</h2>
                        <p className="mt-1 text-[13.5px] text-muted">{tr("words.loadsWhenReachable")}</p>
                      </div>
                    ) : embedded ? (
                      <div className="flex justify-center py-10 text-muted">
                        <Spinner size={18} />
                      </div>
                    ) : null) /* The skeleton of a conversation lies over it (LoadingChat, below) */
                }
                {frame.loadFailed && frame.frame && threadId && (
                  <LoadFailedChat
                    bot={bot}
                    threadId={threadId}
                    title={shell?.title || bot.name}
                    message={data?.loadError ?? ""}
                  />
                )}
                {greeting && !frame.loadFailed && !embedded && <ChatWelcome bot={bot} threadId={threadId} />}
                {/* The welcome of a chat with nothing in it (it replaced the greeting bubble) */}
                {hasEarlier && (
                  <button
                    ref={earlierButton}
                    className="kf-hit mx-auto my-3 rounded-full bg-card px-4 py-2 text-[13px] text-muted hover:bg-hover disabled:opacity-60"
                    disabled={olderLoading}
                    onClick={showEarlier}
                  >
                    {olderLoading ? tr("words.loading") : tr("convo.loadEarlier")}
                  </button>
                )}
                {openDay?.kind === "date" && <DateSep at={openDay.at} />}
                <WorkLogProvider items={items} runs={runs} entryIds={entryIds} workspaceRoot={bot.workspaceRoot}>
                  {/* The steps and run times the bot's message heads read */}
                  {drawn(
                    visibleEntries.map((e, i) =>
                      e === liveBrowser ? (
                        <Fragment key={e.id} />
                      ) : (
                        <div key={e.id} ref={line} className="chat-entry kin-line" data-chat-entry={e.id} tabIndex={-1}>
                          <EntryView
                            calendar={calendar}
                            entry={e}
                            prev={visibleEntries[i - 1]}
                            bot={bot}
                            identity={identity}
                            threadId={threadId!}
                            onOpenFile={setOpenFile}
                            onReply={archived ? undefined : reply}
                            putAway={putAway}
                            onCite={archived ? undefined : cite}
                            onJump={jumpToQuote}
                            accent={settings?.accent ?? "bot"}
                            onAsk={archived ? undefined : askAboutFile}
                          />
                          <RunSteps entryId={e.id} color={identity.color} />
                          {/* The run's steps recorded after this entry */}
                          <ChatReceipt
                            entryId={e.id}
                            bot={bot}
                            identity={identity}
                            threadId={threadId!}
                            readOnly={archived}
                          />
                          <WhatIDid entryId={e.id} bot={bot} identity={identity} threadId={threadId!} />
                          {/* (#64) What the turn did, checked */}
                          {e.kind === "bot" && e.runId && !e.streaming && threadId && memoryChipRuns.has(e.id) && (
                            <MemoryChips bot={bot} threadId={threadId} runId={e.runId} />
                          )}
                          {/* (#66) "Remembered 1 thing · See" under the turn's last answer */}
                        </div>
                      ),
                    ),
                  )}
                  {threadId && !embedded && (
                    <ChatReceiptEnd bot={bot} identity={identity} threadId={threadId} readOnly={archived} />
                  )}
                  {threadId && !embedded && <ContinuedInRow bot={bot} threadId={threadId} />}
                  {/* (#65) "Continued in …" */}
                  {threadId && !embedded && <OutboxBubbles threadId={threadId} />}
                  {threadId && !embedded && <PendingVoiceNotes threadId={threadId} />}
                  {/* (#298) voice messages being written down, or that couldn't be */}
                  {/* What waits for the connection */}
                  {threadId && (
                    <ConversationWork
                      threadId={threadId}
                      readOnly={archived}
                      queueDrawn={frame.frame}
                      loadDrawn={frame.loadFailed && frame.frame}
                    />
                  )}
                  {threadId && !embedded && !archived && <LimitNotice bot={bot} threadId={threadId} />}
                  {/* (#291) the plan's limit, and when it is back */}
                  {threadId && !embedded && !working && !archived && <CutAnswerCard threadId={threadId} bot={bot} />}
                  {threadId && frame.frame && !working && !archived && (
                    <EmptyReplyNotice bot={bot} threadId={threadId} runs={runs} items={items} />
                  )}
                  {/* "finished without replying", with Try again */}
                  {threadId && (
                    <StuckNotice
                      bot={bot}
                      threadId={threadId}
                      currentThreadId={threadId}
                      active={!offline && data?.stale !== true && (working || !!shell?.pendingRuntimeRequest)}
                    />
                  )}
                  {threadId && !archived && <ChildApprovals bot={bot} threadId={threadId} />}
                  {threadId && <ForceStop threadId={threadId} items={items} readOnly={archived} />}
                  {working && !embedded && !frame.runHasMessage && (
                    <LiveWork
                      bot={bot}
                      identity={identity}
                      threadId={threadId}
                      runId={activeRun?.id ?? null}
                      phrase={phrase}
                    />
                  )}
                  {/* The timeline builds while the bot has not written yet */}
                  {liveBrowser && (
                    <div className="chat-entry" data-chat-entry={liveBrowser.id} tabIndex={-1}>
                      <EntryView
                        calendar={calendar}
                        entry={liveBrowser}
                        bot={bot}
                        identity={identity}
                        threadId={threadId!}
                        onOpenFile={setOpenFile}
                        accent={settings?.accent ?? "bot"}
                      />
                    </div>
                  )}
                  {/* The Browser card of a run that has not written yet goes under its steps (#119) */}
                  {working && frame.runHasMessage && (
                    <WorkingLine runId={activeRun?.id ?? null} phrase={phrase} indent />
                  )}
                  {working && embedded && !frame.runHasMessage && (
                    <div className="fade-up flex items-center gap-2 py-2 pl-1 text-[13px]">
                      <ActivityAvatar
                        threadId={threadId}
                        status="working"
                        shape={identity.shape}
                        color={identity.color}
                        picture={identity.avatarImage}
                        size={20}
                      />
                      <span className="shimmer-text">{phrase}</span>
                    </div>
                  )}
                </WorkLogProvider>
                {threadId && frame.frame && <QueuedBubbles bot={bot} threadId={threadId} />}
                {threadId && !embedded && !archived && <PauseSlot bot={bot} threadId={threadId} />}
                {/* Messages in line, after the current step */}
                {threadId === bot.mainThreadId && !embedded && <BotThreadsCard bot={bot} />}
              </div>
            </WorkspaceFileContext>
          </div>
          {!embedded && threadId && (
            <LoadingChat
              key={threadId}
              bot={identity}
              loading={!data?.loaded && !frame.loadFailed && !(data?.copyChecked && offline)}
            />
          )}
          {showJump && (
            <button
              onClick={() => {
                const el = scroller.current;
                if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
              }}
              className="kin-jump absolute bottom-3 left-1/2 z-10 grid size-9 -translate-x-1/2 place-items-center rounded-full"
              aria-label={tr("convo.scrollLatest")}
            >
              <ArrowDownIcon size={15} />
            </button>
          )}
        </div>

        {threadId && !embedded && <SideChatPill parentThreadId={threadId} />}
        {voiceChat && threadId && (
          <VoiceDock
            bot={identity === bot ? bot : { ...bot, ...identity }}
            threadId={threadId}
            observation={voiceObservation}
            onEnd={() => setVoiceChat(false)}
          />
        )}
        {threadId && !embedded && !archived && !frame.archived && <OwnMemoryMissed bot={bot} threadId={threadId} />}
        {threadId && !embedded && !archived && !frame.archived && <ContextStrip bot={bot} threadId={threadId} />}
        {threadId && !embedded && !archived && !frame.archived && <ReadingBar />}
        {/* (#75) "Reading Atlas's reply aloud · Stop" */}
        {/* ("Acesso fino") A call of this bot's waiting for the person, above the place to write. */}
        {!embedded && !archived && (
          <div className="kin-chat-calls">
            <CallRequests bots={[bot.slug]} place={{ threadId }} onOpenAccess={openBotApps} />
          </div>
        )}
        {archived ? (
          <div className="shrink-0 px-5 py-5 text-center text-[13px] text-muted">{tr("convo.archivedReadOnly")}</div>
        ) : frame.archived && threadId ? (
          <ArchivedBar bot={bot} threadId={threadId} title={shell?.title || bot.name} />
        ) : (
          <ChatComposer
            key={threadId ?? bot.slug}
            placeholder={frame.frame ? frame.composerHint : undefined}
            unstarted={greeting === true && !frame.loadFailed && !embedded}
            bot={bot}
            threadId={threadId}
            citeTo={citeTo}
            working={working}
            embedded={embedded}
            offline={offline}
            inVoiceChat={voiceChat}
            onVoiceChat={async () => {
              if (!threadId || !voiceChatSupported()) return;
              const problem = await requestMicrophone();
              if (problem) toast(problem);
              else setVoiceChat(true);
            }}
          />
        )}
        {openFile && (
          <FileViewer
            bot={bot}
            threadId={threadId}
            path={openFile}
            onOpenFile={setOpenFile}
            onClose={() => setOpenFile(null)}
            onAsk={archived ? undefined : askAboutFile}
          />
        )}
      </div>
      {exchangeBot && !embedded && <BotExchange bot={bot} other={exchangeBot} />}
      {!embedded && threadId && sideChat?.parentThreadId === threadId && (
        <SideChatSheet bot={bot} parentThreadId={threadId} threadId={sideChat.threadId}>
          <Chat key={sideChat.threadId} bot={bot} threadId={sideChat.threadId} embedded />
        </SideChatSheet>
      )}
    </section>
  );
}

/**
 * A report from a thread that isn't a Bot (a launched thread, a delegated task, a thread on another machine):
 * one line like a Bot-to-Bot message, which opens to the full message and a link to the thread.
 */
function ThreadReport({ entry, bot }: { entry: Extract<Entry, { kind: "thread-report" }>; bot: Bot }) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  // Subscribed so the badge drops once the machines load and name this machine's own environment id.
  useApp((s) => s.machines);
  const remote = entry.sender?.environmentId
    ? (threadTarget(threadKey({ threadId: entry.sender.threadId, environmentId: entry.sender.environmentId }))
        .environmentId ?? null)
    : null;
  return (
    <div className="thread-report fade-up flex flex-col items-center px-2 py-3 text-[12.5px] text-muted">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((value) => !value)}
        className="kf-hit inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-md px-1 hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        <span className="shrink-0">{tr("convo.messageFrom")}</span>
        {/* The sender's name gives way last: the summary shrinks first, then the machine. */}
        <span className="min-w-[4ch] shrink-[0.1] truncate text-fg" title={entry.title}>
          {entry.title}
        </span>
        {remote && <MachineBadge environmentId={remote} className="min-w-0 shrink-[0.5]" />}
        {entry.summary && (
          <span className="min-w-0 flex-1 basis-0 truncate text-left" title={entry.summary}>
            · {entry.summary}
          </span>
        )}
        <ChevronDownIcon
          size={13}
          aria-hidden="true"
          className={clsx("shrink-0 transition-transform", open && "rotate-180")}
        />
      </button>
      {open && (
        <div id={bodyId} className="mt-2 w-full max-w-[640px] min-w-0 rounded-2xl bg-card px-3.5 py-2.5 text-left">
          <div className="md text-[14px] leading-[22px] text-fg [overflow-wrap:anywhere]">
            <MessageImages>
              <MessageContent text={entry.text} />
            </MessageImages>
          </div>
          <div className="mt-1.5 flex items-center justify-between gap-3 text-[12px]">
            <MessageTime at={entry.at} />
            {entry.sender && <ReportThreadLink bot={bot} sender={entry.sender} title={entry.title} />}
          </div>
        </div>
      )}
    </div>
  );
}

/** Opens the sending thread beside this Bot; a machine the gateway can't reach hands off to T3 Code. */
function ReportThreadLink({
  bot,
  sender,
  title,
}: {
  bot: Bot;
  sender: { threadId: string; environmentId: string | null };
  title: string;
}) {
  const machine = useApp((s) =>
    sender.environmentId
      ? s.machines?.find((candidate) => candidate.environmentId === sender.environmentId)
      : undefined,
  );
  // threadKey reads this machine's own environment id as a local thread.
  const key = threadKey({ threadId: sender.threadId, environmentId: sender.environmentId ?? undefined });
  const local = !threadTarget(key).environmentId;
  const inApp = local || (!!machine && machine.route !== "none");
  const href = local
    ? `?bot=${encodeURIComponent(botReferenceKey(bot))}&thread=${encodeURIComponent(sender.threadId)}`
    : inApp
      ? `?bot=${encodeURIComponent(botReferenceKey(bot))}&environment=${encodeURIComponent(sender.environmentId!)}&thread=${encodeURIComponent(sender.threadId)}`
      : threadLink({
          kind: "remote",
          threadId: sender.threadId,
          environmentId: sender.environmentId!,
          label: machine?.label ?? tr("words.anotherMachine"),
        });
  return (
    <a
      className="md-link shrink-0"
      href={href}
      target={inApp ? undefined : "_blank"}
      rel={inApp ? undefined : "noreferrer"}
      title={tr("words.openNamed", { title })}
      data-thread-id={sender.threadId}
      onClick={(e) => {
        if (inApp && e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
          e.preventDefault();
          selectThread(bot, key);
        }
      }}
    >
      {tr("words.openThread")}
    </a>
  );
}

function ReplyChip({ quote, onJump }: { quote: ReplyQuote; onJump?: (quote: ReplyQuote) => void }) {
  const text = replyText(quote),
    label = replyLabel(text);
  // The visible quote is the button's name (WCAG 2.5.3); the description carries what a click does.
  if (typeof quote === "string" || !onJump)
    return (
      <div>
        <p className="chat-reply-chip" title={text}>
          {label}
        </p>
      </div>
    );
  return (
    <button
      type="button"
      className="chat-reply-chip"
      title={text}
      aria-description={tr("convo.jumpQuoted")}
      onClick={() => onJump(quote)}
    >
      {label}
    </button>
  );
}

function duration(seconds: number) {
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

// `identity`, the face and name a bot message wears (BotTurn)
type EntryRowProps = {
  /** The local day and time zone: the rows show dates and times. */ calendar: string;
  entry: Entry;
  prev?: Entry;
  bot: Bot;
  identity?: Pick<Bot, "shape" | "color" | "avatarImage" | "name">;
  threadId: string;
  onOpenFile: (p: string) => void;
  onReply?: (text: string, itemId?: string, partial?: boolean) => void;
  /** The chat is archived: a card in it takes no answer. */ putAway?: boolean;
  onCite?: (text: string) => void;
  onJump?: (quote: ReplyQuote) => void;
  accent: string;
  onAsk?: (fileName: string, text: string, path?: string | null) => Promise<void>;
};

const EntryView = memo(EntryViewRow, sameEntryRow);

/** A row redraws only when its entry, its neighbour's kind (the spacing) or what it is given changes; a streamed chunk redraws one row. */
function sameEntryRow(a: EntryRowProps, b: EntryRowProps) {
  return (
    a.calendar === b.calendar &&
    sameEntry(a.entry, b.entry) &&
    a.prev?.kind === b.prev?.kind &&
    a.bot === b.bot &&
    (a.identity === b.identity ||
      (!!a.identity &&
        !!b.identity &&
        a.identity.shape === b.identity.shape &&
        a.identity.color === b.identity.color &&
        a.identity.avatarImage === b.identity.avatarImage &&
        a.identity.name === b.identity.name)) &&
    a.threadId === b.threadId &&
    a.onOpenFile === b.onOpenFile &&
    a.onReply === b.onReply &&
    a.putAway === b.putAway &&
    a.onCite === b.onCite &&
    a.onJump === b.onJump &&
    a.accent === b.accent &&
    a.onAsk === b.onAsk
  );
}

// `identity`, the face and name a bot message wears (BotTurn)
function EntryViewRow({
  entry,
  prev,
  bot,
  identity,
  threadId,
  onOpenFile,
  onReply,
  putAway,
  onCite,
  onJump,
  accent,
  onAsk,
}: EntryRowProps) {
  const tight = prev && prev.kind === entry.kind && (entry.kind === "bot" || entry.kind === "user");
  switch (entry.kind) {
    case "date":
      return <DateSep at={entry.at} />;
    case "event":
      return <EventLine entry={entry} />;
    case "routine-report":
      return <RoutineReportLine entry={entry} bot={bot} />;
    case "automated":
      return <AutomatedCard entry={entry} />;
    case "model-switch":
      return <p className="chat-model-switch">{entry.text}</p>;
    case "compaction":
      return <ContextDivider before={entry.before} after={entry.after} summary={entry.summary} />;
    case "continuation":
      return <ContinuedFromRow bot={bot} threadId={entry.threadId} title={entry.title} />;
    case "voice-call":
      return (
        <p className="chat-voice-call">
          <AudioLinesIcon size={16} aria-hidden="true" />
          {tr("convo.voiceCall")} <span>· {duration(entry.seconds)}</span>
        </p>
      );
    case "bot-event":
      return <BotEvent bots={entry.bots} count={entry.count} />;
    case "user": {
      if (entry.redo) return <RedoMark itemId={entry.id} at={entry.at} note={entry.text} runId={entry.runId} />; // (#64) a redo is a line, not a bubble
      const voice = entry.voice && voiceParts(entry.voice, entry.attachments); // (#298) a voice message: the audio, its words under it
      return (
        <MessageImages>
          <Sent where={threadId} className={clsx("kin-said-mine flex flex-col items-end", tight ? "mt-1" : "mt-3")}>
            <ChatMessageActions
              text={voice ? [voice.voice.transcript, entry.text].filter(Boolean).join("\n\n") : entry.text}
              at={entry.at}
              threadId={threadId}
              itemId={entry.id}
              runId={entry.runId}
              onReply={onReply}
              onCite={onCite}
              side="user"
              className="flex w-full flex-col items-end"
            >
              {!!entry.chatRefs?.length && <MessageChatRefs bot={bot} refs={entry.chatRefs} />}
              {entry.replyTo && <ReplyChip quote={entry.replyTo} onJump={onJump} />}
              {(voice ? voice.others : entry.attachments).length > 0 && (
                <AttachmentList attachments={voice ? voice.others : entry.attachments} onAsk={onAsk} />
              )}
              {voice && <VoiceNoteBubble voice={voice.voice} attachment={voice.audio} seed={entry.id} />}
              {entry.text && (
                <div
                  data-message-body="plain"
                  className="bubble rounded-[18px] px-3.5 py-[7px] text-[14px] leading-[22px] whitespace-pre-wrap"
                  style={
                    (accent === "bot" && bubbleColors(bot.color)) || {
                      background: "var(--bubble-user)",
                      color: "var(--bubble-user-fg)",
                    }
                  }
                >
                  <UserMessageText text={entry.text} muted={accent === "bot" && bubbleColors(bot.color) !== null} />
                </div>
              )}
            </ChatMessageActions>
            <MessageTime at={entry.at} align="end" className="mt-0.5 px-1" />
          </Sent>
        </MessageImages>
      );
    }
    case "thread-report":
      return <ThreadReport entry={entry} bot={bot} />;
    case "bot":
      return (
        <MessageImages>
          <BotTurn
            bot={bot}
            identity={identity ?? bot}
            threadId={threadId}
            entryId={entry.id}
            runId={entry.runId}
            at={entry.at}
            tight={tight}
          >
            {/* One head and one step timeline per run, the time under the rest */}
            {entry.attachments.length > 0 && (
              <AttachmentList attachments={entry.attachments} align="start" onAsk={onAsk} />
            )}
            {entry.text && (
              <BotBubble
                text={entry.text}
                at={entry.at}
                threadId={threadId}
                itemId={entry.id}
                runId={entry.runId}
                onReply={onReply}
                onCite={onCite}
                listen={entry.streaming ? undefined : (identity ?? bot).name}
                voiceOf={bot.slug}
                streaming={entry.streaming}
              />
            )}
          </BotTurn>
        </MessageImages>
      );
    case "approval":
      return <ApprovalCard entry={entry} threadId={threadId} />;
    case "question":
      // Archived conversations (a bot put away, or a chat) are read-only.
      return <QuestionCard entry={entry} threadId={threadId} readOnly={!onReply || putAway} transcript />;
    case "secret":
      return <SecretCard entry={entry} threadId={threadId} />;
    case "mcp-sign-in":
      return <McpSignInCard notice={entry.notice} />;
    case "browser":
      return <BrowserCard bot={bot} threadId={threadId} runId={entry.runId} />;
    case "team":
      return <HelperTeam entry={entry} bot={bot} threadId={threadId} />;
    case "plan":
      return <PlanItemMessage item={entry.item} threadId={threadId} />;
    case "file":
      return <FileCard entry={entry} bot={bot} onOpen={onOpenFile} />;
    case "image":
      return <ToolImage entry={entry} threadId={threadId} botName={bot.name} />;
    case "page":
      return (
        <PageCard
          entry={entry}
          threadId={threadId}
          onAsk={
            onAsk
              ? (text) => onAsk(entry.title, text, entry.artifactPath ?? `attachment:${entry.attachmentId}`)
              : undefined
          }
        />
      );
    case "ui-card":
      // An archived conversation (a session put away, or a chat) is only for reading: so is a card in it.
      return (
        <>
          <UiCardSlot entry={entry} threadId={threadId} readOnly={!onReply || putAway} />
          {/* (#307) Any card a bot drew can be pinned to the dashboard */}
          <PinBar entry={entry} threadId={threadId} bot={bot} readOnly={!onReply || putAway} />
        </>
      );
    case "dash-pinned":
      return <BotPinned entry={entry} bot={bot} readOnly={!onReply || putAway} />;
    case "dash-suggest":
      return <PinOffer entry={entry} threadId={threadId} bot={bot} readOnly={!onReply || putAway} />;
    case "ui-drawing":
      return <UiDrawing />;
    case "location-ask":
      return <LocationCard entry={entry} threadId={threadId} readOnly={!onReply || putAway} />;
    case "self-change":
      return (
        <ChangeCard
          bot={bot}
          subject={entry.subject}
          changeId={entry.changeId}
          summary={entry.summary}
          detail={entry.detail}
          readOnly={!onReply || putAway}
        />
      );
    case "skill-offer":
      return putAway ? null : <SkillOfferSlot offerId={entry.offerId} threadId={threadId} />;
    case "app-connect":
      return <AppConnectCard entry={entry} bot={bot} threadId={threadId} readOnly={!onReply || putAway} />;
    case "ui-failed":
      return <UiFailed entry={entry} threadId={threadId} />;
    case "reserve":
      return <ReserveCard event={entry.event} bot={bot} threadId={threadId} readOnly={!onReply || putAway} />;
    case "error":
      return <ErrorLine message={entry.message} />;
  }
}

export function BotBubble({
  text,
  at,
  threadId,
  itemId,
  runId,
  onReply,
  onCite,
  listen,
  voiceOf,
  streaming,
}: {
  text: string;
  at?: string;
  threadId?: string;
  itemId?: string;
  runId?: string | null;
  onReply?: (text: string, itemId?: string, partial?: boolean) => void;
  onCite?: (text: string) => void;
  /** (#75) The speaker's name; set on a finished reply, which then has Listen under it. */ listen?: string;
  /** (#304) The bot whose voice reads it. */ voiceOf?: string;
  /** The reply is still arriving: its last bubble fades words in and shows a caret. */ streaming?: boolean;
}) {
  // Agents often write several short paragraphs; they read best as stacked bubbles.
  const workspace = useContext(WorkspaceFileContext);
  // A bubble that is only a file link is drawn by the file stack below, with its card, player or thumbnail.
  const parts = splitBubbles(text).filter(
    (part) =>
      !workspace ||
      !soloMarkdownLink(part, (href) => messageMediaPath(href, workspace.workspaceRoot, workspace.fromPath)),
  );
  const stackPaths = useMemo(
    () =>
      workspace
        ? new Set(
            messageFileLinks(text, (href) => messageMediaPath(href, workspace.workspaceRoot, workspace.fromPath)).map(
              (link) => link.path,
            ),
          )
        : null,
    [text, workspace],
  );
  return (
    <ChatMessageActions
      text={text}
      at={at}
      threadId={threadId}
      itemId={itemId}
      runId={runId}
      onReply={onReply}
      onCite={onCite}
      side="bot"
    >
      <MessageImages>
        <FileStackContext.Provider value={stackPaths}>
          <div data-message-body="markdown" className="stack-left flex flex-col items-start gap-1">
            {parts.map((p, i) => (
              <div
                key={i}
                className="md bubble fade-up rounded-[18px] bg-bubble-bot px-3.5 py-[7px] text-[14px] leading-[22px] break-words"
              >
                <MessageContent text={p} streaming={streaming && i === parts.length - 1} />
              </div>
            ))}
            <MessageFileStack text={text} />
            {!streaming && <LinkPreviews text={text} />}
          </div>
        </FileStackContext.Provider>
      </MessageImages>
      {listen !== undefined && itemId && (
        <div className="mt-1">
          <ListenButton id={itemId} text={text} label={listen} bot={voiceOf} />
        </div>
      )}
      {/* (#75) Outside the message body, so Copy and Cite never take it */}
    </ChatMessageActions>
  );
}

// One object for every message, so a streaming chunk does not hand each block a new renderer map.
const MESSAGE_COMPONENTS = { a: MessageLink, p: MessageParagraph, img: MessageMedia };

const MessageContent = memo(function MessageContent({
  text,
  streaming = false,
}: {
  text: string;
  streaming?: boolean;
}) {
  const workspace = useContext(WorkspaceFileContext);
  const bots = useApp((s) => s.bots);
  // Bot polling replaces objects even when names have not changed. Markdown
  // parsing depends on those names, not on labels, run status or timestamps.
  const referencesKey = JSON.stringify(Object.values(bots).map((b) => ({ slug: b.slug, name: b.name })));
  // Only a new workspace changes how links resolve; a new chunk of text must not look like a new rule.
  const urlTransform = useMemo(
    () => (url: string) =>
      parseThreadLink(url) ||
      url.startsWith("bot:") ||
      (workspace && messageMediaPath(url, workspace.workspaceRoot, workspace.fromPath))
        ? url
        : defaultUrlTransform(url),
    [workspace],
  );
  return useMemo(
    () => (
      <RichMarkdown
        streaming={streaming}
        bots={Object.values(bots).map((b) => ({ slug: b.slug, name: b.name }))}
        components={MESSAGE_COMPONENTS}
        urlTransform={urlTransform}
      >
        {text}
      </RichMarkdown>
    ),
    [text, streaming, referencesKey, urlTransform],
  );
});

/** Inside a Bot message: the files its stack draws under the text. */
const FileStackContext = createContext<ReadonlySet<string> | null>(null);

/** A paragraph holding nothing but a workspace-file link renders as the file card, or nothing when the stack below draws that file. */
function MessageParagraph({ node, children }: ComponentPropsWithoutRef<"p"> & ExtraProps) {
  const workspace = useContext(WorkspaceFileContext);
  const stackPaths = useContext(FileStackContext);
  const solo =
    workspace && node
      ? soloFileLinkParagraph(node, (href) => messageMediaPath(href, workspace.workspaceRoot, workspace.fromPath))
      : null;
  if (!solo || !workspace) return <p>{children}</p>;
  // Only links the stack found are left to it; a reference-style link, say, keeps its card here.
  if (stackPaths?.has(solo.path)) return null;
  const name = solo.text.trim() || solo.path.split("/").at(-1) || solo.path;
  return (
    <DocumentCard
      name={name}
      detail={fileTypeLabel(solo.path)}
      kind={fileGlyphKind(solo.path)}
      workspacePath={solo.path}
      onOpen={() => workspace.openFile(solo.path)}
    />
  );
}

/** Links to the user's Executor (sign-in links Bots post) render as Connect cards. */
function MessageLink({ href, children }: { href?: string; children?: React.ReactNode }) {
  const workspace = useContext(WorkspaceFileContext);
  const executorUrl = useApp((s) => s.executorUrl);
  const projectsOn = useProjectsOn();
  const bots = useApp((s) => s.bots);
  const historical = useApp((s) => s.historicalBots);
  const threads = useApp((s) => s.threads);
  const selectedBot = useApp((s) => (s.selected ? (s.bots[s.selected] ?? s.historicalBots[s.selected]) : undefined));
  const reference = href ? parseThreadLink(href) : null;
  const mentioned = href?.startsWith("bot:")
    ? bots[decodeURIComponent(href.slice(4))]
    : reference
      ? [...Object.values(bots), ...Object.values(historical)].find((b) => b.mainThreadId === reference.threadId)
      : undefined;
  if (mentioned) return <BotMention bot={mentioned} />;
  if (reference) {
    const thread = threads[reference.threadId];
    const owner = thread && Object.values(bots).find((b) => b.projectId === thread.projectId);
    if (thread && owner) {
      const identity = threadIdentity(owner, thread.id, threads);
      return (
        <button
          className={`bot-mention inline-flex items-center gap-1 rounded-md align-baseline font-medium hover:bg-hover hover:underline ${MENTION_FOCUS}`}
          style={{ color: botTextColor(owner.color) }}
          onClick={() => selectThread(owner, thread.id)}
        >
          <Avatar shape={identity.shape} color={identity.color} picture={identity.avatarImage} size={14} />
          {identity.name}
        </button>
      );
    }
    // A thread on another machine opens in the app, beside the Bot that posted the link.
    const host = selectedBot && reference.environmentId ? selectedBot : null;
    if (host && reference.environmentId) {
      const key = threadKey({ environmentId: reference.environmentId, threadId: reference.threadId });
      return (
        <a
          className="md-link inline-flex items-baseline gap-1"
          href={`?environment=${encodeURIComponent(reference.environmentId)}&thread=${encodeURIComponent(reference.threadId)}`}
          onClick={(e) => {
            if (e.button === 0 && !e.metaKey && !e.ctrlKey) {
              e.preventDefault();
              selectThread(host, key);
            }
          }}
        >
          {textOfNode(children).startsWith("t3-thread:") ? tr("words.openThread") : children}
          <MachineBadge environmentId={reference.environmentId} className="self-center" />
        </a>
      );
    }
    return (
      <a
        className="md-link"
        href={
          reference.environmentId
            ? threadLink({ kind: "remote", ...reference, environmentId: reference.environmentId, label: "T3 Code" })
            : undefined
        }
        target="_blank"
        rel="noreferrer"
      >
        {textOfNode(children).startsWith("t3-thread:") ? tr("words.openThread") : children}
      </a>
    );
  }
  if (href?.startsWith("bot:")) return <>{children}</>;
  const boardItem = href && projectsOn ? parseItemLink(href) : null;
  if (boardItem) return <BoardItemChip id={boardItem}>{children}</BoardItemChip>;
  const path = href && workspace ? messageMediaPath(href, workspace.workspaceRoot, workspace.fromPath) : null;
  if (path && workspace)
    return (
      <button className="text-left underline" onClick={() => workspace.openFile(path)}>
        {children}
      </button>
    );
  // Unresolved local paths must never become browser URLs pointing at host files.
  if (!href || (!/^(https?:|mailto:|tel:)/i.test(href) && !href.startsWith("//") && !href.startsWith("#")))
    return <>{children}</>;
  if (href && isExecutorUrl(href, executorUrl)) {
    // The link's text is the bot's: it never reaches a card that wears the seal.
    return <ExecutorConnectCard url={href} />;
  }
  if (/^tel:/i.test(href))
    return (
      <a className="md-link" href={href} aria-label={tr("linkPreview.call", { number: textOfNode(children) })}>
        {children}
      </a>
    );
  return (
    <a className="md-link" href={href} target="_blank" rel="noreferrer">
      {/^https?:/i.test(href) && (
        <GlobeIcon size={14} className="mr-1 inline-block align-baseline text-muted" aria-hidden="true" />
      )}
      {children}
    </a>
  );
}

function AttachmentList({
  attachments,
  align,
  onAsk,
}: {
  attachments: unknown[];
  align?: "start" | "end";
  onAsk?: (fileName: string, text: string, path?: string | null) => Promise<void>;
}) {
  const threadId = useContext(WorkspaceFileContext)?.threadId;
  return (
    <ChatAttachmentList
      attachments={attachments}
      align={align}
      onAsk={onAsk}
      owner={threadId ? `view:${threadId}` : undefined}
    />
  );
}

/** What the agent is doing right now, shown under its name. Quiet states show nothing. */
function statusLine(status: string) {
  return status === "working"
    ? tr("words.working")
    : status === "waiting"
      ? tr("words.waitingForYou")
      : status === "failed"
        ? tr("words.somethingWrong")
        : status === "plan-wait"
          ? tr("reserve.waitLine")
          : status === "plan-ask"
            ? tr("reserve.askLine")
            : "";
}

// ---------- file viewer ----------
function FileViewer({
  bot,
  threadId,
  path,
  onClose,
  onOpenFile,
  onAsk,
}: {
  bot: Bot;
  threadId: string | null;
  path: string;
  onClose: () => void;
  onOpenFile: (path: string) => void;
  onAsk?: (fileName: string, text: string, path?: string | null) => Promise<void>;
}) {
  // A picture, video or sound outside the bot's folder has its whole path.
  const validated = workspaceFilePath(path) ?? messageMediaPath(path, bot.workspaceRoot);
  const ask =
    validated && onAsk ? (text: string) => onAsk(validated.split("/").at(-1) ?? validated, text, validated) : undefined;
  return (
    <WorkspaceFileContext
      value={{ workspaceRoot: bot.workspaceRoot, threadId, fromPath: validated ?? undefined, openFile: onOpenFile }}
    >
      <WorkspaceResourceViewer
        key={path}
        resource={threadId && validated ? { _tag: "workspace-file", threadId, path: validated } : null}
        title={validated ?? tr("convo.fileUnavailable")}
        onClose={onClose}
        onAsk={ask}
        renderText={(content) =>
          /\.md$/i.test(path) ? <MessageContent text={content} /> : <pre className="whitespace-pre-wrap">{content}</pre>
        }
      />
    </WorkspaceFileContext>
  );
}
