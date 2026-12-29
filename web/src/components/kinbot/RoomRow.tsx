// One row of a room: a message, a bot's answer with what hangs under it, or something that happened. A memo whose props keep their
// objects while they say the same (lib/kinbot/threadParts.ts `useKept`), so what one bot does draws its own row and no other.
import { memo } from "react";
import { botTextColor } from "../../lib/character";
import type { DelegatedRow, RoomLine } from "../../lib/roomDelegation";
import type { RoomCard } from "../../lib/roomCards";
import type { RoomUiCard } from "../../lib/roomUiCards";
import type { RoomTurn, RoomView } from "../../lib/rooms";
import type { DiscussionSummary, JoinSummary } from "../../lib/kinbot/roomDiscussions";
import type { RoomLongWork } from "../../lib/kinbot/roomWork";
import { t } from "../../lib/i18n";
import { openDialog } from "../../store";
import { Avatar } from "../Avatar";
import { ApprovalCard, DateSep, MessageTime, QuestionCard, SecretCard } from "../Cards";
import { RichMarkdown } from "../RichMarkdown";
import { RoomReceipt, type RoomAsk } from "./AppReceipt";
import { DiscussionCards } from "./DiscussionCard";
import { JoinLine } from "./JoinLine";
import { RoomBotLink } from "./RoomBotLink"; // "@Name" with its face, marked
import { RoomHelpers } from "./RoomHelpers";
import { RoomCutCard, RoomWorkCard } from "./RoomLongWork";
import { RoomReplyFiles } from "./RoomReplyFiles";
import { NewSinceDivider, RoomUserMessage } from "./RoomUserMessage"; // a channel, not a 1:1 chat
import { UiCardSlot } from "./UiCardSlot";
import { RoomBlock } from "./WhatIDid";

type Named = { slug: string; name: string };
export type EventRow = { kind: "event"; id: string; at: string; text: string; tone?: "danger" | "warn" };
type ReplyRow = {
  kind: "reply";
  id: string;
  at: string;
  reply: RoomLine;
  /** This bot's answer before it, if any: what it did in apps since then goes under this one. */
  earlier: { slug: string; at: string }[];
  /** The person it speaks to, by every name a bot calls them. */
  people: Named[];
  /** The topics that came from it. */
  discussions: DiscussionSummary[];
};
export type TimelineRow =
  | { kind: "user"; id: string; at: string; turn: RoomTurn }
  | ReplyRow
  | { kind: "pass"; id: string; at: string; reply: RoomLine }
  | { kind: "delegated"; id: string; at: string; row: DelegatedRow; answered: boolean }
  | EventRow
  | { kind: "work"; id: string; at: string; work: RoomLongWork }
  | { kind: "cut"; id: string; at: string; turn: RoomTurn }
  | { kind: "discussion"; id: string; at: string; discussion: DiscussionSummary }
  | { kind: "join"; id: string; at: string; join: JoinSummary }
  | RoomUiCard
  | RoomCard;

export const RoomRow = memo(function RoomRow({
  row,
  newDay,
  since,
  place,
  roomName,
  notices,
  nameOf,
  botNames,
  userName,
  ask,
}: {
  row: TimelineRow;
  newDay: boolean;
  /** Set on the row the news starts at. */
  since: string | null;
  place: Pick<RoomView, "id" | "folder">;
  roomName: string;
  notices: boolean;
  nameOf: (slug: string) => string;
  botNames: Named[];
  userName: string;
  ask: RoomAsk;
  /** The day and the clock's format: dates are read again when it changes. */
  calendar: string;
}) {
  return (
    <>
      {newDay && <DateSep at={row.at} />}
      {since && <NewSinceDivider since={since} />}
      {row.kind === "user" ? (
        <RoomUserMessage turn={row.turn} roomId={place.id} /> /* left-aligned, with an avatar and a header */
      ) : row.kind === "event" ? (
        <p
          role="status"
          className={`room-event ${row.tone === "danger" ? "room-event-danger" : row.tone === "warn" ? "room-event-warn" : ""}`}
        >
          {row.text}
        </p>
      ) : row.kind === "work" ? (
        <div className="kin-work-place">
          <RoomWorkCard roomId={place.id} work={row.work} name={nameOf(row.work.slug)} notices={notices} />
        </div>
      ) : row.kind === "cut" ? (
        <div className="kin-work-place">
          <RoomCutCard
            roomId={place.id}
            turn={row.turn}
            nameOf={nameOf}
            onLimit={() => openDialog({ kind: "room", id: place.id })}
          />
        </div>
      ) : row.kind === "join" ? (
        <JoinLine roomId={place.id} roomName={roomName} join={row.join} />
      ) : row.kind === "discussion" ? (
        <DiscussionCards roomId={place.id} discussions={[row.discussion]} />
      ) : row.kind === "pass" ? (
        <p className="fade-up mt-1.5 pl-[42px] text-[11.5px] text-faint">
          {t("roomView.passed", { name: row.reply.member.name })}
        </p>
      ) : row.kind === "ui" ? (
        <div id={`room-card:${row.id}`} className="kin-said fade-up mt-3 flex scroll-mt-24 items-start gap-2.5">
          <Avatar shape={row.member.shape} color={row.member.color} picture={row.member.avatarImage} size={32} />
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
              room={{ roomId: place.id, botSlug: row.member.slug, userName }}
            />
          </div>
        </div>
      ) : row.kind === "card" ? (
        <div id={`room-card:${row.id}`} className="kin-said fade-up mt-3 flex scroll-mt-24 items-start gap-2.5">
          <Avatar shape={row.member.shape} color={row.member.color} picture={row.member.avatarImage} size={32} />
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
            <RoomHelpers row={row.row} answered={row.answered} />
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
                <span className="text-[13px] font-medium" style={{ color: botTextColor(row.reply.member.color) }}>
                  {row.reply.member.name}
                </span>
                {row.reply.member.removed && <span className="text-[11px] text-faint">{t("roomView.leftRoom")}</span>}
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
                <RichMarkdown bots={[...botNames, ...row.people]} components={{ a: RoomBotLink }}>
                  {row.reply.text}
                </RichMarkdown>
              </div>
              <RoomReplyFiles room={place} text={row.reply.text} color={row.reply.member.color} />
            </div>
          </div>
          <RoomReceipt roomId={place.id} member={row.reply.member} at={row.reply.at} replies={row.earlier} ask={ask} />
          <RoomBlock member={row.reply.member} runId={row.reply.runId} />
          {/* (#64) What this bot did, one block per bot */}
          {row.discussions.length > 0 && <DiscussionCards roomId={place.id} discussions={row.discussions} />}
        </>
      )}
    </>
  );
});
