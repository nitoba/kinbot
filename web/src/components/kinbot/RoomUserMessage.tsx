// What the person wrote, in a room. A room is a channel, not a 1:1 chat: every author sits on the left with an
// avatar and a name and time header (You with your initial, the bots with their face), so nothing is right-aligned.
// 1:1 chats keep Kinbot's bubbles; only the room reads this. The new-messages divider is here too.
import type { RoomTurn } from "../../lib/rooms";
import { clockTime } from "../../lib/messageTime";
import { ChatAttachmentList } from "../ChatAttachments";
import { MessageTime } from "../Cards";
import { UserMessageText } from "../UserMessageText";
import { YouMark } from "./DiscussionParts";
import { KeyRoundIcon } from "../../icons";
import { t } from "../../lib/i18n";

export function RoomUserMessage({ turn, roomId }: { turn: RoomTurn; roomId: string }) {
  const sent = turn.status !== "queued" && turn.status !== "running";
  return (
    <div data-room-author={turn.fromKey ? "key" : "you"} className="fade-up mt-3 flex items-start gap-2.5">
      {turn.fromKey ? (
        <span
          aria-hidden="true"
          className="grid size-8 shrink-0 place-items-center rounded-full bg-[var(--fill-2)] text-fg"
        >
          <KeyRoundIcon size={16} />
        </span>
      ) : (
        <YouMark size={32} />
      )}
      <div className="min-w-0 flex-1">
        <div className="mb-1 flex flex-wrap items-baseline gap-x-2">
          <span className="text-[13px] font-medium">
            {turn.fromKey ? t("roomMessage.fromKey", { name: turn.fromKey }) : t("words.you")}
          </span>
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
            className="bubble kin-room-msg w-fit max-w-full text-[14px] leading-[22px] whitespace-pre-wrap"
          >
            <UserMessageText text={turn.text} muted plain />
          </div>
        )}
        {turn.status === "queued" && <p className="chat-model-switch">{t("roomMessage.queued")}</p>}
        {sent &&
          !!turn.attachments?.length &&
          turn.attachments.every((attachment) => attachment.id.startsWith("pending-")) && (
            <p className="pt-1 text-[11px] text-faint">{t("roomMessage.noBot")}</p>
          )}
      </div>
    </div>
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
