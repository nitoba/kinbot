// What the person wrote, in a room. A room is a channel, not a 1:1 chat: every author sits on the left with an
// avatar and a name and time header (You with your initial, the bots with their face), so nothing is right-aligned.
// 1:1 chats keep Kinbot's bubbles; only the room reads this. The new-messages divider is here too.
import type { RoomTurn } from "../../lib/rooms";
import { clockTime } from "../../lib/messageTime";
import { CalendarClockIcon } from "../../icons";
import { ChatAttachmentList } from "../ChatAttachments";
import { MessageTime } from "../Cards";
import { UserMessageText } from "../UserMessageText";
import { KeyMark, YouMark } from "./DiscussionParts";
import { authorOf } from "../../lib/kinbot/people/roomFeed"; // who wrote it, when the room says (organizations stage 2)
import { useMe, useMembership } from "../../lib/kinbot/people/personStore";
import { OwnerMark, PersonBadge } from "./people/PeopleParts";
import { Sent } from "./composer/Sent";
import { t } from "../../lib/i18n";

export function RoomUserMessage({ turn, roomId }: { turn: RoomTurn; roomId: string }) {
  if (turn.woke) return null; // a bot came back by itself: its answer is all there is
  if (turn.routine) return <RoutineSpoke name={turn.fromKey ?? ""} at={turn.at} />;
  return <Written turn={turn} roomId={roomId} />;
}

/** A bot's routine answered here on its own: nobody asked, and the line above the answer says which. */
function RoutineSpoke({ name, at }: { name: string; at: string }) {
  return (
    <p data-room-author="routine" className="kin-room-routine mt-4 flex items-center gap-2 text-[12.5px] text-muted">
      <CalendarClockIcon size={16} aria-hidden="true" className="shrink-0" />
      <span className="min-w-0 truncate">{t("roomMessage.routine", { name })}</span>
      <span className="shrink-0 text-[11px] text-faint">
        <MessageTime at={at} />
      </span>
    </p>
  );
}

function Written({ turn, roomId }: { turn: RoomTurn; roomId: string }) {
  const sent = turn.status !== "queued" && turn.status !== "running";
  // With people in the room, every message has a name: "You" is only the one looking.
  const me = useMe();
  const author = authorOf(turn, me);
  // For someone invited, a message with no author is the server owner's from before accounts (the gateway names every other
  // one): never "You" by guess.
  const membership = useMembership();
  const owner = membership?.owner?.name ?? null;
  const unnamed = membership !== null && !author && !turn.fromKey;
  const other =
    author && !author.you && !(author.serverOwner && membership === null) // no membership: the one looking is the server's owner
      ? author
      : unnamed
        ? { name: owner ?? t("people.room.someone"), color: null, serverOwner: owner !== null }
        : null;
  return (
    <Sent
      where={`room:${roomId}`}
      data-room-author={turn.fromKey ? "key" : other ? "person" : "you"}
      data-yours={turn.fromKey || other ? undefined : ""}
      className="kin-said mt-3 flex items-start gap-2.5"
    >
      {turn.fromKey ? (
        <KeyMark size={32} />
      ) : other ? (
        <PersonBadge name={other.name} color={other.color} size={32} />
      ) : (
        <YouMark size={32} />
      )}
      <div className="min-w-0 flex-1">
        <div className="mb-1 flex flex-wrap items-baseline gap-x-2">
          <span className="text-[13px] font-medium">
            {turn.fromKey ? t("roomMessage.fromKey", { name: turn.fromKey }) : other ? other.name : t("words.you")}
          </span>
          {other?.serverOwner && <OwnerMark />}
          <span className="text-[11px] text-faint">
            <MessageTime at={turn.at} />
          </span>
        </div>
        {!!turn.attachments?.length && (
          <ChatAttachmentList attachments={turn.attachments} align="start" owner={`room:${roomId}`} />
        )}
        {turn.text.trim() !== "" && (
          <div
            data-message-body="plain"
            className="kin-said-words bubble kin-room-msg w-fit max-w-full text-[14px] leading-[22px] whitespace-pre-wrap"
          >
            <UserMessageText text={turn.text} marked />
          </div>
        )}
        {turn.status === "queued" && <p className="chat-model-switch">{t("roomMessage.queued")}</p>}
        {sent &&
          !!turn.attachments?.length &&
          turn.attachments.every((attachment) => attachment.id.startsWith("pending-")) && (
            <p className="pt-1 text-[11px] text-faint">{t("roomMessage.noBot")}</p>
          )}
      </div>
    </Sent>
  );
}

/** "New since 8:40 PM": a red rule across the channel where what the person hasn't seen starts. */
export function NewSinceDivider({ since }: { since: string }) {
  const date = new Date(since);
  const time = Number.isNaN(date.getTime()) ? "" : clockTime(date);
  return (
    <div
      role="separator"
      data-new-since=""
      aria-label={time ? t("roomMessage.newSince", { time }) : t("roomMessage.newMessages")}
      className="kin-new-since mt-4 flex items-center gap-3 text-[11.5px] font-semibold text-danger-text"
    >
      <span className="h-px flex-1 bg-danger" />
      <span>{time ? t("roomMessage.newSince", { time }) : t("roomMessage.newMessages")}</span>
      <span className="h-px flex-1 bg-danger" />
    </div>
  );
}
