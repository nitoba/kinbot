// One row of a topic's panel: a message, an answer, a request or a note. A memo, like a room's rows (RoomRow.tsx).
import { memo } from "react";
import { clsx } from "clsx";
import { ArrowRightIcon } from "../../icons";
import { botTextColor } from "../../lib/character";
import type { RoomCard } from "../../lib/roomCards";
import type { RoomLine } from "../../lib/roomDelegation";
import type { MemberView, RoomTurn, RoomView } from "../../lib/rooms";
import type { Handoff } from "../../lib/kinbot/roomDiscussions";
import type { RoomLongWork } from "../../lib/kinbot/roomWork";
import { t } from "../../lib/i18n";
import { Avatar } from "../Avatar";
import { ApprovalCard, MessageTime, QuestionCard, SecretCard } from "../Cards";
import { RichMarkdown } from "../RichMarkdown";
import { UserMessageText } from "../UserMessageText";
import { KeyMark, YouMark } from "./DiscussionParts";
import { RoomBotLink } from "./RoomBotLink";
import { RoomCutCard, RoomWorkCard } from "./RoomLongWork";
import { RoomReplyFiles } from "./RoomReplyFiles";

type Named = { slug: string; name: string };
export type TopicTimelineRow =
  | { kind: "user"; id: string; at: string; text: string; fromKey?: string }
  | { kind: "reply"; id: string; at: string; line: RoomLine; people: Named[] }
  | { kind: "card"; id: string; at: string; card: RoomCard }
  | { kind: "note"; id: string; at: string; text: string; quiet?: true }
  | { kind: "work"; id: string; at: string; work: RoomLongWork }
  | { kind: "cut"; id: string; at: string; turn: RoomTurn }
  | { kind: "handoff"; id: string; at: string; pass: Handoff<MemberView> };

export const TopicRow = memo(function TopicRow({
  row,
  place,
  nameOf,
  members,
  notices,
}: {
  row: TopicTimelineRow;
  place: Pick<RoomView, "id" | "folder">;
  nameOf: (slug: string) => string;
  members: Named[];
  notices: boolean;
  /** The day and the clock's format: dates are read again when it changes. */
  calendar: string;
}) {
  return row.kind === "user" ? (
    <div className="kin-said flex items-start gap-2.5" data-yours={row.fromKey ? undefined : ""}>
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
    <div className="kin-work-place">
      <RoomWorkCard roomId={place.id} work={row.work} name={nameOf(row.work.slug)} notices={notices} />
    </div>
  ) : row.kind === "cut" ? (
    <div className="kin-work-place">
      <RoomCutCard roomId={place.id} turn={row.turn} nameOf={nameOf} />
    </div>
  ) : row.kind === "note" ? (
    <p role="status" className={clsx("text-[12px]", row.quiet ? "text-muted" : "text-[var(--danger-text)]")}>
      {row.text}
    </p>
  ) : row.kind === "handoff" ? (
    <p className="kin-handoff" data-handoff={row.pass.to.slug}>
      {[row.pass.from, row.pass.to].map((bot, index) => (
        <span key={bot.slug} aria-hidden="true" className="contents">
          {index > 0 && <ArrowRightIcon size={13} />}
          <Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={20} />
        </span>
      ))}
      <span className="min-w-0">{t("discussion.handoff", { from: row.pass.from.name, to: row.pass.to.name })}</span>
    </p>
  ) : row.kind === "card" ? (
    <div id={`disc-card:${row.id}`} className="kin-said flex items-start gap-2.5">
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
    <div className="kin-said flex items-start gap-2.5">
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
          <RichMarkdown bots={[...members, ...row.people]} components={{ a: RoomBotLink }}>
            {row.line.text}
          </RichMarkdown>
        </div>
        <RoomReplyFiles room={place} text={row.line.text} color={row.line.member.color} />
      </div>
    </div>
  );
});
