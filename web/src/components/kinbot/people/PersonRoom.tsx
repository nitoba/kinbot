// A room, for someone invited (boards "45 · Membro · Sala" and "45 · Visitante · Sala"): the channel with a name on every message,
// what the bots answered when the gateway sends it, the approvals as their role sees them (a Member is told only the admins
// answer, and who was told; a Visitor doesn't see an open one), and a composer that is a sentence for a Visitor. Nothing here
// asks T3: the room's turns come from the gateway, which keeps a person off the bots' own conversations.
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
import { AtSignIcon, ChevronLeftIcon, EyeIcon, HashIcon, SendIcon, ShieldCheckIcon } from "../../../icons";
import { Avatar } from "../../Avatar";
import { DateSep, MessageTime } from "../../Cards";
import { RichMarkdown } from "../../RichMarkdown";
import { IconButton, Spinner } from "../../ui";
import { fmt, t } from "../../../lib/i18n";
import { startsDay, useLocalCalendar } from "../../../lib/messageTime";
import { clearRoomDraft, readRoomDraft, writeRoomDraft } from "../../../lib/roomDrafts";
import { mayWrite } from "../../../lib/kinbot/people/model";
import { useMembership, useMyRole } from "../../../lib/kinbot/people/personStore";
import { approvalsFor, type ApprovalView } from "../../../lib/kinbot/people/roomFeed";
import { newSinceIndex } from "../../../lib/kinbot/roomUnread";
import type { MemberView, RoomTurn, RoomView } from "../../../lib/rooms";
import { ensureRoom, sendRoomMessage, useApp } from "../../../store";
import { Empty } from "../finish";
import { NewSinceDivider, RoomUserMessage } from "../RoomUserMessage";
import { useRoomVisit } from "../useRoomVisit";
import { FaceStack } from "../FaceStack";
import { PersonBadge } from "./PeopleParts";
import { NotFoundPage } from "./PersonPages";
import { RoomRemoved } from "./AccessNotices";
import { usePerson } from "../../../lib/kinbot/people/personStore";
import { refreshPerson } from "../../../store/personSlice";

type Row =
  | { kind: "user"; id: string; at: string; turn: RoomTurn }
  | { kind: "reply"; id: string; at: string; member: MemberView | null; name: string; text: string }
  | { kind: "answering"; id: string; at: string; members: MemberView[] }
  | { kind: "approval"; id: string; at: string; view: Exclude<ApprovalView, { kind: "hidden" }> };

/** The channel's rows: each message, what the members said back, who is answering now, and the approvals in time order. */
export function personRows(room: RoomView, role: Parameters<typeof approvalsFor>[1]): Row[] {
  const bySlug = new Map<string, MemberView>(
    [...room.members, ...(room.formerMembers ?? [])].map((member) => [member.slug, member]),
  );
  const rows: Row[] = [];
  for (const turn of room.turns) {
    rows.push({ kind: "user", id: `u:${turn.id}`, at: turn.at, turn });
    for (const [index, reply] of (turn.replies ?? []).entries()) {
      const member = bySlug.get(reply.slug) ?? null;
      rows.push({
        kind: "reply",
        id: `r:${turn.id}:${index}`,
        at: reply.at,
        member,
        name: reply.name ?? member?.name ?? reply.slug,
        text: reply.text,
      });
    }
    const waiting =
      turn.status === "running"
        ? turn.runs.filter((run) => !run.status).flatMap((run) => bySlug.get(run.slug) ?? [])
        : [];
    if (waiting.length) rows.push({ kind: "answering", id: `a:${turn.id}`, at: turn.at, members: waiting });
  }
  for (const view of approvalsFor(room, role)) {
    if (view.kind === "hidden") continue;
    rows.push({ kind: "approval", id: `p:${view.entry.id}`, at: view.entry.at, view });
  }
  return rows.toSorted((a, b) => a.at.localeCompare(b.at));
}

export function PersonRoom({ roomId, narrow, onBack }: { roomId: string; narrow: boolean; onBack?: () => void }) {
  useLocalCalendar();
  const room = useApp((state) => (state.roomView?.id === roomId ? state.roomView : null));
  const gone = useApp((state) => state.selectedRoom === roomId && state.roomGone);
  const failed = useApp((state) => (state.selectedRoom === roomId ? state.roomError : null));
  const removed = usePerson((state) => state.access?.kind === "room");
  const role = useMyRole();
  const membership = useMembership();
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

  const rows = useMemo(() => (room ? personRows(room, role) : []), [room, role]);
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

  const writer = mayWrite(role);
  const owner = membership?.owner?.name ?? null;
  const people = new Set(room.turns.flatMap((turn) => (turn.author ? [turn.author.id] : []))).size;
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
          <span className="truncate font-display font-semibold">{room.name}</span>
          <span className="text-[13px] text-muted">{t("channelHead.channel")}</span>
        </h1>
        <span className="people-room-faces" title={room.members.map((member) => member.name).join(", ")}>
          <FaceStack
            overlap={6}
            ring={1.5}
            faces={room.members.slice(0, 4).map((member) => ({
              key: member.slug,
              face: <Avatar shape={member.shape} color={member.color} picture={member.avatarImage} size={22} />,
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
              {row.kind === "answering" && <Answering members={row.members} />}
              {row.kind === "approval" && <Approval view={row.view} owner={owner} />}
            </Fragment>
          ))}
        </div>
      </div>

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

function Reply({ row }: { row: Extract<Row, { kind: "reply" }> }) {
  return (
    <div className="mt-3 flex items-start gap-2.5" data-room-author="bot">
      {row.member ? (
        <Avatar shape={row.member.shape} color={row.member.color} picture={row.member.avatarImage} size={32} />
      ) : (
        <PersonBadge name={row.name} color={null} size={32} />
      )}
      <div className="min-w-0 flex-1">
        <div className="mb-1 flex flex-wrap items-baseline gap-x-2">
          <span className="text-[13px] font-medium">{row.name}</span>
          <span className="text-[11px] text-faint">
            <MessageTime at={row.at} />
          </span>
        </div>
        <div className="kin-room-msg text-[14px] leading-[22px]">
          <RichMarkdown>{row.text}</RichMarkdown>
        </div>
      </div>
    </div>
  );
}

function Answering({ members }: { members: MemberView[] }) {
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

/** An approval, as the one looking may see it: only the admins answer, and everyone in the room reads the receipt. */
function Approval({ view, owner }: { view: Exclude<ApprovalView, { kind: "hidden" }>; owner: string | null }) {
  const entry = view.entry;
  const time = new Date(entry.at);
  if (view.kind === "receipt")
    return (
      <div className="people-approval" data-state={entry.state} role="status">
        <ShieldCheckIcon size={16} aria-hidden="true" />
        <span>
          <b>
            {t(entry.state === "declined" ? "people.approval.declined" : "people.approval.approved", {
              name: entry.by?.name ?? t("people.approval.anAdmin"),
              time: Number.isNaN(time.getTime()) ? "" : fmt.date(time, "time"),
            })}
          </b>
          <i>{entry.text}</i>
        </span>
      </div>
    );
  return (
    <div
      className="people-approval"
      data-state="open"
      data-asked={view.asked}
      role="status"
      data-testid="approval-card"
    >
      <ShieldCheckIcon size={16} aria-hidden="true" />
      <span>
        <b>{view.asked === "members" ? t("people.approval.membersTitle") : t("people.approval.adminsTitle")}</b>
        <i>
          {entry.botName ? `${entry.botName}: ` : ""}
          {entry.text}
        </i>
        <i>{owner ? t("people.approval.told", { owner }) : t("people.approval.toldNoOwner")}</i>
      </span>
    </div>
  );
}

/** The place to write: a sentence of its own, @ to call a bot, Enter to send. What was half written is kept for the room. */
function Composer({ roomId, name }: { roomId: string; name: string }) {
  const [text, setText] = useState(() => readRoomDraft(roomId).text);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const offline = useApp((state) => state.offline);
  useEffect(() => {
    writeRoomDraft(roomId, { text, attachments: [], uploading: [] });
  }, [roomId, text]);
  useLayoutEffect(() => {
    const box = field.current;
    if (!box) return;
    box.style.height = "auto";
    box.style.height = `${Math.min(box.scrollHeight, 180)}px`;
    // oxlint-disable-next-line react/exhaustive-effect-dependencies, react-hooks/exhaustive-deps -- measured again whenever the words change
  }, [text]);

  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    const words = text.trim();
    if (!words || busy) return;
    setBusy(true);
    setError(null);
    try {
      await sendRoomMessage(roomId, words, []);
      setText("");
      clearRoomDraft(roomId);
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : t("people.room.sendFailed"));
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
    <form className="people-composer" onSubmit={send}>
      {error && (
        <p className="people-composer-error" role="alert">
          {error}
        </p>
      )}
      <div className="people-composer-box">
        <textarea
          ref={field}
          rows={1}
          value={text}
          disabled={busy}
          aria-label={t("people.room.composer", { room: name })}
          placeholder={t("people.room.composer", { room: name })}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKey}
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
          disabled={!text.trim() || busy || offline}
          aria-label={t("words.send")}
          title={t("words.send")}
        >
          {busy ? <Spinner size={15} /> : <SendIcon size={16} aria-hidden="true" />}
        </button>
      </div>
    </form>
  );
}
