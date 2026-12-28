import { usePauses, watchPauses } from "../lib/kinbot/pauseStore";
import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronLeftIcon, RefreshCwIcon, UsersIcon, XIcon } from "../icons";
import { Avatar, GroupAvatar } from "./Avatar";
import { personNames } from "../lib/kinbot/youMention";
import { RoomBotLink } from "./kinbot/RoomBotLink"; // "@Name" with its face, marked
import { ApprovalCard, DateSep, MessageTime, QuestionCard, SecretCard } from "./Cards";
import { startsDay, useLocalCalendar } from "../lib/messageTime";
import { RichMarkdown } from "./RichMarkdown";
import { RoomMembers } from "./RoomMembers";
import { IconButton, Pill, Spinner } from "./ui";
import { PendingAttachments } from "./ChatAttachments"; // ChatAttachmentList moved to RoomUserMessage
import { ComposerActions } from "./ComposerActions";
import { usePendingAttachments } from "../lib/pendingAttachments";
import {
  ensureRoom,
  loadRoom,
  openDialog,
  resetRoom,
  sendRoomMessage,
  stopRoom,
  stopRoomPoll,
  toast,
  useApp,
  watchThread,
} from "../store";
import { activeMentionQuery, mentionCaret, mentionEdit, type MentionBot } from "../lib/mentionMenu";
import { replaceText } from "../lib/chatBehavior";
import { botTextColor } from "../lib/character";
import { roomCards, type RoomCard } from "../lib/roomCards";
import { roomUiCards, type RoomUiCard } from "../lib/roomUiCards";
import { UiCardSlot } from "./kinbot/UiCardSlot";
import { clearRoomDraft, readRoomDraft, writeRoomDraft } from "../lib/roomDrafts";
import { useMobileChat } from "../lib/useMobileChat";
import { delegatedRows, roomLines, type DelegatedRow, type RoomLine } from "../lib/roomDelegation";
import { RoomHelpers } from "./kinbot/RoomHelpers";
import { mentionsInText } from "../../../server/mention-rules.mts";
import type { MemberView, RoomTurn } from "../lib/rooms";
import { DiscussionCards } from "./kinbot/DiscussionCard"; // discussions
import { JoinLine } from "./kinbot/JoinLine";
import { RoomActivity } from "./kinbot/RoomActivity";
import { RoomMentionMenu } from "./kinbot/RoomMentionMenu";
import { ComposerTools } from "./kinbot/ComposerTools"; // The @ and / buttons
import { ComposerQuestionBar, ComposerQuestionNotes } from "./kinbot/QuestionDock"; // (#227)
import { roomScope } from "../lib/kinbot/composerField";
import { useQuestionDock } from "../lib/kinbot/useQuestionDock";
import { useDictation } from "../lib/kinbot/useDictation"; // The mic
import { rememberReplies } from "../lib/kinbot/replyContext";
import { ComposerShell, FIELD_MAX, fadeField, fitField } from "./kinbot/composer/ComposerShell";
import { MentionMarks } from "./kinbot/composer/MentionMarks";
import { ComposerSend } from "./kinbot/composer/ComposerSend";
import { DictateButton, DictationNotes, DictationStatus, HeardWords, Wave } from "./kinbot/composer/ComposerVoice";
import { useComposerLife } from "../lib/kinbot/useComposerLife";
import { answering as whoAnswers, isAtWork } from "../lib/kinbot/roomAnswering";
import { botTokens } from "../lib/kinbot/botTokens";
import { noteSent } from "../lib/kinbot/justSent";
import { RoomChannelHeader } from "./kinbot/RoomChannelHeader"; // The channel header
import { cutTurns, heldLine, workRows, type RoomLongWork } from "../lib/kinbot/roomWork";
import { RoomCutCard, RoomWorkCard } from "./kinbot/RoomLongWork";
import { NewSinceDivider, RoomUserMessage } from "./kinbot/RoomUserMessage"; // a channel, not a 1:1 chat
import { useRoomVisit } from "./kinbot/useRoomVisit";
import { newSinceIndex } from "../lib/kinbot/roomUnread";
import { RoomWelcome } from "./kinbot/RoomWelcome";
import { RoomReceipt, RoomReceiptEnd, type RoomAsk } from "./kinbot/AppReceipt";
import { RoomBlock } from "./kinbot/WhatIDid";
import { RoomReplyFiles } from "./kinbot/RoomReplyFiles";
import { fillRoomComposer, useComposerFill } from "../lib/kinbot/composerFill";
import {
  needsYouCount,
  outsideBots,
  placeDiscussions,
  sectionedSuggestions,
  visibleJoins,
  type DiscussionSummary,
  type JoinSummary,
} from "../lib/kinbot/roomDiscussions";
import "../mobile-chat.css";
import { RoomReserve } from "./kinbot/ReserveCard"; // (#423) who is on the reserve model
import { useReserve } from "../lib/kinbot/reserve";
import { OwnMemoryHint } from "./kinbot/OwnMemoryLines"; // what a bot knows only with the owner, for their eyes alone
import { RoomRoutinesNote } from "./kinbot/RoomRoutinesNote"; // what starting over does to the routines there
import { t } from "../lib/i18n";
import { lostWriter } from "../lib/kinbot/people/model";
import { RoomOffers } from "./kinbot/SkillOfferCard";
import { CallRequests } from "./kinbot/CallApprovalCard";
import { openBotApps } from "../store";

type Reply = RoomLine;
type EventRow = { kind: "event"; id: string; at: string; text: string; tone?: "danger" | "warn" };
type TimelineRow =
  | { kind: "user"; id: string; at: string; turn: RoomTurn }
  | { kind: "reply"; id: string; at: string; reply: Reply }
  | { kind: "pass"; id: string; at: string; reply: Reply }
  | { kind: "delegated"; id: string; at: string; row: DelegatedRow }
  | EventRow
  | { kind: "work"; id: string; at: string; work: RoomLongWork }
  | { kind: "cut"; id: string; at: string; turn: RoomTurn }
  | { kind: "discussion"; id: string; at: string; discussion: DiscussionSummary }
  | { kind: "join"; id: string; at: string; join: JoinSummary }
  | RoomUiCard
  | RoomCard;

/**
 * One room timeline: the user's turns from the room index and each member's replies from its own
 * room thread. The view re-reads the room every 2 s while open (see `ensureRoom`).
 */
export function RoomView({
  roomId,
  onBack,
  topicBeside = false,
}: {
  roomId: string;
  onBack?: () => void;
  /** A topic is open in its own column beside this one. */
  topicBeside?: boolean;
}) {
  useLocalCalendar();
  const room = useApp((s) => (s.roomView?.id === roomId ? s.roomView : null));
  const offline = useApp((s) => s.offline);
  // A live room index can still show replies painted from a member's saved copy: that is a copy too.
  const stale = useApp(
    (s) =>
      s.selectedRoom === roomId &&
      (s.roomStale ||
        [...(s.roomView?.members ?? []), ...(s.roomView?.formerMembers ?? [])].some(
          (member) => !!member.threadId && s.threadData[member.threadId]?.stale === true,
        )),
  );
  // Storage already answered that there is no copy: the page does not wait for the network to say so.
  const missing = useApp((s) => s.selectedRoom === roomId && s.roomMissing);
  // The gateway said the room is gone; its copy is not a way back in.
  const gone = useApp((s) => s.selectedRoom === roomId && s.roomGone);
  const error = useApp((s) => (s.selectedRoom === roomId ? s.roomError : null));
  const threadData = useApp((s) => s.threadData);
  const threads = useApp((s) => s.threads);
  const bots = useApp((s) => s.bots);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [stopping, setStopping] = useState(false);
  const [actionError, setActionError] = useState("");
  const [membersOpen, setMembersOpen] = useState(false);

  useEffect(() => {
    ensureRoom(roomId);
  }, [roomId]);
  const since = useRoomVisit(roomId); // Where the "New since" divider goes

  // The poll belongs to the open view; unmounting the room must not leave an interval behind.
  useEffect(
    () => () => {
      if (useApp.getState().selectedRoom === roomId) stopRoomPoll();
    },
    [roomId],
  );

  /** Current members plus the ones that left: their threads still hold the room's history. */
  const historyMembers = useMemo(() => (room ? [...room.members, ...(room.formerMembers ?? [])] : []), [room]);

  // The same subscription Chat uses: watchThread feeds threadData for every member thread.
  const threadKey = historyMembers.flatMap((member) => (member.threadId ? [member.threadId] : [])).join("|");
  useEffect(() => {
    const unsubs = (threadKey ? threadKey.split("|") : []).map((threadId) => watchThread(threadId, false));
    return () => {
      for (const unsubscribe of unsubs) unsubscribe();
    };
  }, [threadKey]);

  /** Runs the room actually recorded; a message sent directly in a member's thread stays out. */

  const replies = useMemo<Reply[]>(
    () => roomLines(historyMembers, room?.turns ?? [], threadData),
    [historyMembers, room?.turns, threadData],
  );
  const delegated = useMemo(
    () => delegatedRows(historyMembers, room?.turns ?? [], threadData),
    [historyMembers, room?.turns, threadData],
  );
  const knownRuns = useMemo(
    () =>
      new Set([
        ...(room?.turns ?? []).flatMap((turn) => turn.runs.flatMap((run) => (run.runId ? [run.runId] : []))),
        ...delegated.flatMap((row) => row.chain.runIds),
      ]),
    [room?.turns, delegated],
  );
  const allCards = useMemo(() => roomCards(room, threadData, bots, knownRuns), [room, threadData, bots, knownRuns]);
  // (#227) A bot's question rises from behind the composer; approvals and secrets stay in the room's line
  const cards = useMemo(() => allCards.filter((card) => card.entry.kind !== "question"), [allCards]);
  // (#204) What the members drew with ui_show: in the timeline in the order they were drawn, answered or not
  const uiCards = useMemo(() => roomUiCards(room, threadData, bots, knownRuns), [room, threadData, bots, knownRuns]);
  const userName = useApp((s) => s.settings?.userName ?? "");
  // The channel's discussions hang under the reply they came from, and a bot an @ added gets its line
  const listed = useApp((s) => s.rooms[roomId]);
  const placed = useMemo(
    () => placeDiscussions(listed?.discussions ?? [], room?.turns ?? [], replies),
    [listed?.discussions, room?.turns, replies],
  );
  const joinRows = useMemo(() => visibleJoins(listed?.joins ?? [], room?.turns ?? []), [listed?.joins, room?.turns]);

  const nameOf = useMemo(() => {
    const names = new Map(historyMembers.map((member) => [member.slug, member.name]));
    return (slug: string) => names.get(slug) ?? slug;
  }, [historyMembers]);

  const works = useMemo(() => workRows(room?.turns ?? []), [room?.turns]);
  const cuts = useMemo(() => cutTurns(room?.turns ?? []), [room?.turns]);
  const reserve = useReserve((state) => state.view);
  /** Room-level outcomes that have no bubble of their own: stops, crashes and silent members. */
  const events = useMemo<EventRow[]>(() => {
    const rows: EventRow[] = [];
    for (const turn of room?.turns ?? []) {
      if (turn.status === "stopped")
        rows.push({ kind: "event", id: `event:${turn.id}:stopped`, at: turn.at, text: t("roomView.youStopped") });
      if (turn.status === "interrupted" && !cuts.includes(turn))
        rows.push({
          kind: "event",
          id: `event:${turn.id}:interrupted`,
          at: turn.at,
          text: t("roomView.restarted"),
        });
      const held = (turn.skipped ?? []).flatMap((one) => {
        const text = heldLine(one, nameOf);
        return text ? [{ slug: one.slug, text }] : [];
      });
      for (const { slug, text } of held)
        rows.push({ kind: "event", id: `event:${turn.id}:held:${slug}`, at: turn.at, text });
      // (#423) One whose message is kept until its AI plan is back waits: the card above the composer says until when.
      const waitOf = (run: { slug: string; runId?: string | null }) => {
        const threadId = historyMembers.find((member) => member.slug === run.slug)?.threadId;
        const waiting = threadId ? reserve?.threads[threadId]?.waiting : undefined;
        return waiting && waiting.runId === run.runId ? waiting : undefined;
      };
      const kept = (run: Parameters<typeof waitOf>[0]) => !!waitOf(run);
      const says = (waiting: ReturnType<typeof waitOf>) =>
        waiting?.unsure ? "reserve.reply.asks" : waiting?.ask ? "reserve.reply.again" : "reserve.reply.waits";
      for (const run of (turn.runs ?? []).filter(kept))
        rows.push({
          kind: "event",
          id: `event:${turn.id}:plan:${run.runId}`,
          at: run.at ?? turn.at,
          text: t(says(waitOf(run)), { name: nameOf(run.slug) }),
          tone: "warn",
        });
      const failedRuns = (turn.runs ?? []).filter((run) => run.status === "failed" && !kept(run));
      for (const run of failedRuns) {
        rows.push({
          kind: "event",
          id: `event:${turn.id}:failed:${run.runId ?? run.slug}`,
          at: run.at ?? turn.at,
          text: t("roomView.couldnt", { name: nameOf(run.slug), error: run.error ? ` — ${run.error}` : "" }),
          tone: "danger",
        });
      }
      const silent = cuts.includes(turn) && turn.cut?.why === "member" ? turn.runs.at(-1) : null; // its card says so
      for (const run of (turn.runs ?? []).filter(
        (candidate) => candidate.status === "timeout" && candidate !== silent && !kept(candidate),
      )) {
        rows.push({
          kind: "event",
          id: `event:${turn.id}:late:${run.runId ?? run.slug}`,
          at: run.at ?? turn.at,
          text: run.delegationTimedOut
            ? t("roomView.delegatedTimeout", { name: nameOf(run.slug) })
            : t("roomView.lateAnswer", { name: nameOf(run.slug) }),
        });
      }
      if (
        turn.status === "failed" &&
        !held.length &&
        !turn.runs.some((run) => run.status === "failed" || run.status === "timeout")
      ) {
        rows.push({
          kind: "event",
          id: `event:${turn.id}:failed`,
          at: turn.at,
          text:
            lostWriter((turn.skipped ?? []).map((one) => ({ name: nameOf(one.slug), reasons: one.reasons }))) ??
            t("roomView.failed"),
          tone: "danger",
        });
      }
    }
    return rows;
  }, [room?.turns, cuts, nameOf, historyMembers, reserve]);

  const timeline = useMemo<TimelineRow[]>(() => {
    const rows: TimelineRow[] = [
      ...(room?.turns ?? []).map((turn) => ({ kind: "user" as const, id: `turn:${turn.id}`, at: turn.at, turn })),
      ...events,
      ...replies.map((reply) =>
        reply.pass
          ? { kind: "pass" as const, id: `pass:${reply.id}`, at: reply.at, reply }
          : { kind: "reply" as const, id: `reply:${reply.id}`, at: reply.at, reply },
      ),
      ...delegated.map((row) => ({ kind: "delegated" as const, id: row.id, at: row.at, row })),
      ...cards,
      ...uiCards,
      ...works.over.map((work) => ({ kind: "work" as const, id: `work:${work.id}`, at: work.endedAt!, work })),
      ...cuts.map((turn) => ({ kind: "cut" as const, id: `cut:${turn.id}`, at: turn.cut!.at, turn })),
      ...placed.loose.map((discussion) => ({
        kind: "discussion" as const,
        id: `discussion:${discussion.id}`,
        at: discussion.openedAt,
        discussion,
      })),
      ...joinRows.map((join) => ({ kind: "join" as const, id: `join:${join.id}`, at: join.at, join })),
    ];
    return rows.sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0));
  }, [room?.turns, events, replies, delegated, cards, uiCards, works, cuts, placed.loose, joinRows]);

  const dividerAt = useMemo(() => newSinceIndex(timeline, since), [timeline, since]);
  /** Whose answer came when: what a bot did in apps goes under its first answer after it. */
  const answered = useMemo(() => replies.map(({ member, at }) => ({ slug: member.slug, at })), [replies]);
  /** Asking is a message of the room's: the words go in its composer. */
  const ask = useMemo<RoomAsk>(
    () => ({ now: false, send: async (text, member) => fillRoomComposer(roomId, `@${member.name} ${text}`) }),
    [roomId],
  );
  // (#75) The words of the room's last replies, for dictation in its composer to keep as the bots spelled them
  useEffect(() => {
    rememberReplies(
      roomId,
      timeline.flatMap((row) => (row.kind === "reply" ? [row.reply.text] : [])),
    );
  }, [roomId, timeline]);

  /** A member with a pending card is not "answering": it stopped and needs the user. */
  const waiting = useMemo(() => new Set(allCards.map((card) => card.member.slug)), [allCards]);

  // A bot that came back by itself answers beside the message the room is on.
  const latestTurn = room?.turns.findLast((turn) => turn.status === "running") ?? room?.turns.at(-1);
  const running = (room?.turns ?? []).some((turn) => turn.status === "running");
  const answering = useMemo(() => {
    if (!room || latestTurn?.status !== "running") return [];
    const fromRuns = (latestTurn.runs ?? []).flatMap((run) => {
      if (!run.runId || run.status) return [];
      const member = room.members.find((candidate) => candidate.slug === run.slug);
      return member ? [member] : [];
    });
    if (fromRuns.length > 0) return fromRuns;
    // Before the dispatch is recorded, use the member thread's live status.
    return room.members.filter((member) => {
      if (!member.threadId) return false;
      const shell = threads[member.threadId];
      if (
        shell?.activeRunId &&
        latestTurn.runs.some(
          (run) => run.status && (run.runId === shell.activeRunId || run.replyRunId === shell.activeRunId),
        )
      )
        return false;
      return ["preparing", "queued", "starting", "running", "waiting"].includes(
        shell?.activityRunStatus ?? shell?.status ?? "",
      );
    });
  }, [room, latestTurn, threads]);

  const botNames = useMemo(() => Object.values(bots).map((bot) => ({ slug: bot.slug, name: bot.name })), [bots]);

  useEffect(() => {
    if (!stick.current) return;
    const element = scroller.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [timeline.length, answering.length, running, works.going.length]);

  const halt = async () => {
    if (!room || stopping) return;
    setStopping(true);
    setActionError("");
    try {
      await stopRoom(room.id);
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : t("roomView.stopFailed"));
    } finally {
      setStopping(false);
    }
  };

  if (!room) {
    return (
      <section className="chat-view relative flex h-full min-w-0 flex-1 flex-col bg-chat">
        <div className="flex h-[52px] shrink-0 items-center gap-2 px-3">
          {onBack && (
            <IconButton onClick={onBack} className="chat-back" aria-label={t("words.back")}>
              <ChevronLeftIcon size={24} />
            </IconButton>
          )}
          <span className="truncate text-[13.5px] text-muted">
            {offline ? t("words.offline") : gone || error ? t("roomView.unavailable") : t("roomView.loading")}
          </span>
        </div>
        <div className="grid min-h-0 flex-1 place-items-center px-6 text-center">
          {gone ? (
            // Deleted on another device: the copy was forgotten, so this page will not come back.
            <div className="mx-auto flex w-full max-w-[320px] flex-col items-center" role="status">
              <h2 className="text-[16px] font-medium">{t("roomView.gone")}</h2>
              <p className="mt-1 text-[13.5px] text-muted">{t("roomView.goneHint")}</p>
              {onBack && (
                <button type="button" onClick={onBack} className="kf-btn mt-4" data-pill="primary">
                  {t("words.goBack")}
                </button>
              )}
            </div>
          ) : missing && offline ? (
            // Nothing kept for this room: it comes from the gateway, and the gateway is not answering.
            <div className="mx-auto flex w-full max-w-[320px] flex-col items-center" role="status">
              <h2 className="text-[16px] font-medium">{t("words.notOnDevice")}</h2>
              <p className="mt-1 text-[13.5px] text-muted">{t("words.loadsWhenReachable")}</p>
            </div>
          ) : error ? (
            // The gateway answered, and not with a room: keep the raw error for whoever needs it.
            <div className="mx-auto flex w-full max-w-[320px] flex-col items-center">
              <h2 className="text-[16px] font-medium">{t("roomView.loadFailed")}</h2>
              <p className="mt-1 text-[13.5px] text-muted">{t("roomView.tryMoment")}</p>
              <button type="button" onClick={() => void loadRoom(roomId)} className="kf-btn mt-4" data-pill="primary">
                {t("words.tryAgain")}
              </button>
              <details className="kin-disclosure mt-3 w-full text-left">
                <summary className="cursor-pointer text-[12px] text-muted hover:text-fg">
                  {t("words.technical")}
                </summary>
                <pre className="mt-1 max-h-40 overflow-auto rounded bg-card p-2 font-mono text-[11px] text-muted">
                  {error}
                </pre>
              </details>
            </div>
          ) : (
            <Spinner size={18} />
          )}
        </div>
      </section>
    );
  }

  const notices = room.settings.notifications;
  const modeHint = room.settings.mode === "panel" ? t("roomView.panelNote") : t("roomView.roundtableNote");
  const notReady = room.members.filter((member) => member.status !== "ready");
  const pendingMembers = notReady.filter((member) => member.status === "pending").map((member) => member.name);
  const unavailableMembers = notReady.filter((member) => member.status === "unavailable").map((member) => member.name);

  return (
    <section className="chat-view relative flex h-full min-w-0 flex-1 flex-col bg-chat">
      <RoomChannelHeader
        room={room}
        note={offline ? (stale ? t("words.offlineSaved") : t("words.offline")) : stale ? t("words.savedCopy") : null}
        needsYou={needsYouCount(listed?.discussions ?? [], threads)}
        topicBeside={topicBeside}
        onBack={onBack}
        onMembers={() => setMembersOpen(true)}
      />
      {/* Replaces the centred pill; the mode is in its tooltip */}

      <div
        ref={scroller}
        onScroll={(event) => {
          const element = event.currentTarget;
          stick.current = element.scrollHeight - element.scrollTop - element.clientHeight < 90;
        }}
        data-keep-place=""
        className="chat-scroller scroll-thin min-h-0 flex-1 overflow-y-auto"
      >
        <div className="chat-messages mx-auto flex w-full max-w-[752px] flex-col px-4 pt-16 pb-4">
          {/* The boards' 720 px column */}
          {notReady.length > 0 && (
            <p
              role="status"
              className="mx-auto my-2 rounded-full bg-card px-3 py-1.5 text-center text-[12.5px] text-muted"
            >
              {pendingMembers.length > 0 && (
                <>{t("rooms.notReady", { names: pendingMembers.join(", "), count: pendingMembers.length })}</>
              )}
              {pendingMembers.length > 0 && unavailableMembers.length > 0 ? " " : null}
              {unavailableMembers.length > 0 && (
                <>
                  {t("rooms.unavailable", { names: unavailableMembers.join(", "), count: unavailableMembers.length })}
                </>
              )}
            </p>
          )}
          {timeline.length === 0 && !running && room.turns.length === 0 && <RoomWelcome room={room} />}
          {/* Replaces "No messages yet" */}
          {timeline.length === 0 && !running && room.turns.length > 0 && (
            <div className="room-empty">
              <GroupAvatar members={room.members} size={44} />
              <p className="text-[14px] font-medium text-fg">{t("words.noMessages")}</p>
              <p className="max-w-[420px] text-[12.5px] leading-[18px] text-muted">{modeHint}</p>
            </div>
          )}

          {timeline.map((row, index) => (
            <Fragment key={row.id}>
              {startsDay(row.at, timeline[index - 1]?.at) && <DateSep at={row.at} />}
              {since && index === dividerAt && <NewSinceDivider since={since} />}
              {row.kind === "user" ? (
                <RoomUserMessage turn={row.turn} roomId={roomId} /> /* left-aligned, with an avatar and a header */
              ) : row.kind === "event" ? (
                <p
                  role="status"
                  className={`room-event ${row.tone === "danger" ? "room-event-danger" : row.tone === "warn" ? "room-event-warn" : ""}`}
                >
                  {row.text}
                </p>
              ) : row.kind === "work" ? (
                <div className="kin-work-place">
                  <RoomWorkCard roomId={roomId} work={row.work} name={nameOf(row.work.slug)} notices={notices} />
                </div>
              ) : row.kind === "cut" ? (
                <div className="kin-work-place">
                  <RoomCutCard
                    roomId={roomId}
                    turn={row.turn}
                    nameOf={nameOf}
                    onLimit={() => openDialog({ kind: "room", id: roomId })}
                  />
                </div>
              ) : row.kind === "join" ? (
                <JoinLine roomId={roomId} roomName={room.name} join={row.join} />
              ) : row.kind === "discussion" ? (
                <DiscussionCards roomId={roomId} discussions={[row.discussion]} />
              ) : row.kind === "pass" ? (
                <p className="fade-up mt-1.5 pl-[42px] text-[11.5px] text-faint">
                  {t("roomView.passed", { name: row.reply.member.name })}
                </p>
              ) : row.kind === "ui" ? (
                <div id={`room-card:${row.id}`} className="kin-said fade-up mt-3 flex scroll-mt-24 items-start gap-2.5">
                  <Avatar
                    shape={row.member.shape}
                    color={row.member.color}
                    picture={row.member.avatarImage}
                    size={32}
                  />
                  <div className="min-w-0 w-full max-w-[85%]">
                    <div className="mb-1 flex flex-wrap items-baseline gap-x-2">
                      <span className="text-[13px] font-medium" style={{ color: botTextColor(row.member.color) }}>
                        {row.member.name}
                      </span>
                      <span className="text-[11px] text-faint">
                        <MessageTime at={row.at} />
                      </span>
                    </div>
                    <UiCardSlot
                      entry={row.entry}
                      threadId={row.threadId}
                      room={{ roomId, botSlug: row.member.slug, userName }}
                    />
                  </div>
                </div>
              ) : row.kind === "card" ? (
                <div id={`room-card:${row.id}`} className="kin-said fade-up mt-3 flex scroll-mt-24 items-start gap-2.5">
                  <Avatar
                    shape={row.member.shape}
                    color={row.member.color}
                    picture={row.member.avatarImage}
                    size={32}
                  />
                  <div className="min-w-0 w-full max-w-[85%]">
                    <div className="mb-1 flex flex-wrap items-baseline gap-x-2">
                      <span className="text-[13px] font-medium" style={{ color: botTextColor(row.member.color) }}>
                        {row.member.name}
                      </span>
                      <span className="text-[11px] text-faint">
                        <MessageTime at={row.at} /> {t("roomView.needsYou")}
                      </span>
                    </div>
                    {row.entry.kind === "approval" ? (
                      <ApprovalCard entry={row.entry} threadId={row.threadId} />
                    ) : row.entry.kind === "question" ? (
                      <QuestionCard entry={row.entry} threadId={row.threadId} transcript />
                    ) : (
                      <SecretCard entry={row.entry} threadId={row.threadId} />
                    )}
                  </div>
                </div>
              ) : row.kind === "delegated" ? (
                <div className="kin-said fade-up mt-2 flex items-start gap-2.5">
                  <Avatar
                    shape={row.row.member.shape}
                    color={row.row.member.color}
                    picture={row.row.member.avatarImage}
                    size={32}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="mb-1 flex flex-wrap items-baseline gap-x-2">
                      <span className="text-[13px] font-medium" style={{ color: botTextColor(row.row.member.color) }}>
                        {row.row.member.name}
                      </span>
                      <span className="text-[11px] text-faint">
                        <MessageTime at={row.at} />
                        {row.row.late ? t("words.late") : ""}
                      </span>
                    </div>
                    <RoomHelpers row={row.row} answered={replies.some((reply) => reply.runId === row.row.runId)} />
                  </div>
                </div>
              ) : (
                <>
                  {/* The reply, then its discussion cards at the row's level like every card */}
                  <div className="kin-said fade-up mt-3 flex items-start gap-2.5">
                    <Avatar
                      shape={row.reply.member.shape}
                      color={row.reply.member.color}
                      picture={row.reply.member.avatarImage}
                      size={32}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="mb-1 flex flex-wrap items-baseline gap-x-2">
                        <span
                          className="text-[13px] font-medium"
                          style={{ color: botTextColor(row.reply.member.color) }}
                        >
                          {row.reply.member.name}
                        </span>
                        {row.reply.member.removed && (
                          <span className="text-[11px] text-faint">{t("roomView.leftRoom")}</span>
                        )}
                        <span className="text-[11px] text-faint">
                          <MessageTime at={row.reply.at} />
                          {row.reply.late ? t("words.late") : ""}
                        </span>
                      </div>
                      <div
                        data-message-body="markdown"
                        className="md bubble kin-room-msg fade-up w-fit text-[14px] leading-[22px] break-words"
                      >
                        {/* Plain text, as on the boards */}
                        <RichMarkdown
                          bots={[...botNames, ...personNames(room.turns, row.reply.runId, userName)]}
                          components={{ a: RoomBotLink }}
                        >
                          {row.reply.text}
                        </RichMarkdown>
                      </div>
                      <RoomReplyFiles room={room} text={row.reply.text} color={row.reply.member.color} />
                    </div>
                  </div>
                  <RoomReceipt
                    roomId={roomId}
                    member={row.reply.member}
                    at={row.reply.at}
                    replies={answered}
                    ask={ask}
                  />
                  <RoomBlock member={row.reply.member} runId={row.reply.runId} />
                  {/* (#64) What this bot did, one block per bot */}
                  {placed.byRun.has(row.reply.runId) && (
                    <DiscussionCards roomId={roomId} discussions={placed.byRun.get(row.reply.runId)!} />
                  )}
                </>
              )}
            </Fragment>
          ))}

          <RoomReceiptEnd
            roomId={roomId}
            members={room.members}
            replies={answered}
            // One whose conversation isn't read yet may have answered.
            busy={
              new Set([
                ...answering.map((member) => member.slug),
                ...room.members.flatMap(({ slug, threadId }) =>
                  threadId && !threadData[threadId]?.loaded ? [slug] : [],
                ),
              ])
            }
            ask={ask}
          />
          {works.going.map((work) => (
            <div key={`work:${work.id}`} className="kin-work-place">
              <RoomWorkCard roomId={roomId} work={work} name={nameOf(work.slug)} notices={notices} />
            </div>
          ))}
          {answering.map((member) => (
            <div key={`answering:${member.slug}`} className="fade-up flex items-center gap-2 py-2 pl-1 text-[13px]">
              <Avatar shape={member.shape} color={member.color} picture={member.avatarImage} size={20} />
              <span className="shimmer-text">
                {waiting.has(member.slug)
                  ? t("roomView.waiting", { name: member.name })
                  : t("roomView.answering", { name: member.name })}
              </span>
            </div>
          ))}
          {!running && latestTurn && <OwnMemoryHint key={latestTurn.id} roomId={roomId} turnId={latestTurn.id} />}
          {running && answering.length === 0 && (latestTurn?.runs?.length ?? 0) === 0 && (
            <div className="flex items-center gap-2 py-2 pl-1 text-[13px] text-muted">
              <Spinner size={13} /> {t("roomView.waitingMembers")}
            </div>
          )}
        </div>
      </div>

      {cards.length > 0 && (
        <button
          type="button"
          onClick={() => {
            const first = cards[0];
            document.getElementById(`room-card:${first.id}`)?.scrollIntoView({ block: "center", behavior: "smooth" });
          }}
          className="room-needs-you shrink-0"
        >
          <span className="size-2 rounded-full bg-[var(--attention)]" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate text-left">
            {cards.length === 1
              ? t("roomView.oneNeeds", { name: cards[0].member.name })
              : t("roomView.manyNeed", { count: cards.length })}
          </span>
          <span className="text-muted">{t("words.review")}</span>
        </button>
      )}
      {actionError && (
        <p role="alert" className="shrink-0 px-5 pb-1 text-[12.5px] text-danger">
          {actionError}
        </p>
      )}
      <div className="kin-chat-calls">
        <CallRequests
          bots={room.members.map((member) => member.slug)}
          place={{ roomId: room.id }}
          onOpenAccess={openBotApps}
        />
        {/* (section 51) What a bot offers here to learn: its owner's alone, no part of the room */}
        <RoomOffers roomId={room.id} />
      </div>
      <RoomReserve members={room.members} />
      <RoomComposer
        roomId={room.id}
        roomName={room.name}
        members={room.members}
        mentionPolicy={room.settings.mentionPolicy}
        lead={room.settings.lead}
        defaultResponder={room.settings.defaultResponder}
        running={running}
        leftRunning={works.going.length > 0}
        stopping={stopping}
        onStop={() => void halt()}
      />
      {membersOpen && <RoomMembers room={room} onClose={() => setMembersOpen(false)} />}
    </section>
  );
}

function RoomComposer({
  roomId,
  roomName = "room",
  members,
  mentionPolicy,
  lead,
  defaultResponder,
  running,
  leftRunning,
  stopping,
  onStop,
}: {
  roomId: string;
  roomName?: string; // The placeholder and the picker's sections name the room
  members: MemberView[];
  mentionPolicy: "anywhere" | "leading";
  lead: string;
  defaultResponder: "lead" | "everyone" | "mentions" | "router";
  running: boolean;
  /** Nobody may be answering, but a command goes on: Stop ends it too. */
  leftRunning: boolean;
  stopping: boolean;
  onStop: () => void;
}) {
  const stoppable = running || leftRunning;
  const offline = useApp((s) => s.offline);
  // A saved room's members may have changed: nothing is sent until the room itself is live.
  const savedCopy = useApp((s) => s.selectedRoom === roomId && s.roomStale);
  const mobile = useMobileChat();
  const initialDraft = useMemo(() => readRoomDraft(roomId), [roomId]);
  const [text, setText] = useState(initialDraft.text);
  const attachments = usePendingAttachments(initialDraft.attachments);
  const [mention, setMention] = useState<{ start: number; query: string; index: number } | null>(null);
  const [focused, setFocused] = useState(false);
  const [sending, setSending] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [error, setError] = useState("");
  const plus = useRef<HTMLButtonElement>(null);
  const resetGroup = useRef<HTMLDivElement>(null);
  const dismissed = useRef<string | null>(null);
  const isComposing = useRef(false);
  const composingData = useRef("");
  const ta = useRef<HTMLTextAreaElement>(null);
  const listId = useId();
  // a suggestion in the welcome puts its words here
  useComposerFill(
    roomId,
    useCallback((words: string) => {
      setText(words);
      requestAnimationFrame(() => ta.current?.focus({ preventScroll: true }));
    }, []),
  );

  // a bot that is not in the room can be @-mentioned too; sending adds it (and says so, with Undo)
  const allBots = useApp((s) => s.bots);
  const outside = useMemo(
    () =>
      outsideBots(
        Object.values(allBots),
        members.map((member) => member.slug),
      ),
    [allBots, members],
  );
  // The picker lists the room's bots, not an "all" row (the board has none; typing @all still reaches everyone)
  const inside = useMemo<MentionBot[]>(
    () =>
      members.map((member) => ({
        slug: member.slug,
        name: member.name,
        label: member.label,
        shape: member.shape,
        color: member.color,
        avatarImage: member.avatarImage,
      })),
    [members],
  );
  const candidates = useMemo<MentionBot[]>(() => [...inside, ...outside], [inside, outside]);
  // Only a pick from "Not in #room" adds a bot; typed text never does. A pick counts while its @Name is in the draft.
  const [outsidePicks, setOutsidePicks] = useState<MentionBot[]>([]);
  const pickedOutside = useMemo(
    () => outsidePicks.filter((bot) => mentionsInText(text, [bot.name], mentionPolicy).length > 0),
    [outsidePicks, text, mentionPolicy],
  );
  useEffect(() => {
    if (pickedOutside.length !== outsidePicks.length) setOutsidePicks(pickedOutside);
  }, [pickedOutside, outsidePicks]);

  const sections = useMemo(
    () => (mention ? sectionedSuggestions(mention.query, inside, outside) : null),
    [mention, inside, outside],
  );
  const suggestions = sections?.all ?? [];

  // Who this draft addresses, read with the same rules the server uses (mention-rules.mts). The chips
  // answer "who is going to see this?" before sending, and a room has no other way to show it.
  const addressed = useMemo(() => {
    if (!text.trim()) return [] as { key: string; name: string; member?: MemberView }[];
    const matched = new Set(
      mentionsInText(
        text,
        [...members.map((member) => member.name), ...pickedOutside.map((bot) => bot.name), "everyone"],
        mentionPolicy,
      ).map((name) => name.toLowerCase()),
    );
    return [...matched].map((key) => {
      if (key === "all" || key === "everyone") return { key, name: t("words.everyone") };
      const member = members.find((candidate) => candidate.name.toLowerCase() === key);
      if (!member) {
        const other = pickedOutside.find((bot) => bot.name.toLowerCase() === key);
        if (other)
          return {
            key,
            name: other.name,
            member: {
              shape: other.shape ?? "sphere",
              color: other.color ?? "gray",
              avatarImage: other.avatarImage ?? null,
            } as MemberView,
          };
      }
      return { key, name: member?.name ?? key, member };
    });
  }, [text, members, pickedOutside, mentionPolicy]);

  // The draft belongs to the room, not to this mount: going back or reloading keeps it, files included.
  useEffect(() => {
    const uploading = attachments.items
      .filter((item) => item.state === "uploading")
      .map(({ attachment }) => ({
        type: attachment.type,
        id: attachment.id,
        name: attachment.name,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes,
      }));
    writeRoomDraft(roomId, {
      text,
      attachments: attachments.ready.map(({ type, id, name, mimeType, sizeBytes }) => ({
        type,
        id,
        name,
        mimeType,
        sizeBytes,
      })),
      uploading,
    });
  }, [roomId, text, attachments.items, attachments.ready]);

  // A draft that came back from disk may contain files whose upload died with the page. They
  // cannot be resumed, so the composer says so instead of dropping them silently.
  useEffect(() => {
    const interrupted = initialDraft.uploading.length;
    if (interrupted === 0) return;
    toast(interrupted === 1 ? t("roomView.oneFile") : t("roomView.manyFiles", { count: interrupted }));
  }, [initialDraft]);

  const textNow = useRef(text);
  useEffect(() => {
    textNow.current = text;
  });
  const dictation = useDictation({ getText: () => textNow.current, setText, threadId: roomId });
  // (#227) A member's question rises from behind this composer, naming the bot; what is written here is then the answer.
  const threadKey = members.flatMap((member) => (member.threadId ? [member.threadId] : []));
  const dock = useQuestionDock({
    scope: roomScope(roomId),
    threadIds: threadKey,
    composer: {
      text,
      setText,
      files: attachments.ready,
      uploading: attachments.busy,
      removeFile: attachments.remove,
      engaged: attachments.items.length > 0,
      message: false,
      field: ta,
    },
    mobile,
    offline: offline || savedCopy,
    dictating: dictation.listening || dictation.transcribing,
    roomName,
  });
  const insertAt = () => {
    const element = ta.current;
    if (!element) return;
    element.focus({ preventScroll: true });
    const at = element.selectionStart;
    replaceText(element, { from: at, to: at, insert: "@" }, setText);
    recompute(element.value, element.selectionStart);
  };

  const removeMention = (name: string) => {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    setText((current) =>
      current
        .replace(new RegExp(`@${escaped}`, "i"), "")
        .replace(/[ \t]{2,}/g, " ")
        .trimStart(),
    );
    setMention(null);
    dismissed.current = null;
    requestAnimationFrame(() => ta.current?.focus({ preventScroll: true }));
  };

  useEffect(watchPauses, []);
  const pausedBots = usePauses((state) => state.notices);
  const leadName = members.find((member) => member.slug === lead)?.name ?? t("words.theLead");
  // What a paused bot changes comes first, and in few words: a phone has room for no more.
  const asleep = members.filter(({ slug }) => slug in pausedBots);
  const responderHint =
    defaultResponder === "everyone"
      ? asleep.length === 1
        ? t("roomView.noMentionPaused", { name: asleep[0]!.name })
        : asleep.length
          ? t("roomView.noMentionAwake", { count: asleep.length })
          : t("roomView.noMentionAll")
      : defaultResponder === "mentions"
        ? t("roomView.noMentionNone")
        : defaultResponder === "router"
          ? t("roomView.noMentionRouter")
          : t(lead && lead in pausedBots ? "roomView.noMentionPaused" : "roomView.noMentionLead", { name: leadName });

  const recompute = (value: string, cursor: number | null) => {
    if (cursor === null || dismissed.current === value) {
      setMention(null);
      return;
    }
    const query = activeMentionQuery(value, cursor, candidates);
    if (!query) {
      setMention(null);
      return;
    }
    setMention((current) => {
      const list = sectionedSuggestions(query.query, inside, outside).all; // The picker's two sections are one list to the keys
      return {
        start: query.start,
        query: query.query,
        index: Math.min(current?.index ?? 0, Math.max(0, list.length - 1)),
      };
    });
  };

  const mentionCursor = (element: HTMLTextAreaElement, composing: boolean) =>
    mentionCaret(element.value, element.selectionStart, element.selectionEnd, composing ? composingData.current : null);

  const pick = (picked: MentionBot) => {
    const element = ta.current;
    if (!element) return;
    element.focus({ preventScroll: true });
    const cursor = mentionCursor(element, isComposing.current) ?? element.selectionStart;
    const edit = mentionEdit(element.value, cursor, picked);
    if (isComposing.current) {
      isComposing.current = false;
      composingData.current = "";
      element.setRangeText(edit.insert, edit.from, edit.to, "end");
      setText(element.value);
    } else {
      replaceText(element, edit, setText);
    }
    setMention(null);
    if (outside.some((bot) => bot.slug === picked.slug))
      setOutsidePicks((current) => [...current.filter((bot) => bot.slug !== picked.slug), picked]);
  };

  useLayoutEffect(() => {
    fitField(ta.current, FIELD_MAX);
  }, [text]);

  // Who will answer stands behind the composer: the bots named here, or the ones at work, or whoever the room gives it to.
  const questionUp = dock.mode === "open" || !!dock.offer;
  const dictating = dictation.listening || dictation.transcribing;
  const hasDraft = !!text.trim() || attachments.items.length > 0;
  const threads = useApp((s) => s.threads);
  const faces = useMemo(
    () =>
      whoAnswers({
        members,
        named: addressed.map((item) => item.key),
        working: members.filter((member) => isAtWork(member.threadId ? threads[member.threadId] : undefined)),
        responder: defaultResponder,
        lead,
        outside: pickedOutside,
      }),
    [members, addressed, threads, defaultResponder, lead, pickedOutside],
  );
  const life = useComposerLife({
    field: ta,
    written: hasDraft,
    dictating,
    working: running,
    question: questionUp,
    onFiles: (files) => void attachments.addFiles(files),
  });

  const submit = async () => {
    // Enter reaches this too, so the offline guard belongs here and not only on the Send button.
    if (offline || savedCopy) return;
    if (dock.submit()) return; // (#227) with a question up the text is its answer, never a message
    const trimmed = text.trim();
    if ((!trimmed && attachments.ready.length === 0) || sending || resetting || attachments.busy) return;
    const names = [...members.map((member) => member.name), ...pickedOutside.map((bot) => bot.name)]; // a picked outside bot's @ is sent as a slug too
    // The server's explicit list wins and ignores "@all" as a slug, so it expands to every member.
    // `@all` and `@everyone` both mean every member, as on the server.
    const mentions = Array.from(
      new Set(
        mentionsInText(trimmed, [...names, "everyone"], mentionPolicy).flatMap((name) => {
          if (name === "all" || name.toLowerCase() === "everyone") return members.map((member) => member.slug);
          const member = [...members, ...pickedOutside].find(
            (candidate) => candidate.name.toLowerCase() === name.toLowerCase(),
          );
          return member ? [member.slug] : [];
        }),
      ),
    );
    setSending(true);
    setError("");
    noteSent(`room:${roomId}`);
    life.sent();
    try {
      await sendRoomMessage(roomId, trimmed, mentions, null, attachments.ready);
      setText("");
      setOutsidePicks([]);
      attachments.clear();
      clearRoomDraft(roomId);
      setMention(null);
      dismissed.current = null;
      requestAnimationFrame(() => ta.current?.focus({ preventScroll: true }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("roomView.sendFailed"));
    } finally {
      setSending(false);
    }
  };

  /** Start over: the same threads, a fresh session each, and no messages left to read. */
  const startOver = async () => {
    if (resetting || sending) return;
    setResetting(true);
    setError("");
    try {
      await resetRoom(roomId);
      // What was written but not sent is not part of the conversation being cleared.
      setMention(null);
      setConfirmReset(false);
      toast(t("roomView.restartedFresh"));
      requestAnimationFrame(() => ta.current?.focus({ preventScroll: true }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("roomView.startOverFailed"));
    } finally {
      setResetting(false);
    }
  };

  const cancelReset = () => {
    setConfirmReset(false);
    plus.current?.focus({ preventScroll: true });
  };

  // Opening the question takes focus out of the menu that asked it; the calm answer gets it.
  useEffect(() => {
    if (confirmReset) resetGroup.current?.querySelector<HTMLButtonElement>("button")?.focus();
  }, [confirmReset]);

  // To whom it goes: with nobody named, what the room does with it; the names, each with its ×.
  const toWhom =
    addressed.length > 0 ? (
      <>
        <span className="text-faint">{t("roomView.to")}</span>
        {addressed.map((item) => (
          <button
            key={item.key}
            type="button"
            onClick={() => removeMention(item.name)}
            title={t("roomView.removeMention", { name: item.name })}
            aria-label={t("roomView.removeMention", { name: item.name })}
            className="kin-cmp-to"
          >
            {item.member ? (
              <Avatar shape={item.member.shape} color={item.member.color} picture={item.member.avatarImage} size={13} />
            ) : (
              <UsersIcon size={12} className="text-muted" />
            )}
            <span style={item.member ? { color: botTextColor(item.member.color) } : undefined}>{item.name}</span>
            <XIcon size={11} className="text-faint" />
          </button>
        ))}
      </>
    ) : (
      <span className="kin-cmp-hint min-w-0">{responderHint}</span>
    );
  // The same people, marked in the words.
  const called = useMemo(
    () =>
      addressed.flatMap((item) =>
        item.member ? [{ name: item.name, color: item.member.color }] : [{ name: "all" }, { name: "everyone" }],
      ),
    [addressed],
  );
  const saysWhom = (addressed.length > 0 || focused) && !dock.answering;

  return (
    <ComposerShell
      life={life}
      dock={dock}
      faces={faces}
      dictating={dictating}
      working={running}
      compact={mobile || questionUp}
      style={faces.length ? botTokens(faces[0].color) : undefined}
      above={
        <>
          <DictationNotes dictation={dictation} />
          {error && (
            <p role="alert" className="px-1 pb-1 text-[12.5px] text-danger">
              {error}
            </p>
          )}
        </>
      }
      tab={
        !questionUp && (
          <RoomActivity
            room={{ id: roomId, name: roomName, members }}
            toWhom={saysWhom ? toWhom : null}
            onStop={stoppable && hasDraft ? onStop : undefined}
            stopping={stopping}
            onTone={life.setTab}
          />
        )
      }
      menu={
        mention &&
        sections &&
        suggestions.length > 0 && (
          <RoomMentionMenu
            id={listId}
            roomId={roomId}
            roomName={roomName}
            members={members}
            sections={sections}
            activeIndex={mention.index}
            onPick={pick}
            onHover={(index) => setMention((current) => (current ? { ...current, index } : null))}
          />
        )
      }
    >
      <ComposerQuestionNotes dock={dock} />
      {questionUp && (
        <RoomActivity
          room={{ id: roomId, name: roomName, members }}
          inline
          onStop={stoppable ? onStop : undefined}
          stopping={stopping}
        />
      )}
      {questionUp && saysWhom && <div className="kin-cmp-whom">{toWhom}</div>}
      {confirmReset && (
        <div
          ref={resetGroup}
          role="group"
          aria-label={t("words.startOver")}
          className="flex flex-wrap items-center gap-2 px-3 pt-3 text-[12.5px]"
        >
          <span className="mr-auto text-muted">{t("roomView.startOverAsk")}</span>
          <RoomRoutinesNote roomId={roomId} startOver className="order-last w-full pb-1 text-warn-text" />
          <Pill variant="ghost" disabled={resetting} onClick={cancelReset}>
            {t("words.cancel")}
          </Pill>
          <Pill variant="danger" disabled={resetting} onClick={() => void startOver()}>
            {resetting && <Spinner />} {t("words.startOver")}
          </Pill>
        </div>
      )}
      <PendingAttachments items={attachments.items} onRemove={attachments.remove} />
      {offline && <p className="px-3 pt-1.5 text-[11.5px] text-muted">{t("composer.offline")}</p>}
      <div className="composer-controls kin-composer-wide">
        <div className="kin-cmp-field" data-words={text ? "" : undefined}>
          <textarea
            ref={ta}
            value={text}
            rows={1}
            placeholder={dock.placeholder ?? t("roomView.placeholder", { room: roomName })}
            aria-label={t("roomView.messageRoom")}
            aria-autocomplete="list"
            aria-controls={mention ? listId : undefined}
            aria-expanded={mention ? true : undefined}
            aria-activedescendant={mention && suggestions.length > 0 ? `${listId}-opt-${mention.index}` : undefined}
            spellCheck
            enterKeyHint={mobile ? "enter" : undefined}
            className="kin-composer-input scroll-thin"
            onPointerDown={life.engage}
            onScroll={(event) => fadeField(event.currentTarget)}
            onFocus={() => setFocused(true)}
            onBlur={() => {
              setFocused(false);
              setMention(null);
            }}
            onChange={(event) => {
              dock.typed();
              life.engage();
              dismissed.current = null;
              const target = event.currentTarget;
              const value = target.value;
              setText(value);
              recompute(value, mentionCursor(target, isComposing.current));
            }}
            onSelect={(event) =>
              recompute(event.currentTarget.value, mentionCursor(event.currentTarget, isComposing.current))
            }
            onCompositionStart={() => {
              isComposing.current = true;
              composingData.current = "";
            }}
            onCompositionUpdate={(event) => {
              composingData.current = event.data ?? "";
              const target = event.currentTarget;
              recompute(target.value, mentionCursor(target, true));
            }}
            onCompositionEnd={(event) => {
              isComposing.current = false;
              composingData.current = "";
              recompute(event.currentTarget.value, mentionCursor(event.currentTarget, false));
            }}
            onKeyDown={(event) => {
              // Keys typed into an IME composition belong to the IME, not to sending or the menu.
              if (isComposing.current || event.nativeEvent.isComposing) return;
              if (mention && suggestions.length > 0) {
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  setMention((current) =>
                    current ? { ...current, index: (current.index + 1) % suggestions.length } : null,
                  );
                  return;
                }
                if (event.key === "ArrowUp") {
                  event.preventDefault();
                  setMention((current) =>
                    current
                      ? { ...current, index: (current.index - 1 + suggestions.length) % suggestions.length }
                      : null,
                  );
                  return;
                }
                if (event.key === "Enter" || event.key === "Tab") {
                  event.preventDefault();
                  const picked = suggestions[mention.index];
                  if (picked) pick(picked);
                  return;
                }
                if (event.key === "Escape") {
                  event.preventDefault();
                  dismissed.current = event.currentTarget.value;
                  setMention(null);
                  return;
                }
              }
              // Esc gives up the dictation, and takes nothing else with it.
              if (dictation.listening && event.key === "Escape") {
                event.preventDefault();
                dictation.cancel();
                return;
              }
              if (dock.escape(event)) return; // (#227) Esc folds the question
              // On a phone Enter is the newline key; the send button is the only way to send.
              if (!mobile && event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void submit();
              }
            }}
          />
          <MentionMarks text={text} who={called} />
          {dictating && (
            <>
              <HeardWords text={text} dictation={dictation} />
              <Wave />
            </>
          )}
        </div>
        <div className="kin-cmp-tray">
          {dictating && <DictationStatus dictation={dictation} />}
          <div className="kin-cmp-tools" hidden={dictating}>
            <ComposerActions
              mobile={mobile}
              onFiles={attachments.addFiles}
              triggerRef={plus}
              resetKey={roomId}
              actions={[
                {
                  key: "start-over",
                  label: t("words.startOver"),
                  icon: RefreshCwIcon,
                  onSelect: () => setConfirmReset(true),
                },
              ]}
            />
            {!dock.answering && (
              <ComposerTools
                onAt={insertAt}
                sideChat={false}
                onFresh={null}
                onPrefix={() => {}}
                commands={[
                  {
                    label: t("words.startOver"),
                    detail: t("roomView.freshSessions"),
                    onSelect: () => setConfirmReset(true),
                  },
                ]}
              />
            )}
          </div>
          <DictateButton dictation={dictation} />
          <ComposerQuestionBar dock={dock} />
          {(!dock.primary || (!dock.answering && !!text.trim())) && (
            <ComposerSend
              stop={stoppable && !hasDraft && dock.mode !== "open"}
              onStop={onStop}
              stopDisabled={stopping}
              ready={hasDraft}
              busy={sending || stopping}
              sends={life.hops}
              onSend={() => void submit()}
              style={dock.answering && text.trim() ? dock.tint : undefined}
              answer={dock.answering && !!text.trim()}
              disabled={
                dock.held ||
                offline ||
                savedCopy ||
                sending ||
                resetting ||
                attachments.busy ||
                (!text.trim() && attachments.ready.length === 0)
              }
              title={offline ? t("composer.offlineSend") : t("words.send")}
              label={offline ? t("composer.offlineSend") : t("words.send")}
            />
          )}
        </div>
      </div>
    </ComposerShell>
  );
}
