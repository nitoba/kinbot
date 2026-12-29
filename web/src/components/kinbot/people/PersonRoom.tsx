// A room, for someone invited (boards "45 · Membro · Sala" and "45 · Visitante · Sala"): the channel with a name on every message,
// the bots that didn't answer a person (`turn.skipped`), what the bots wait on as the gateway says the one looking may act on it
// (`GET /api/rooms/<id>/requests`: an admin approves or denies, a Member is told only the admins approve and who was told, a
// Visitor doesn't see an open one, an answered one is a receipt; a question is answered here, from the words the gateway gives it),
// and a composer that is a sentence for a Visitor. Nothing here asks T3: the room's turns come from the gateway, which keeps a
// person off the bots' own conversations, and with each bot's answer (`turn.replies`: its words, what it is doing, its files). The
// room is read when it opens and then kept by the live channel (`GET /api/room-live`, roomLive.ts), not read again.
import { OthersReserve } from "../ReserveCard"; // (#423)
import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import {
  AtSignIcon,
  ChevronLeftIcon,
  EyeIcon,
  HashIcon,
  PaperclipIcon,
  SendIcon,
  ShieldCheckIcon,
  XIcon,
} from "../../../icons";
import type {
  ProgressKind,
  ReplyProgress,
  RoomFileView,
  RoomQuestionView,
  SkippedBot,
} from "../../../../../shared/room-people.mts";
import type { MessageKey } from "../../../../../shared/i18n/index.mts";
import { Avatar } from "../../Avatar";
import { OptionRow } from "../OptionRow";
import { DateSep, MessageTime } from "../../Cards";
import { PersonMarkdown } from "./PersonMarkdown";
import { IconButton, Pill, Spinner } from "../../ui";
import { fmt, t } from "../../../lib/i18n";
import { startsDay, useLocalCalendar } from "../../../lib/messageTime";
import { fitField } from "../composer/ComposerShell";
import { clearRoomDraft, readRoomDraft, flushRoomDraft, saveRoomDraft } from "../../../lib/roomDrafts";
import { lostWriter, mayWriteRoom } from "../../../lib/kinbot/people/model";
import {
  AttachError,
  attachWords,
  attachmentsOf,
  precheck,
  uploadRoomFile,
} from "../../../lib/kinbot/people/roomFiles";
import {
  HIT_WORDS,
  hitHolds,
  isLimitReason,
  limitHitOf,
  resetDay,
  type LimitHit,
} from "../../../lib/kinbot/people/teamUsage";
import { useMembership } from "../../../lib/kinbot/people/personStore";
import {
  replyShows,
  requestCards,
  requestKey,
  type RequestCard,
  type TurnReply,
} from "../../../lib/kinbot/people/roomFeed";
import { liveOpen } from "../../../lib/kinbot/people/roomLive";
import { setRoomRequests, useRoomRequests } from "../../../lib/kinbot/people/roomLiveModel";
import {
  answerRequest,
  fetchRoomRequests,
  type AnswerAction,
  type QuestionAnswers,
  type RequestAnswer,
  type RoomRequestView,
} from "../../../lib/kinbot/people/roomRequests";
import { newSinceIndex } from "../../../lib/kinbot/roomUnread";
import type { MemberView, RoomTurn, RoomView } from "../../../lib/rooms";
import { RoomReceipt, RoomReceiptEnd, type RoomAsk } from "../AppReceipt";
import { ensureRoom, sendRoomMessage, useApp, type Attachment } from "../../../store";
import { Empty } from "../finish";
import { NewSinceDivider, RoomUserMessage } from "../RoomUserMessage";
import { useRoomVisit } from "../useRoomVisit";
import { FaceStack } from "../FaceStack";
import { PersonBadge } from "./PeopleParts";
import { NotFoundPage } from "./PersonPages";
import { RoomRemoved } from "./AccessNotices";
import { usePerson } from "../../../lib/kinbot/people/personStore";
import { followPersonRoom, refreshPerson } from "../../../store/personSlice";
import { SKIPPED_PAUSED } from "../../../../../shared/bot-pause.mts";
import { usePauses } from "../../../lib/kinbot/pauseStore";
import { PausedForPeople, PausableFace } from "../PauseCard";
import { loadCallApprovals } from "../../../lib/kinbot/callApprovals";
import { CallRequests } from "../CallApprovalCard";

export type Row =
  | { kind: "user"; id: string; at: string; turn: RoomTurn }
  | { kind: "reply"; id: string; at: string; member: MemberView | null; name: string; reply: TurnReply }
  | { kind: "answering"; id: string; at: string; members: MemberView[] }
  | { kind: "skipped"; id: string; at: string; bots: { slug?: string; name: string; reasons: string[] }[] }
  | { kind: "request"; id: string; at: string; card: RequestCard };

/** The channel's rows: each message, the bots that skipped it, what the members said back, who is answering now, and the requests in time order. */
export function personRows(
  room: RoomView,
  requests: readonly RoomRequestView[],
  role: Parameters<typeof requestCards>[1],
): Row[] {
  const bySlug = new Map<string, MemberView>(
    [...room.members, ...(room.formerMembers ?? [])].map((member) => [member.slug, member]),
  );
  const rows: Row[] = [];
  for (const turn of room.turns) {
    rows.push({ kind: "user", id: `u:${turn.id}`, at: turn.at, turn });
    if (turn.skipped?.length)
      rows.push({
        kind: "skipped",
        id: `s:${turn.id}`,
        at: turn.at,
        bots: turn.skipped.map((bot: SkippedBot) => ({
          slug: bot.slug,
          name: bySlug.get(bot.slug)?.name ?? bot.slug,
          reasons: bot.reasons,
        })),
      });
    for (const [index, reply] of (turn.replies ?? []).entries()) {
      if (!replyShows(reply)) continue;
      const member = bySlug.get(reply.slug) ?? null;
      rows.push({
        kind: "reply",
        id: `r:${turn.id}:${index}`,
        at: reply.at ?? reply.startedAt ?? turn.at,
        member,
        name: reply.name || member?.name || reply.slug,
        reply,
      });
    }
    // With the replies, each bot at work has its own row; the line "… are answering" is for a gateway that doesn't send them.
    const waiting =
      turn.status === "running" && !turn.replies
        ? turn.runs.filter((run) => !run.status).flatMap((run) => bySlug.get(run.slug) ?? [])
        : [];
    if (waiting.length) rows.push({ kind: "answering", id: `a:${turn.id}`, at: turn.at, members: waiting });
  }
  // A request with no time sorts after the newest message: it is waiting now.
  const latest = room.turns.at(-1)?.at ?? room.createdAt;
  for (const card of requestCards(requests, role))
    rows.push({
      kind: "request",
      id: `q:${requestKey(card.request)}`,
      at: card.request.at ?? card.request.answered?.at ?? latest,
      card,
    });
  return rows.toSorted((a, b) => a.at.localeCompare(b.at));
}

/** Whose answer came when, and who is still at work: where a bot's receipt goes (AppReceipt.tsx). */
export const saidIn = (rows: readonly Row[]) =>
  rows.flatMap((row) =>
    row.kind === "reply" && row.reply.status !== "working" ? [{ slug: row.reply.slug, at: row.at }] : [],
  );
export const busyIn = (rows: readonly Row[]) =>
  new Set(
    rows.flatMap((row) =>
      row.kind === "reply" && row.reply.status === "working"
        ? [row.reply.slug]
        : row.kind === "answering"
          ? row.members.map((member) => member.slug)
          : [],
    ),
  );
export const receiptMember = (row: Extract<Row, { kind: "reply" }>) => ({
  slug: row.reply.slug,
  name: row.name,
  ...(row.member?.color ? { color: row.member.color } : {}),
});

const NONE: RoomRequestView[] = [];

export function PersonRoom({ roomId, narrow, onBack }: { roomId: string; narrow: boolean; onBack?: () => void }) {
  useLocalCalendar();
  const room = useApp((state) => (state.roomView?.id === roomId ? state.roomView : null));
  const gone = useApp((state) => state.selectedRoom === roomId && state.roomGone);
  const failed = useApp((state) => (state.selectedRoom === roomId ? state.roomError : null));
  const removed = usePerson((state) => state.access?.kind === "room");
  const membership = useMembership();
  // A custom role's cards are what the gateway says it may do; only a visitor's open requests are hidden by the role.
  const role = membership && membership.roleName === undefined ? membership.role : null;
  const since = useRoomVisit(roomId);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  useEffect(() => {
    ensureRoom(roomId);
  }, [roomId]);
  // The room is gone for them: taken away, or never theirs. Which one is the session's to say.
  useEffect(() => {
    if (gone) void refreshPerson();
  }, [gone]);

  // The live channel is open while the room is looked at: it keeps the room, and what its bots wait on, after one reading each.
  useEffect(() => followPersonRoom(), []);
  const requests = useRoomRequests((state) => state.byRoom[roomId]) ?? NONE;
  // ("Acesso fino") The calls waiting aren't the room's: asked for on their own while the room is open.
  useEffect(() => {
    const timer = window.setInterval(() => document.visibilityState !== "hidden" && void loadCallApprovals(), 10_000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    let live = true;
    void fetchRoomRequests(roomId).then((list) => live && setRoomRequests(roomId, list));
    return () => {
      live = false;
    };
  }, [roomId]);
  // An answer is told by the channel; only without one is the list read again.
  const reloadRequests = () => {
    if (!liveOpen()) void fetchRoomRequests(roomId).then((list) => setRoomRequests(roomId, list));
  };

  const rows = useMemo(() => (room ? personRows(room, requests, role) : []), [room, requests, role]);
  const said = useMemo(() => saidIn(rows), [rows]);
  const newAt = newSinceIndex(rows, since);
  const last = rows.at(-1)?.id;
  useLayoutEffect(() => {
    const box = scroller.current;
    if (box && stick.current) box.scrollTop = box.scrollHeight;
    // oxlint-disable-next-line react/exhaustive-effect-dependencies, react-hooks/exhaustive-deps -- follows the newest row, which the effect does not read
  }, [last]);

  if (removed) return <RoomRemoved />;
  if (gone) return <NotFoundPage narrow={narrow} {...(onBack ? { onBack } : {})} />;
  if (!room)
    return (
      <section
        className="grid min-w-0 flex-1 place-items-center bg-chat"
        aria-busy={!failed}
        data-testid="room-loading"
      >
        {failed ? <Empty mood="surprised" title={failed} /> : <Spinner size={18} />}
      </section>
    );

  const writer = mayWriteRoom(membership, roomId, room.parentId);
  const ask: RoomAsk = writer
    ? {
        now: true,
        send: async (text, member) => void (await sendRoomMessage(roomId, `@${member.name} ${text}`, [member.slug])),
      }
    : null;
  const owner = membership?.owner?.name ?? null;
  const people = new Set(room.turns.flatMap((turn) => (turn.author ? [turn.author.personId] : []))).size;
  return (
    <section
      className="people-room flex min-w-0 flex-1 flex-col bg-chat"
      aria-label={room.name}
      data-role={role ?? undefined}
    >
      <header className="people-room-head chat-header">
        {onBack && (
          <IconButton onClick={onBack} className="chat-back -ml-2" aria-label={t("words.back")}>
            <ChevronLeftIcon size={24} />
          </IconButton>
        )}
        <h1>
          <HashIcon size={15} aria-hidden="true" className="text-muted" />
          <span className="kf-two truncate font-display leading-[17px] font-semibold">{room.name}</span>
          <span className="text-[13px] text-muted max-md:hidden">{t("channelHead.channel")}</span>
        </h1>
        <span className="people-room-faces" title={room.members.map((member) => member.name).join(", ")}>
          <FaceStack
            overlap={6}
            ring={1.5}
            faces={room.members.slice(0, 4).map((member) => ({
              key: member.slug,
              face: (
                <PausableFace
                  slug={member.slug}
                  shape={member.shape}
                  color={member.color}
                  picture={member.avatarImage}
                  size={22}
                />
              ),
            }))}
          />
          <span className="max-sm:hidden">
            {people > 1
              ? t("people.room.count", { bots: room.members.length, people })
              : t("people.room.bots", { count: room.members.length })}
          </span>
        </span>
      </header>

      <div
        ref={scroller}
        className="people-room-scroll scroll-thin"
        onScroll={(event) => {
          const box = event.currentTarget;
          stick.current = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
        }}
      >
        <div className="people-room-flow">
          {rows.length === 0 && (
            <Empty mood="happy" title={t("people.room.empty.title")}>
              {writer ? t("people.room.empty.text") : t("people.room.empty.read")}
            </Empty>
          )}
          {rows.map((row, index) => (
            <Fragment key={row.id}>
              {startsDay(row.at, rows[index - 1]?.at) && <DateSep at={row.at} />}
              {newAt === index && since && <NewSinceDivider since={since} />}
              {row.kind === "user" && <RoomUserMessage turn={row.turn} roomId={roomId} />}
              {row.kind === "reply" && <Reply row={row} />}
              {row.kind === "reply" && row.reply.status !== "working" && (
                <RoomReceipt roomId={roomId} member={receiptMember(row)} at={row.at} replies={said} ask={ask} />
              )}
              {row.kind === "answering" && <Answering members={row.members} />}
              {row.kind === "skipped" && <Skipped bots={row.bots} />}
              {row.kind === "request" && <Request card={row.card} owner={owner} onAnswered={reloadRequests} />}
            </Fragment>
          ))}
          <RoomReceiptEnd roomId={roomId} members={room.members} replies={said} busy={busyIn(rows)} ask={ask} />
        </div>
      </div>

      {/* ("Acesso fino") A call of these bots' this person may approve. */}
      <div className="kin-chat-calls">
        <CallRequests bots={room.members.map((member) => member.slug)} place={{ roomId }} />
      </div>

      <OthersReserve members={room.members} />

      {writer ? (
        <Composer roomId={roomId} name={room.name} />
      ) : (
        <div className="people-readonly" role="status" data-testid="read-only">
          <EyeIcon size={16} aria-hidden="true" />
          <span>
            <b>{t("people.room.readOnly.title")}</b>
            <i>{t("people.room.readOnly.text")}</i>
          </span>
        </div>
      )}
    </section>
  );
}

/** What a bot did, in words: "Read 3 files · Ran 1 command", and what it does now or waits for. Counted by the gateway: nothing of what the steps held. */
function Progress({ progress, working }: { progress: ReplyProgress; working: boolean }) {
  const done = progress.steps.map((step) =>
    t(`people.progress.step.${step.kind}` as MessageKey, { count: step.count }),
  );
  const now = working
    ? progress.waitingOn
      ? t(`people.progress.waiting.${progress.waitingOn}` as MessageKey)
      : progress.now
        ? t(`people.progress.now.${progress.now as ProgressKind}` as MessageKey)
        : null
    : null;
  if (!done.length && !now) return null;
  return (
    <p className="people-reply-progress" data-testid="reply-progress" data-waiting={progress.waitingOn ?? undefined}>
      {[...done, ...(now ? [now] : [])].join(" · ")}
    </p>
  );
}

/** The files a bot posted in its reply (the room's own addresses: the gateway serves them, never the bot's folders). */
function ReplyFiles({ files }: { files: RoomFileView[] }) {
  return (
    <ul className="people-reply-files" data-testid="reply-files">
      {files.map((file) => (
        <li key={file.id}>
          {file.type === "image" ? (
            <a data-picture="" href={file.url} target="_blank" rel="noreferrer noopener" title={file.name}>
              <img src={file.url} alt={file.name} loading="lazy" />
            </a>
          ) : (
            <a
              href={file.url}
              target="_blank"
              rel="noreferrer noopener"
              aria-label={t("people.reply.file", { name: file.name })}
            >
              {file.name}
            </a>
          )}
        </li>
      ))}
    </ul>
  );
}

const ENDED: Record<string, MessageKey> = {
  failed: "people.reply.failed",
  stopped: "people.reply.stopped",
};
/** Why a bot has no words, when it hasn't. */
function endedLine(reply: TurnReply, name: string): string | null {
  if (reply.status === "working" || reply.text) return null;
  if (reply.why === "plan")
    return t(reply.status === "waiting" ? "reserve.reply.waits" : "reserve.reply.out", { name }); // (#423)
  if (reply.why === "timeout") return t("people.reply.timeout", { name });
  if (reply.why === "no-reply") return t("people.reply.noReply", { name });
  if (reply.why === "passed") return t("people.reply.passed", { name });
  const key = ENDED[reply.status];
  return key ? t(key, { name }) : null;
}

export function Reply({ row }: { row: Extract<Row, { kind: "reply" }> }) {
  const { reply } = row;
  const working = reply.status === "working";
  const ended = endedLine(reply, row.name);
  return (
    <div className="mt-3 flex items-start gap-2.5" data-room-author="bot" data-reply-status={reply.status}>
      {row.member ? (
        <Avatar
          shape={row.member.shape}
          color={row.member.color}
          picture={row.member.avatarImage}
          size={32}
          {...(working ? { state: "working" as const } : {})}
        />
      ) : (
        <PersonBadge name={row.name} color={null} size={32} />
      )}
      <div className="min-w-0 flex-1">
        <div className="mb-1 flex flex-wrap items-baseline gap-x-2">
          <span className="text-[13px] font-medium">{row.name}</span>
          {!working && reply.at && (
            <span className="text-[11px] text-faint">
              <MessageTime at={reply.at} />
            </span>
          )}
        </div>
        {reply.text && (
          <div className="kin-room-msg text-[14px] leading-[22px]" data-partial={reply.partial ? "true" : undefined}>
            <PersonMarkdown>{reply.text}</PersonMarkdown>
          </div>
        )}
        {reply.files.length > 0 && <ReplyFiles files={reply.files} />}
        {reply.progress && <Progress progress={reply.progress} working={working} />}
        {working && !reply.progress?.now && !reply.progress?.waitingOn && !reply.text && (
          <p className="people-reply-progress" role="status">
            {t("people.reply.working", { name: row.name })}
          </p>
        )}
        {ended && <p className="people-reply-ended">{ended}</p>}
      </div>
    </div>
  );
}

export function Answering({ members }: { members: MemberView[] }) {
  return (
    <p className="people-answering" role="status">
      <FaceStack
        overlap={4}
        ring={1.5}
        faces={members.slice(0, 3).map((member) => ({
          key: member.slug,
          face: (
            <Avatar shape={member.shape} color={member.color} picture={member.avatarImage} size={20} state="working" />
          ),
        }))}
      />
      {t("people.room.answering", { names: fmt.list(members.map((member) => member.name)), count: members.length })}
    </p>
  );
}

/** "Contas a pagar doesn't answer guests: it can't be shared yet." under a person's message, one line per bot. */
export function Skipped({ bots }: { bots: { slug?: string; name: string; reasons: string[] }[] }) {
  const notices = usePauses((state) => state.notices);
  return (
    <ul className="people-skipped" data-testid="skipped">
      {bots.map((bot) => (
        <li key={bot.name}>
          {bot.reasons.includes(SKIPPED_PAUSED) && (
            <PausedForPeople bots={[{ name: bot.name, until: bot.slug ? notices[bot.slug]?.until : null }]} />
          )}
          {!bot.reasons.includes(SKIPPED_PAUSED) &&
            (lostWriter([bot]) ??
              (bot.reasons.every(isLimitReason)
                ? // (stage 3) A team limit held it back: not that it can't be shared, but that the month's limit was reached.
                  t("teamUsage.skipped.line", {
                    bot: bot.name,
                    reason: fmt.list(bot.reasons.map((reason) => skipReason(reason))),
                  })
                : t("people.skipped.line", {
                    bot: bot.name,
                    reason: fmt.list(bot.reasons.map((reason) => skipReason(reason))),
                  })))}
        </li>
      ))}
    </ul>
  );
}

/** `shareBlockers` words (server/invite-reach.mts), in the person's words. */
const SKIP_REASONS: Record<string, MessageKey> = {
  codex: "people.skipped.reason.codex",
  windows: "people.skipped.reason.windows",
  macos: "people.skipped.reason.macos",
  "not-isolated": "people.skipped.reason.not-isolated",
  adopted: "people.skipped.reason.adopted",
  remote: "people.skipped.reason.remote",
  "not-checked": "people.skipped.reason.not-checked",
  "stricter-level": "people.skipped.reason.stricter-level",
  "person-limit": "teamUsage.skipped.person-limit",
  "room-limit": "teamUsage.skipped.room-limit",
  "org-limit": "teamUsage.skipped.org-limit",
};
const skipReason = (reason: string) => t(SKIP_REASONS[reason] ?? "people.skipped.reason.other");

/** T3's word for what a request asks. */
const WHAT: Record<string, MessageKey> = {
  command: "people.request.what.command",
  "file-change": "people.request.what.file-change",
  "file-read": "people.request.what.file-read",
  permission: "people.request.what.permission",
  "mcp-elicitation": "people.request.what.mcp-elicitation",
  user_input: "people.request.what.user_input",
};
const whatOf = (request: RoomRequestView) =>
  t(WHAT[request.what] ?? "people.request.what.other", { bot: request.botName });

const timeOf = (at: string) => {
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? "" : fmt.date(date, "time");
};

/** "Bruno approved at 14:02", "Ana answered at 14:05". */
function answeredLine(request: RoomRequestView, answered: RequestAnswer) {
  const name = answered.by.name || t("people.approval.anAdmin");
  const time = timeOf(answered.at);
  if (request.kind === "question") return t("people.request.answered", { name, time });
  return t(answered.decision === "decline" ? "people.approval.declined" : "people.approval.approved", { name, time });
}

/**
 * A request, as the gateway says the one looking may act on it: buttons for whoever may answer (an approval's Approve and
 * Deny, a question's Dismiss), "only the admins approve" and who was told for a member, a receipt once answered. When someone
 * else was first (`409 already-answered`), the card says who.
 */
export function Request({
  card,
  owner,
  onAnswered,
  scope = "room",
}: {
  card: RequestCard;
  owner: string | null;
  onAnswered: () => void;
  /** `private`: a private chat's request: the admins were told, and see only it, never the conversation. */
  scope?: "room" | "private";
}) {
  const request = card.request;
  const [busy, setBusy] = useState<AnswerAction | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [first, setFirst] = useState<RequestAnswer | null>(null);
  const answered = first ?? request.answered;

  if (card.kind === "receipt" || answered)
    return (
      <div
        className="people-approval"
        data-state={answered?.decision === "decline" ? "declined" : "approved"}
        role="status"
        data-testid="request-receipt"
      >
        <ShieldCheckIcon size={16} aria-hidden="true" />
        <span>
          <b>{answered ? answeredLine(request, answered) : t("people.request.done")}</b>
          <i>{whatOf(request)}</i>
        </span>
      </div>
    );

  const act = async (action: AnswerAction, answers?: QuestionAnswers) => {
    if (busy) return;
    setBusy(action);
    setFailed(null);
    const outcome = await answerRequest(request, action, answers);
    setBusy(null);
    if (outcome.ok) {
      if (outcome.answered) setFirst(outcome.answered);
      onAnswered();
      return;
    }
    if (outcome.code === "already-answered" && outcome.answered) {
      setFirst(outcome.answered);
      onAnswered();
      return;
    }
    if (outcome.code === "gone") {
      onAnswered();
      return;
    }
    setFailed(t(outcome.code === "t3-failed" ? "people.request.failed.t3" : "people.request.failed.other"));
  };

  const question = request.kind === "question";
  const asked = question && card.kind === "answer" ? (request.questions ?? []) : [];
  return (
    <div
      className="people-approval"
      data-state="open"
      data-asked={card.kind === "answer" ? "you" : "admins"}
      role="group"
      aria-label={whatOf(request)}
      data-testid="approval-card"
    >
      <ShieldCheckIcon size={16} aria-hidden="true" />
      <span>
        <b>
          {card.kind === "answer"
            ? question
              ? t("people.request.questionTitle")
              : t("people.approval.adminsTitle")
            : question
              ? t("people.request.questionWaits")
              : t("people.approval.membersTitle")}
        </b>
        <i>{whatOf(request)}</i>
        {request.askedBy && <i>{t("people.request.askedBy", { name: request.askedBy.name })}</i>}
        {card.kind === "told" && scope === "private" && <i>{t("private.approval.told")}</i>}
        {card.kind === "told" && scope === "room" && (
          <i>{owner ? t("people.approval.told", { owner }) : t("people.approval.toldNoOwner")}</i>
        )}
        {card.kind === "answer" && question && <i>{t("people.request.questionHint")}</i>}
        {asked.length > 0 && (
          <QuestionForm questions={asked} busy={busy !== null} onSend={(answers) => act("answer", answers)} />
        )}
        {failed && (
          <i role="alert" className="text-danger">
            {failed}
          </i>
        )}
        {card.kind === "answer" && (
          <span className="mt-2 flex gap-2">
            {question ? (
              <Pill variant="soft" loading={busy === "dismiss"} disabled={busy !== null} onClick={() => act("dismiss")}>
                {t("people.request.dismiss")}
              </Pill>
            ) : (
              <>
                <Pill loading={busy === "approve"} disabled={busy !== null} onClick={() => act("approve")}>
                  {t("people.request.approve")}
                </Pill>
                <Pill variant="soft" loading={busy === "deny"} disabled={busy !== null} onClick={() => act("deny")}>
                  {t("people.request.deny")}
                </Pill>
              </>
            )}
          </span>
        )}
      </span>
    </div>
  );
}

/**
 * A bot's question, answered here: its words as plain text (they are the bot's), one choice or several per question, and typed words
 * where the question allows. The answers go by the question's ids; the gateway checks them against the question it holds.
 */
function QuestionForm({
  questions,
  busy,
  onSend,
}: {
  questions: RoomQuestionView[];
  busy: boolean;
  onSend: (answers: QuestionAnswers) => void;
}) {
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [typed, setTyped] = useState<Record<string, string>>({});
  const answerOf = (question: RoomQuestionView): string | string[] | null => {
    const chosen = picked[question.id] ?? [];
    const words = (typed[question.id] ?? "").trim();
    if (question.multiSelect) {
      const list = [...chosen, ...(words ? [words] : [])];
      return list.length ? list : null;
    }
    return words || chosen[0] || null;
  };
  const ready = questions.every((question) => answerOf(question) !== null);
  const choose = (question: RoomQuestionView, value: string) => {
    setPicked((now) => {
      const had = now[question.id] ?? [];
      if (!question.multiSelect) return { ...now, [question.id]: [value] };
      return { ...now, [question.id]: had.includes(value) ? had.filter((one) => one !== value) : [...had, value] };
    });
    if (!question.multiSelect) setTyped((now) => ({ ...now, [question.id]: "" }));
  };
  const send = () => {
    if (!ready || busy) return;
    onSend(Object.fromEntries(questions.map((question) => [question.id, answerOf(question)!])));
  };
  return (
    <span className="people-question" data-testid="question-form">
      {questions.map((question) => (
        <fieldset key={question.id} className="people-question-one" disabled={busy}>
          {question.header && <legend>{question.header}</legend>}
          <span className="people-question-text">{question.question}</span>
          {question.multiSelect && <i>{t("people.question.several")}</i>}
          <div className="rich-options question-options" data-checklist={question.multiSelect || undefined}>
            {question.options.map((option, index) => {
              const value = option.value ?? option.label;
              return (
                <OptionRow
                  key={value}
                  className="question-option"
                  lead={String.fromCharCode(65 + index)}
                  checkbox={question.multiSelect}
                  title={option.label}
                  description={option.description}
                  selected={(picked[question.id] ?? []).includes(value)}
                  disabled={busy}
                  onClick={() => choose(question, value)}
                />
              );
            })}
          </div>
          {question.allowCustomAnswer && (
            <input
              type="text"
              className="people-question-custom"
              aria-label={t("people.question.custom")}
              placeholder={t("people.question.custom")}
              maxLength={4000}
              value={typed[question.id] ?? ""}
              onChange={(event) => {
                setTyped((now) => ({ ...now, [question.id]: event.target.value }));
                if (!question.multiSelect) setPicked((now) => ({ ...now, [question.id]: [] }));
              }}
            />
          )}
        </fieldset>
      ))}
      <Pill disabled={!ready || busy} loading={busy} onClick={send}>
        {t("people.question.send")}
      </Pill>
    </span>
  );
}

/** What a limit told each room it stopped a message, kept while the page is open: the composer shows it again on a return to the room. */
const limitHits = new Map<string, LimitHit>();

/** One file on its way to a message: the name, how much has gone, and the room's own file once it is there. */
type Pending = { key: string; name: string; progress: number; file: RoomFileView | null };
let pendingKey = 0;

/** The place to write: a sentence of its own, @ to call a bot, Enter to send, a paperclip for files. What was half written is kept for the room. */
function Composer({ roomId, name }: { roomId: string; name: string }) {
  const [text, setText] = useState(() => readRoomDraft(roomId).text);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [files, setFilesState] = useState<Pending[]>([]);
  // The list as it is now, not as this render saw it: a file picked while others upload counts them all against the cap.
  const filesNow = useRef<Pending[]>([]);
  const setFiles = (change: (was: Pending[]) => Pending[]) => {
    filesNow.current = change(filesNow.current);
    setFilesState(filesNow.current);
  };
  /** The uploads under way, by row: the X stops one, leaving the room stops them all. */
  const uploads = useRef(new Map<string, AbortController>());
  useEffect(() => {
    const running = uploads.current;
    return () => {
      for (const upload of running.values()) upload.abort();
      running.clear();
    };
  }, []);
  const [problems, setProblems] = useState<{ key: number; text: string }[]>([]);
  const [hit, setHit] = useState<LimitHit | null>(() => {
    const kept = limitHits.get(roomId);
    return kept && hitHolds(kept) ? kept : null;
  });
  const field = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const offline = useApp((state) => state.offline);
  useEffect(() => {
    saveRoomDraft(roomId, { text, attachments: [], uploading: [] });
  }, [roomId, text]);
  useEffect(() => () => flushRoomDraft(roomId), [roomId]);
  useLayoutEffect(() => {
    fitField(field.current, 180);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies, react-hooks/exhaustive-deps -- measured again whenever the words change
  }, [text]);

  const ready = files.flatMap((item) => (item.file ? [item.file] : []));
  const sending = files.some((item) => !item.file);
  const stopped = hit !== null && hitHolds(hit);

  const problem = (words: string) => setProblems((was) => [...was, { key: ++pendingKey, text: words }].slice(-4));

  /** One file after the other: the gateway takes two a person at a time, and each says how far it is. */
  const addFiles = async (chosen: FileList | File[]) => {
    setProblems([]);
    for (const file of Array.from(chosen)) {
      const key = String(++pendingKey);
      if (filesNow.current.length + 1 > 10) {
        problem(t(attachWords("too-many"), { name: file.name }));
        continue;
      }
      const refused = precheck(file);
      if (refused) {
        problem(t(attachWords(refused), { name: file.name }));
        continue;
      }
      setFiles((was) => [...was, { key, name: file.name, progress: 0, file: null }]);
      const upload = new AbortController();
      uploads.current.set(key, upload);
      try {
        const uploaded = await uploadRoomFile(
          roomId,
          file,
          (progress) => setFiles((was) => was.map((item) => (item.key === key ? { ...item, progress } : item))),
          upload.signal,
        );
        setFiles((was) => was.map((item) => (item.key === key ? { ...item, progress: 1, file: uploaded } : item)));
      } catch (cause) {
        setFiles((was) => was.filter((item) => item.key !== key));
        // Stopped with its X, or the room was left: nothing to tell.
        if (!upload.signal.aborted)
          problem(t(attachWords(cause instanceof AttachError ? cause.code : "other"), { name: file.name }));
      } finally {
        uploads.current.delete(key);
      }
    }
  };

  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    const words = text.trim();
    if ((!words && ready.length === 0) || busy || sending || stopped) return;
    setBusy(true);
    setError(null);
    try {
      await sendRoomMessage(roomId, words, [], null, attachmentsOf(ready) as Attachment[]);
      setText("");
      setFiles(() => []);
      setProblems([]);
      limitHits.delete(roomId);
      clearRoomDraft(roomId);
    } catch (cause) {
      // (stage 3) A limit stopped it (429 `spend-limit`): what they wrote and attached stays, and the room says whose limit it is.
      const stoppedBy = limitHitOf(cause);
      if (stoppedBy) {
        limitHits.set(roomId, stoppedBy);
        setHit(stoppedBy);
      } else setError(cause instanceof Error && cause.message ? cause.message : t("people.room.sendFailed"));
    } finally {
      setBusy(false);
    }
  };
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void send();
  };
  return (
    <form className="people-composer" onSubmit={send} data-limit={stopped ? hit.reason : undefined}>
      {stopped && (
        <div className="team-hit" role="alert" data-testid="limit-hit">
          <b>{t(HIT_WORDS[hit.reason].title)}</b>
          <i>{t(HIT_WORDS[hit.reason].text, { date: hit.resetsAt ? resetDay(hit.resetsAt, hit.zone) : "—" })}</i>
          <i>{t("teamUsage.room.draft")}</i>
          <Pill
            variant="soft"
            onClick={() => {
              limitHits.delete(roomId);
              setHit(null);
            }}
          >
            {t("words.tryAgain")}
          </Pill>
        </div>
      )}
      {error && (
        <p className="people-composer-error" role="alert">
          {error}
        </p>
      )}
      {problems.length > 0 && (
        <ul className="people-attach-problems" role="alert" data-testid="attach-problems">
          {problems.map((one) => (
            <li key={one.key}>{one.text}</li>
          ))}
        </ul>
      )}
      {files.length > 0 && (
        <ul className="people-attach-list" data-testid="attach-list">
          {files.map((item) => (
            <li key={item.key} data-state={item.file ? "ready" : "sending"}>
              <span className="people-attach-name" title={item.name}>
                {item.file ? item.name : t("people.attach.sending", { name: item.name })}
              </span>
              {!item.file && (
                <span
                  className="kf-meter people-attach-meter"
                  role="meter"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(item.progress * 100)}
                  aria-label={item.name}
                >
                  <span style={{ ["--value" as string]: Math.max(2, Math.round(item.progress * 100)) }} />
                </span>
              )}
              {!item.file && (
                <span className="people-attach-pct tabular">
                  {t("people.attach.percent", { percent: Math.round(item.progress * 100) })}
                </span>
              )}
              <button
                type="button"
                className="people-attach-x"
                aria-label={t("people.attach.remove", { name: item.name })}
                onClick={() => {
                  // A file still on its way stops here. One already there stays the room's, unnamed: no message will claim it.
                  uploads.current.get(item.key)?.abort();
                  setFiles((was) => was.filter((one) => one.key !== item.key));
                }}
              >
                <XIcon size={12} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="people-composer-box">
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          data-testid="attach-input"
          onChange={(event) => {
            const chosen = event.target.files ? Array.from(event.target.files) : [];
            event.target.value = "";
            if (chosen.length) void addFiles(chosen);
          }}
        />
        <IconButton
          type="button"
          className="people-composer-attach"
          aria-label={t("people.attach")}
          title={t("people.attach")}
          disabled={busy || stopped}
          onClick={() => picker.current?.click()}
        >
          <PaperclipIcon size={17} />
        </IconButton>
        <textarea
          ref={field}
          rows={1}
          value={text}
          disabled={busy}
          aria-label={t("people.room.composer", { room: name })}
          placeholder={t("people.room.composer", { room: name })}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKey}
          onBlur={() => flushRoomDraft(roomId)}
        />
        <IconButton
          type="button"
          className="people-composer-at"
          aria-label={t("people.room.mention")}
          title={t("people.room.mention")}
          onClick={() => {
            const box = field.current;
            const at = box?.selectionStart ?? text.length;
            setText(`${text.slice(0, at)}${at > 0 && !/\s$/.test(text.slice(0, at)) ? " " : ""}@${text.slice(at)}`);
            box?.focus();
          }}
        >
          <AtSignIcon size={17} />
        </IconButton>
        <button
          type="submit"
          className="people-send"
          disabled={(!text.trim() && ready.length === 0) || busy || sending || offline || stopped}
          aria-label={t("words.send")}
          title={t("words.send")}
        >
          {busy ? <Spinner size={15} /> : <SendIcon size={16} aria-hidden="true" />}
        </button>
      </div>
    </form>
  );
}
