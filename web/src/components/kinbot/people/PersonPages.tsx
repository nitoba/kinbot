// The pages of someone invited that are not a room or Settings: Início (the welcome the first time, then their rooms),
// Needs you (only what is theirs), and "Not found", which is all a person is told about anything that isn't theirs.
import { clsx } from "clsx";
import { useEffect, useRef, useState } from "react";
import { ArrowLeftIcon } from "../../../icons";
import { GroupAvatar } from "../../Avatar";
import { fmt, t } from "../../../lib/i18n";
import { helloText } from "../../../lib/kinbot/account/accountModel";
import { markWelcomed, welcomed, permissionsOf } from "../../../lib/kinbot/people/model";
import { useMembership, usePerson } from "../../../lib/kinbot/people/personStore";
import { roomUnread } from "../../../lib/kinbot/roomUnread";
import { openHome, selectRoom, toast, useApp } from "../../../store";
import { Pill } from "../../ui";
import { Empty } from "../finish";
import { KinbotMark } from "../KinbotMark";
import type { RoomSummary } from "../../../lib/rooms";
import { homeUnread, loadHome, useHome, type NeedView } from "../../../lib/kinbot/people/roomRequests";
import { answerPrivateNeed } from "../../../lib/kinbot/people/privateChats";
import { commitDismissal } from "../../../lib/kinbot/people/needDismiss";
import { createUndoQueue, type UndoQueue } from "../../../lib/kinbot/people/undoQueue";
import { PersonBadge, roleName } from "./PeopleParts";

function Head({ title, narrow, onBack }: { title: string; narrow: boolean; onBack?: () => void }) {
  if (!narrow) return null;
  return (
    <header className="flex h-[52px] shrink-0 items-center gap-1 border-b border-line px-2">
      <button
        type="button"
        aria-label={t("home.back")}
        onClick={onBack}
        className="grid size-11 place-items-center rounded-full text-muted hover:bg-hover"
      >
        <ArrowLeftIcon size={20} aria-hidden="true" />
      </button>
      <h1 className="text-[17px] font-medium">{title}</h1>
    </header>
  );
}

/** Anything that is not the person's: a bot, the vault, an organization's settings, a room they weren't given. The same words as for nothing. */
export function NotFoundPage({ narrow, onBack }: { narrow: boolean; onBack?: () => void }) {
  return (
    <section
      aria-label={t("people.notFound.title")}
      className="flex min-w-0 flex-1 flex-col bg-chat"
      data-testid="not-found"
    >
      <Head title={t("people.notFound.title")} narrow={narrow} {...(onBack ? { onBack } : {})} />
      <div className="grid min-h-0 flex-1 place-items-center px-6">
        <Empty
          mood="surprised"
          title={t("people.notFound.title")}
          action={<Pill onClick={openHome}>{t("people.notFound.home")}</Pill>}
        >
          {t("people.notFound.text")}
        </Empty>
      </div>
    </section>
  );
}

function Rooms({ rooms }: { rooms: RoomSummary[] }) {
  const seen = useApp((state) => state.roomSeen);
  const home = useHome((state) => state.home);
  return (
    <ul className="people-rooms-grid" aria-label={t("sidebar.rooms")}>
      {rooms.map((room) => {
        const unread = homeUnread(home, room.id) ?? roomUnread(room, seen[room.id], false);
        return (
          <li key={room.id}>
            <button type="button" className="people-room-card" onClick={() => selectRoom(room.id)}>
              <GroupAvatar members={room.members} size={44} />
              <span className="people-row-copy">
                <b>
                  {room.name}
                  {unread && <i className="people-dot" role="img" aria-label={t("roomList.unread")} />}
                </b>
                <span>
                  {room.running
                    ? t("roomList.answering")
                    : room.lastText?.trim() || t("people.room.bots", { count: room.members.length })}
                </span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function PersonHome({ narrow, onBack }: { narrow: boolean; onBack?: () => void }) {
  const person = usePerson((state) => state.person);
  const membership = useMembership();
  const roomsById = useApp((state) => state.rooms);
  const rooms = Object.values(roomsById).toSorted(
    (a, b) =>
      (b.lastActivityAt ?? b.lastTurnAt ?? "").localeCompare(a.lastActivityAt ?? a.lastTurnAt ?? "") ||
      a.name.localeCompare(b.name),
  );
  const [dismissed, setDismissed] = useState(false);
  const first = person && membership ? !dismissed && !welcomed(person.id, membership.orgId) : false;
  // The welcome is for the first visit: opening a room (the shell notes it) or its button is the end of it.
  const done = () => {
    if (person && membership) markWelcomed(person.id, membership.orgId);
    setDismissed(true);
  };
  if (!person || !membership) return null;
  const owner = membership.owner?.name ?? null;
  // Who gave the rooms is whoever's invite it was; with nobody known it is said without a name.
  const inviter = membership.invitedBy?.name ?? null;
  const names = fmt.list(rooms.slice(0, 3).map((room) => room.name));
  return (
    <section aria-label={t("home.title")} className="home-page flex min-w-0 flex-1 flex-col bg-chat">
      <Head title={t("home.title")} narrow={narrow} {...(onBack ? { onBack } : {})} />
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div
          className={clsx(
            "home-flow kf-enter",
            narrow ? "flex flex-col gap-6 px-4 py-5" : "mx-auto flex w-full max-w-[960px] flex-col gap-6 px-10 py-9",
          )}
        >
          {first && rooms.length > 0 ? (
            <section
              className="people-welcome"
              data-testid="welcome"
              aria-label={t("people.welcome.title", { org: membership.name, name: person.name })}
            >
              <KinbotMark size={56} mood="happy" />
              <div className="people-welcome-copy">
                <h2>{t("people.welcome.title", { org: membership.name, name: person.name })}</h2>
                <p>
                  {inviter
                    ? t(permissionsOf(membership).rooms.post ? "people.welcome.text" : "people.welcome.textRead", {
                        owner: inviter,
                        count: rooms.length,
                        rooms: names,
                      })
                    : t(
                        permissionsOf(membership).rooms.post
                          ? "people.welcome.textNoOwner"
                          : "people.welcome.textReadNoOwner",
                        {
                          count: rooms.length,
                          rooms: names,
                        },
                      )}
                </p>
              </div>
              <Pill
                onClick={() => {
                  done();
                  selectRoom(rooms[0]!.id);
                }}
              >
                {t("people.welcome.open", { room: rooms[0]!.name })}
              </Pill>
            </section>
          ) : (
            <header className="people-hello">
              <PersonBadge name={person.name} color={person.color} size={52} />
              <div>
                <h1>{helloText(person.name)}</h1>
                <p>
                  {membership.name} · {membership.roleName ?? roleName(membership.role)}
                </p>
              </div>
            </header>
          )}
          {rooms.length === 0 ? (
            <Empty title={t("people.noRooms.title")}>
              {owner ? t("people.noRooms.text", { owner }) : t("people.noRooms.textNoOwner")}
            </Empty>
          ) : (
            <section aria-label={t("sidebar.rooms")}>
              <h2 className="people-label">{t("sidebar.rooms")}</h2>
              <Rooms rooms={rooms} />
            </section>
          )}
        </div>
      </div>
    </section>
  );
}

const NEED_TEXT = {
  approval: "people.needs.approval",
  question: "people.needs.question",
  failed: "people.needs.failed",
} as const;

/**
 * An approval raised in somebody's private chat (board "46 · A sós · estados"): who asked and what the bot wants to do, with the buttons
 * for an admin, and never a word of the conversation: the chat is not here, and has no name.
 */
function PrivateNeed({ need }: { need: NeedView }) {
  const [busy, setBusy] = useState<"approve" | "deny" | null>(null);
  const [outcome, setOutcome] = useState<{
    ok: boolean;
    by: string | null;
    at: string | null;
    action: "approve" | "deny";
  } | null>(null);
  const [failed, setFailed] = useState(false);
  const at = need.at ? new Date(need.at) : null;
  const act = async (action: "approve" | "deny") => {
    if (busy) return;
    setBusy(action);
    setFailed(false);
    const done = await answerPrivateNeed(need, action);
    setBusy(null);
    if (done.ok) {
      setOutcome({ ok: true, by: null, at: null, action });
      void loadHome();
    } else if (done.code === "already-answered" || done.code === "gone") {
      setOutcome({ ok: false, by: done.by, at: done.at, action });
      void loadHome();
    } else setFailed(true);
  };
  const time = at && !Number.isNaN(at.getTime()) ? fmt.date(at, "time") : "";
  return (
    <li data-testid="private-need">
      <div className="people-room-card private-need" data-need="approval">
        <span className="people-row-copy">
          <b>{t("private.needs.title", { bot: need.botName ?? "" })}</b>
          <span>
            {t("private.needs.sub", { name: need.askedBy?.name ?? t("people.room.someone") })}
            {time ? ` · ${time}` : ""}
          </span>
          <span>
            {t(
              need.what
                ? (`people.request.what.${need.what}` as "people.request.what.command")
                : "people.request.what.other",
              { bot: need.botName ?? "" },
            )}
          </span>
          <span className="private-need-note">{t("private.needs.note")}</span>
          {outcome ? (
            <span role="status" className="private-need-done">
              {outcome.ok
                ? t(outcome.action === "approve" ? "private.needs.approved" : "private.needs.denied")
                : t("private.needs.answered", {
                    name: outcome.by ?? t("people.approval.anAdmin"),
                    time: outcome.at ? fmt.date(new Date(outcome.at), "time") : "",
                  })}
            </span>
          ) : (
            need.mayAnswer && (
              <span className="mt-2 flex gap-2">
                <Pill loading={busy === "approve"} disabled={busy !== null} onClick={() => void act("approve")}>
                  {t("private.needs.approve")}
                </Pill>
                <Pill
                  variant="soft"
                  loading={busy === "deny"}
                  disabled={busy !== null}
                  onClick={() => void act("deny")}
                >
                  {t("private.needs.deny")}
                </Pill>
              </span>
            )
          )}
          {failed && (
            <span role="alert" className="text-danger">
              {t("private.needs.failed")}
            </span>
          )}
        </span>
      </div>
    </li>
  );
}

/** One thing waiting for them: which room, which bot, and what (an approval they may answer, a question, a message nobody answered). */
function Need({ need, onDismiss }: { need: NeedView; onDismiss?: (need: NeedView) => void }) {
  const at = need.at ? new Date(need.at) : null;
  if (need.private) return <PrivateNeed need={need} />;
  return (
    <li className={need.kind === "failed" && onDismiss ? "people-need-with-dismiss" : undefined}>
      <button type="button" className="people-room-card" data-need={need.kind} onClick={() => selectRoom(need.roomId)}>
        <span className="people-row-copy">
          <b>{t(NEED_TEXT[need.kind], { bot: need.botName ?? "", room: need.roomName })}</b>
          <span>
            #{need.roomName}
            {at && !Number.isNaN(at.getTime()) ? ` · ${fmt.date(at, "time")}` : ""}
            {need.kind === "approval" && !need.mayAnswer ? ` · ${t("people.approval.membersTitle")}` : ""}
          </span>
        </span>
      </button>
      {need.kind === "failed" && onDismiss && (
        <Pill
          variant="ghost"
          className="people-need-dismiss"
          aria-label={t("people.needs.dismiss.aria", { room: need.roomName })}
          onClick={() => onDismiss(need)}
        >
          {t("people.needs.dismiss")}
        </Pill>
      )}
    </li>
  );
}

/** What stands where a failure was, for a few seconds: it was dismissed, and Undo takes it back. */
function Dismissed({ need, onUndo }: { need: NeedView; onUndo: (id: string) => void }) {
  return (
    <li className="people-need-undone" role="status" data-testid="need-dismissed">
      <span>
        {t("people.needs.dismissed")} · #{need.roomName}
      </span>
      <Pill variant="ghost" onClick={() => onUndo(need.id)}>
        {t("people.needs.undo")}
      </Pill>
    </li>
  );
}

/** "Precisa de você": only what is theirs (`GET /api/home`): approvals that fall to them, questions, and their failed messages. */
export function PersonNeeds({ narrow, onBack }: { narrow: boolean; onBack?: () => void }) {
  const roomsById = useApp((state) => state.rooms);
  const needs = useHome((state) => state.home?.needs ?? null);
  useEffect(() => {
    void loadHome();
  }, []);
  const waiting = (needs ?? []).filter((need) => need.private || roomsById[need.roomId]);
  // A failure they dismiss leaves the list at once and is sent only after a few seconds, so Undo is a real undo (undoQueue.ts).
  const [undoing, setUndoing] = useState<readonly NeedView[]>([]);
  // Sent, and not yet gone from what the gateway lists: it must not come back for a moment.
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const queue = useRef<UndoQueue<NeedView> | null>(null);
  queue.current ??= createUndoQueue<NeedView>({
    commit: async (need, leaving) => {
      setGone((was) => new Set(was).add(need.id));
      const taken = await commitDismissal(need, leaving);
      if (!taken)
        setGone((was) => {
          const next = new Set(was);
          next.delete(need.id);
          return next;
        });
      else void loadHome();
      return taken;
    },
    onChange: setUndoing,
  });
  useEffect(() => {
    const own = queue.current!;
    own.failed(() => {
      toast(t("needs.dismissFailed"));
      void loadHome();
    });
    const leave = () => void own.flush({ leaving: true }); // keepalive: the tab closing doesn't cancel it
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      void own.flush();
    };
  }, []);
  const undone = new Set(undoing.map((need) => need.id));
  const showing = waiting.filter((need) => !gone.has(need.id));
  return (
    <section aria-label={t("needs.title")} className="flex min-w-0 flex-1 flex-col bg-chat">
      <Head title={t("needs.title")} narrow={narrow} {...(onBack ? { onBack } : {})} />
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div
          className={clsx(
            "kf-enter",
            narrow ? "flex flex-col gap-4 px-4 py-5" : "mx-auto flex w-full max-w-[760px] flex-col gap-5 px-10 py-9",
          )}
        >
          {!narrow && <h1 className="font-display text-[28px] leading-9 font-semibold">{t("needs.title")}</h1>}
          <p className="people-quiet">{t("people.needs.sub")}</p>
          {showing.length === 0 ? (
            <Empty mood="happy" title={t("people.needs.none")}>
              {t("people.needs.noneText")}
            </Empty>
          ) : (
            <ul className="people-rooms-grid" data-testid="needs">
              {showing.map((need) =>
                undone.has(need.id) ? (
                  <Dismissed key={need.id} need={need} onUndo={(id) => queue.current!.undo(id)} />
                ) : (
                  <Need key={need.id} need={need} onDismiss={(one) => queue.current!.start(one)} />
                ),
              )}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}
