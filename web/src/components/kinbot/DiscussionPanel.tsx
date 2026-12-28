// a discussion's right panel: title, who is in it, how the user follows it, the message it started from, the
// replies, and a composer to reply in it. A resolved discussion says by whom and its composer becomes Reopen.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { clsx } from "clsx";
import {
  ArrowRightIcon,
  ArrowUpIcon,
  BellIcon,
  BellOffIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  SquareIcon,
  XIcon,
} from "../../icons";
import { Avatar } from "../Avatar";
import { ApprovalCard, MessageTime, QuestionCard, SecretCard } from "../Cards";
import { RoomBotLink } from "./RoomBotLink";
import { RichMarkdown } from "../RichMarkdown";
import { UserMessageText } from "../UserMessageText";
import { IconButton, Pill, Spinner } from "../ui";
import { loadRooms, toast, useApp } from "../../store";
import { stopRoom } from "../../lib/rooms";
import { botTextColor } from "../../lib/character";
import { closeDiscussionPanel } from "../../lib/kinbot/discussionPanel";
import { changeDiscussion } from "../../lib/kinbot/roomDiscussionsApi";
import { useDiscussion } from "../../lib/kinbot/useDiscussion";
import {
  FOLLOW_COPY,
  FOLLOW_LEVELS,
  discussionRow,
  discussionStatus,
  joinNames,
  resolvedHeadline,
  type FollowLevel,
} from "../../lib/kinbot/roomDiscussions";
import { mentionsInText } from "../../../../server/mention-rules.mts";
import type { MemberView, RoomTurn, RoomView } from "../../lib/rooms";
import { cutTurns, heldLine, workRows, type RoomLongWork } from "../../lib/kinbot/roomWork";
import { RoomCutCard, RoomWorkCard } from "./RoomLongWork";
import { fitField } from "./composer/ComposerShell";
import { MentionMarks } from "./composer/MentionMarks";
import { personNames } from "../../lib/kinbot/youMention";
import { FocusButton } from "./FocusButton";
import { KeyMark, YouMark } from "./DiscussionParts";
import { RoomReplyFiles } from "./RoomReplyFiles";
import { t } from "../../lib/i18n";

/** The discussion's room is named `<channel> › <title>`; when the channel list has not arrived, the title is what is after it. */
const titleOf = (name: string) => name.split(" › ").slice(1).join(" › ") || name;

export function DiscussionPanel({
  channel,
  discussionId,
  leaving = false,
}: {
  channel: Pick<RoomView, "id" | "name">;
  discussionId: string;
  /** The panel is on its way out (the room closed it): it slides away and ignores the pointer. */
  leaving?: boolean;
}) {
  const summary = useApp((s) => s.rooms[channel.id]?.discussions?.find((entry) => entry.id === discussionId));
  const offline = useApp((s) => s.offline);
  const version = summary
    ? [
        summary.replies,
        summary.running,
        summary.lastActivityAt,
        summary.state.state,
        summary.follow,
        ...(summary.work ?? []).map((work) => work.id),
      ].join("|")
    : "";
  const { load, room, lines, passed, cards, send, retry } = useDiscussion(discussionId, version);
  const title = summary?.title ?? (room ? titleOf(room.name) : t("words.discussion"));
  const members: MemberView[] = room?.members ?? [];
  const nameOf = (slug: string) => members.find((member) => member.slug === slug)?.name ?? slug;
  const userName = useApp((s) => s.settings?.userName ?? "");
  const resolved = summary?.state.state === "resolved" ? summary.state : null;
  const threads = useApp((s) => s.threads);
  const stands = summary && discussionRow(summary, threads);
  // Who waits or works, while somebody does; else who is in it. A command left running has its card below.
  const busy = stands && stands.group !== "stopped" && (stands.waiting || stands.working.length > 0 || summary.running);
  const status = busy ? discussionStatus(stands, nameOf) : joinNames(members.map((m) => m.name));
  const [changing, setChanging] = useState(false);

  const change = async (what: Parameters<typeof changeDiscussion>[2]) => {
    if (changing) return;
    setChanging(true);
    try {
      await changeDiscussion(channel.id, discussionId, what);
      await loadRooms().catch(() => {});
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : t("discussion.changeFailed"));
    } finally {
      setChanging(false);
    }
  };

  const timeline = useMemo(() => {
    type Row =
      | { kind: "user"; id: string; at: string; text: string; fromKey?: string }
      | { kind: "reply"; id: string; at: string; line: (typeof lines)[number] }
      | { kind: "card"; id: string; at: string; card: (typeof cards)[number] }
      | { kind: "note"; id: string; at: string; text: string; quiet?: true }
      | { kind: "work"; id: string; at: string; work: RoomLongWork }
      | { kind: "cut"; id: string; at: string; turn: RoomTurn }
      | { kind: "handoff"; id: string; at: string; pass: (typeof passed)[number] };
    const rows: Row[] = [
      ...(room?.turns ?? [])
        .slice(1)
        .filter((turn) => !turn.woke)
        .map((turn) => ({
          kind: "user" as const,
          id: `turn:${turn.id}`,
          at: turn.at,
          text: turn.text,
          fromKey: turn.fromKey,
        })),
      ...workRows(room?.turns ?? []).over.map((work) => ({
        kind: "work" as const,
        id: `work:${work.id}`,
        at: work.endedAt!,
        work,
      })),
      ...cutTurns(room?.turns ?? []).map((turn) => ({
        kind: "cut" as const,
        id: `cut:${turn.id}`,
        at: turn.cut!.at,
        turn,
      })),
      ...lines
        .filter((line) => !line.pass)
        .map((line) => ({ kind: "reply" as const, id: `reply:${line.id}`, at: line.at, line })),
      // After the replies: at the same moment, it goes under the one that said it.
      ...passed.map((pass) => ({ kind: "handoff" as const, id: pass.id, at: pass.at, pass })),
      ...cards.map((card) => ({ kind: "card" as const, id: card.id, at: card.at, card })),
      ...(room?.turns ?? []).flatMap((turn) =>
        turn.runs
          .filter((run) => run.status === "failed")
          .map((run) => ({
            kind: "note" as const,
            id: `failed:${turn.id}:${run.slug}`,
            at: run.at ?? turn.at,
            text: t("discussion.couldnt", {
              name: room?.members.find((member) => member.slug === run.slug)?.name ?? run.slug,
            }),
          })),
      ),
      ...(room?.turns ?? []).flatMap((turn) =>
        (turn.skipped ?? []).flatMap((one) => {
          const text = heldLine(one, (slug) => room?.members.find((member) => member.slug === slug)?.name ?? slug);
          return text
            ? [{ kind: "note" as const, id: `held:${turn.id}:${one.slug}`, at: turn.at, text, quiet: true }]
            : [];
        }),
      ),
    ];
    return rows.toSorted((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0));
  }, [room, lines, passed, cards]);

  const going = useMemo(() => workRows(room?.turns ?? []).going, [room?.turns]);
  const notices = room?.settings.notifications === true && summary?.follow !== "muted";
  const root = room?.turns[0];
  const scroller = useRef<HTMLDivElement>(null);
  const rowCount = timeline.length + going.length;
  useEffect(() => {
    const element = scroller.current;
    if (element && rowCount >= 0) element.scrollTop = element.scrollHeight; // a new row keeps the end in view
  }, [rowCount]);

  return (
    <aside
      data-discussion-panel={discussionId}
      data-leaving={leaving ? "" : undefined}
      aria-label={t("discussion.label", { title })}
      className="kin-disc-panel"
    >
      <header className="kin-disc-head">
        <IconButton onClick={closeDiscussionPanel} aria-label={t("discussion.close")} className="kin-disc-back size-7">
          <ChevronLeftIcon size={22} />
        </IconButton>
        <div className="flex min-w-0 flex-1 flex-col gap-px">
          <h2 className="kin-disc-title">{title}</h2>
          <p className="kin-disc-about">{[`#${channel.name}`, status].filter(Boolean).join(" · ")}</p>
        </div>
        {summary && (
          <FollowMenu follow={summary.follow} disabled={changing} onChange={(follow) => void change({ follow })} />
        )}
        {summary && !resolved && (
          <IconButton
            onClick={() => void change({ state: "resolved" })}
            disabled={changing}
            title={t("discussion.resolve")}
            aria-label={t("discussion.resolve")}
            className="size-7"
          >
            <CheckIcon size={15} />
          </IconButton>
        )}
        <FocusButton className="kin-disc-focus" />
        <IconButton
          onClick={closeDiscussionPanel}
          title={t("words.close")}
          aria-label={t("discussion.close")}
          className="kin-disc-x size-7"
        >
          <XIcon size={15} />
        </IconButton>
      </header>

      {load.status === "gone" ? (
        <Centered title={t("discussion.gone")} body={t("roomView.goneHint")} />
      ) : !room ? (
        load.status === "error" ? (
          <Centered
            title={t("discussion.loadFailed")}
            body={offline ? t("discussion.offlineLoad") : t("roomView.tryMoment")}
            action={
              <Pill variant="soft" onClick={retry}>
                {t("words.tryAgain")}
              </Pill>
            }
          />
        ) : (
          <div className="grid min-h-0 flex-1 place-items-center">
            <Spinner size={18} />
          </div>
        )
      ) : (
        <>
          {resolved && summary && (
            <div
              data-resolved-bar=""
              className="kf-card mx-4 mb-1 flex items-center gap-2.5 !rounded-2xl px-3.5 py-3"
              data-tone="success"
            >
              <div className="flex min-w-0 flex-1 flex-col gap-px">
                <p className="text-[12.5px] font-semibold text-[var(--success-text)]">
                  {resolvedHeadline(resolved, nameOf)}
                </p>
                <p className="text-[12px] text-muted">{resolved.summary}</p>
              </div>
              <Pill
                variant="ghost"
                disabled={changing}
                onClick={() => void change({ state: "active" })}
                className="!h-8"
              >
                {t("words.reopen")}
              </Pill>
            </div>
          )}
          {load.status === "error" && (
            <p role="status" className="mx-4 mb-1 text-[12px] text-muted">
              {offline ? t("discussion.offlineShowing") : t("discussion.refreshFailed")}
            </p>
          )}
          <div
            ref={scroller}
            data-keep-place=""
            className="kf-fade scroll-thin flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-4 py-3.5"
          >
            {root && (
              <div data-origin-quote="" className="kf-inset flex items-start gap-2 !py-2.5">
                {root.fromKey ? <KeyMark size={18} /> : <YouMark size={18} />}
                <p className="min-w-0 flex-1 text-[12.5px] leading-[18px] text-[var(--text-subtle)] line-clamp-3 break-words">
                  {root.text}
                </p>
              </div>
            )}
            {timeline.map((row) =>
              row.kind === "user" ? (
                <div
                  key={row.id}
                  className="kin-said flex items-start gap-2.5"
                  data-yours={row.fromKey ? undefined : ""}
                >
                  {row.fromKey ? <KeyMark /> : <YouMark />}
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex items-baseline gap-1.5">
                      <span className="text-[12.5px] font-semibold">
                        {row.fromKey ? t("roomMessage.fromKey", { name: row.fromKey }) : t("words.you")}
                      </span>
                      <span className="text-[10.5px] text-muted">
                        <MessageTime at={row.at} />
                      </span>
                    </div>
                    <p className="kin-said-words text-[13px] leading-[19px] break-words whitespace-pre-wrap">
                      <UserMessageText text={row.text} marked />
                    </p>
                  </div>
                </div>
              ) : row.kind === "work" ? (
                <div key={row.id} className="kin-work-place">
                  <RoomWorkCard roomId={discussionId} work={row.work} name={nameOf(row.work.slug)} notices={notices} />
                </div>
              ) : row.kind === "cut" ? (
                <div key={row.id} className="kin-work-place">
                  <RoomCutCard roomId={discussionId} turn={row.turn} nameOf={nameOf} />
                </div>
              ) : row.kind === "note" ? (
                <p
                  key={row.id}
                  role="status"
                  className={clsx("text-[12px]", row.quiet ? "text-muted" : "text-[var(--danger-text)]")}
                >
                  {row.text}
                </p>
              ) : row.kind === "handoff" ? (
                <p key={row.id} className="kin-handoff" data-handoff={row.pass.to.slug}>
                  {[row.pass.from, row.pass.to].map((bot, index) => (
                    <span key={bot.slug} aria-hidden="true" className="contents">
                      {index > 0 && <ArrowRightIcon size={13} />}
                      <Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={20} />
                    </span>
                  ))}
                  <span className="min-w-0">
                    {t("discussion.handoff", { from: row.pass.from.name, to: row.pass.to.name })}
                  </span>
                </p>
              ) : row.kind === "card" ? (
                <div key={row.id} id={`disc-card:${row.id}`} className="kin-said flex items-start gap-2.5">
                  <Avatar
                    shape={row.card.member.shape}
                    color={row.card.member.color}
                    picture={row.card.member.avatarImage}
                    size={24}
                  />
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <span
                      className="font-display text-[12.5px] font-semibold"
                      style={{ color: botTextColor(row.card.member.color) }}
                    >
                      {row.card.member.name}{" "}
                      <span className="font-sans text-[10.5px] font-normal text-muted">{t("discussion.needsYou")}</span>
                    </span>
                    {row.card.entry.kind === "approval" ? (
                      <ApprovalCard entry={row.card.entry} threadId={row.card.threadId} />
                    ) : row.card.entry.kind === "question" ? (
                      <QuestionCard entry={row.card.entry} threadId={row.card.threadId} />
                    ) : (
                      <SecretCard entry={row.card.entry} threadId={row.card.threadId} />
                    )}
                  </div>
                </div>
              ) : (
                <div key={row.id} className="kin-said flex items-start gap-2.5">
                  <Avatar
                    shape={row.line.member.shape}
                    color={row.line.member.color}
                    picture={row.line.member.avatarImage}
                    size={24}
                  />
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex items-baseline gap-1.5">
                      <span
                        className="font-display text-[12.5px] font-semibold"
                        style={{ color: botTextColor(row.line.member.color) }}
                      >
                        {row.line.member.name}
                      </span>
                      <span className="text-[10.5px] text-muted">
                        <MessageTime at={row.line.at} />
                      </span>
                    </div>
                    <div data-message-body="markdown" className="md text-[13px] leading-[19px] break-words">
                      <RichMarkdown
                        bots={[...members, ...personNames(room?.turns ?? [], row.line.runId, userName)]}
                        components={{ a: RoomBotLink }}
                      >
                        {row.line.text}
                      </RichMarkdown>
                    </div>
                    <RoomReplyFiles room={room} text={row.line.text} color={row.line.member.color} />
                  </div>
                </div>
              ),
            )}
            {going.map((work) => (
              <div key={`work:${work.id}`} className="kin-work-place">
                <RoomWorkCard roomId={discussionId} work={work} name={nameOf(work.slug)} notices={notices} />
              </div>
            ))}
          </div>
          {resolved ? (
            <div className="shrink-0 p-3">
              <button
                type="button"
                disabled={changing}
                onClick={() => void change({ state: "active" })}
                className="kf-btn !h-11 w-full"
                data-pill="soft"
              >
                {t("discussion.reopenReply")}
              </button>
            </div>
          ) : (
            <Reply
              members={members}
              running={
                (summary?.running ?? false) || going.length > 0 || room.turns.some((turn) => turn.status === "running")
              }
              onSend={send}
              roomId={discussionId}
            />
          )}
        </>
      )}
    </aside>
  );
}

function Centered({ title, body, action }: { title: string; body: string; action?: React.ReactNode }) {
  return (
    <div className="grid min-h-0 flex-1 place-items-center px-6 text-center" role="status">
      <div className="flex max-w-[280px] flex-col items-center gap-1">
        <h3 className="text-[16px] font-medium">{title}</h3>
        <p className="text-[13.5px] text-muted">{body}</p>
        {action && <div className="mt-2">{action}</div>}
      </div>
    </div>
  );
}

function FollowMenu({
  follow,
  onChange,
  disabled,
}: {
  follow: FollowLevel;
  onChange: (level: FollowLevel) => void;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: Event) => {
      if (!host.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  const Icon = follow === "muted" ? BellOffIcon : BellIcon;
  return (
    <div ref={host} className="relative shrink-0">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${t("discussion.follow")}: ${FOLLOW_COPY[follow].label}`}
        disabled={disabled}
        onClick={() => setOpen((value) => !value)}
        className="kin-fact hover:!text-fg"
      >
        <Icon size={12} aria-hidden="true" />
        <span className="kin-follow-word">{FOLLOW_COPY[follow].label}</span>
        <ChevronDownIcon size={12} aria-hidden="true" />
      </button>
      {open && (
        <div
          role="menu"
          aria-label={t("discussion.follow")}
          className="pop-in absolute top-full right-0 z-30 mt-1 w-[240px] rounded-xl border border-line bg-elevated p-1.5 shadow-[var(--shadow-pop)]"
        >
          {FOLLOW_LEVELS.map((level) => (
            <button
              key={level}
              type="button"
              role="menuitemradio"
              aria-checked={level === follow}
              onClick={() => {
                setOpen(false);
                if (level !== follow) onChange(level);
              }}
              className={clsx(
                "flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-hover",
                level === follow && "bg-hover",
              )}
            >
              <span className="flex min-w-0 flex-1 flex-col gap-px">
                <span className="text-[13px] font-medium">{FOLLOW_COPY[level].label}</span>
                <span className="text-[11.5px] text-muted">{FOLLOW_COPY[level].detail}</span>
              </span>
              {level === follow && <CheckIcon size={14} className="mt-0.5 shrink-0" aria-hidden="true" />}
            </button>
          ))}
          <p className="px-2.5 pt-1.5 pb-1 text-[11.5px] text-muted">{t("discussion.breakThrough")}</p>
        </div>
      )}
    </div>
  );
}

/** How tall a reply grows before it scrolls. */
const REPLY_MAX = 160;
function Reply({
  members,
  running,
  onSend,
  roomId,
}: {
  members: MemberView[];
  running: boolean;
  onSend: (text: string, mentions: string[]) => Promise<void>;
  roomId: string;
}) {
  const offline = useApp((s) => s.offline);
  const [text, setText] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    fitField(field.current, REPLY_MAX);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the field grows with what is written
  }, [text]);
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState("");
  const submit = async () => {
    const trimmed = text.trim();
    if (!trimmed || sending || offline) return;
    const names = members.map((member) => member.name);
    const mentions = [
      ...new Set(
        mentionsInText(trimmed, names, "anywhere").flatMap((name) => {
          const member = members.find((candidate) => candidate.name.toLowerCase() === name.toLowerCase());
          return member ? [member.slug] : [];
        }),
      ),
    ];
    setSending(true);
    setError("");
    try {
      await onSend(trimmed, mentions);
      setText("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("roomView.sendFailed"));
    } finally {
      setSending(false);
    }
  };
  const halt = async () => {
    setStopping(true);
    try {
      await stopRoom(roomId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("discussion.stopFailed"));
    } finally {
      setStopping(false);
    }
  };
  return (
    <div className="shrink-0 p-3">
      {error && (
        <p role="alert" className="px-1 pb-1 text-[12.5px] text-danger">
          {error}
        </p>
      )}
      {offline && <p className="px-1 pb-1 text-[11.5px] text-muted">{t("discussion.offlineReply")}</p>}
      <div className="composer-shell kin-disc-reply">
        <div className="kin-disc-field">
          <textarea
            ref={field}
            value={text}
            rows={1}
            placeholder={t("discussion.replyIn")}
            aria-label={t("discussion.replyIn")}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void submit();
              }
            }}
            className="scroll-thin placeholder:text-faint"
          />
          <MentionMarks text={text} who={members} />
        </div>
        {running && (
          <IconButton
            onClick={() => void halt()}
            disabled={stopping}
            className="kin-send"
            title={t("words.stop")}
            aria-label={t("discussion.stop")}
          >
            {stopping ? <Spinner /> : <SquareIcon size={12} className="kin-icon-solid" />}
          </IconButton>
        )}
        {/* While they work and nothing is written, Stop has the place: the hint needs the line. */}
        {(!running || !!text.trim()) && (
          <IconButton
            onClick={() => void submit()}
            disabled={offline || sending || !text.trim()}
            className="kin-send"
            title={t("words.send")}
            aria-label={t("discussion.sendReply")}
          >
            {sending ? <Spinner /> : <ArrowUpIcon size={16} />}
          </IconButton>
        )}
      </div>
    </div>
  );
}
