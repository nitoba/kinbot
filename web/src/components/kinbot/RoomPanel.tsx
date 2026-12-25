// The room's left panel: its name and topic, who is in it and what each is doing, "+ Add bot", the discussions
// grouped Needs you / Active / Resolved, and "New discussion". The channel's own list is the sidebar; this is the room.
import { useMemo, useState, type CSSProperties } from "react";
import { clsx } from "clsx";
import { BellOffIcon, EllipsisIcon, HashIcon, MessageSquareIcon, PlusIcon } from "../../icons";
import { usePauses } from "../../lib/kinbot/pauseStore";
import { StatusFace } from "./StatusFace";
import { openDialog, useApp } from "../../store";
import { botTextColor } from "../../lib/character";
import { botTokens } from "../../lib/kinbot/botTokens";
import { openDiscussionPanel, useOpenDiscussion } from "../../lib/kinbot/discussionPanel";
import {
  GROUP_LABEL,
  activityRows,
  groupDiscussions,
  memberStatus,
  repliesLabel,
  rowStamp,
  rowTime,
  type DiscussionRow,
  memberFaceStatus,
} from "../../lib/kinbot/roomDiscussions";
import type { RoomView } from "../../lib/rooms";
import { Faces, YouMark } from "./DiscussionParts";
import { useRoomMenu } from "../Rooms";
import { botColor } from "../../lib/character";
import { chatIconKey } from "../../lib/kinbot/chatSheet";
import { Pill } from "../ui";
import { CHAT_ICONS } from "./chatIcons";
import { Tile } from "./finish";
import { NewDiscussion } from "./NewDiscussion";
import { useNow } from "./useNeedsYou";
import { t } from "../../lib/i18n";

/** The light over a room's column is its bots' colours, side by side. */
function roomLight(members: readonly { color: string }[]) {
  const [a, b = a, c = b] = members.map((member) => botColor(member.color));
  return { "--room-a": a, "--room-b": b, "--room-c": c } as CSSProperties;
}

export function RoomPanel({ room }: { room: RoomView }) {
  const summary = useApp((s) => s.rooms[room.id]);
  const threads = useApp((s) => s.threads);
  const paused = usePauses((s) => s.notices);
  const open = useOpenDiscussion(room.id);
  const now = useNow();
  const [creating, setCreating] = useState(false);
  // The ⋯ menu is the room row's own (Open, Edit room, Pin, Move to, Copy link, Delete): no new action.
  const { openRoomMenu, nodes: roomMenu } = useRoomMenu();
  const discussions = useMemo(() => summary?.discussions ?? [], [summary?.discussions]);
  const groups = useMemo(() => groupDiscussions(discussions, threads), [discussions, threads]);
  const rows = useMemo(
    () => activityRows({ members: room.members, discussions, shells: threads }),
    [room.members, discussions, threads],
  );
  return (
    <aside data-room-panel="" aria-label={t("roomPanel.label", { name: room.name })} className="kin-room-panel">
      <div className="kin-room-top" style={roomLight(room.members)}>
        <div className="flex items-center gap-3">
          <span className="kin-room-tile" aria-hidden="true">
            <HashIcon size={22} />
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <h2 className="truncate font-display text-[20px] leading-6 font-semibold">{room.name}</h2>
            {room.description.trim() ? (
              <p className="truncate text-[12.5px] text-muted">{room.description}</p>
            ) : (
              <button
                type="button"
                onClick={() => openDialog({ kind: "room", id: room.id })}
                className="truncate text-left text-[12.5px] text-muted hover:text-fg"
              >
                {t("roomPanel.addTopic")}
              </button>
            )}
          </div>
          {summary && (
            <button
              type="button"
              aria-label={t("roomPanel.more", { name: room.name })}
              aria-haspopup="menu"
              onClick={(event) => {
                const box = event.currentTarget.getBoundingClientRect();
                openRoomMenu({ clientX: box.left, clientY: box.bottom + 4, preventDefault: () => {} }, summary);
              }}
              className="kf-hit grid size-8 shrink-0 place-items-center self-start rounded-lg text-muted hover:bg-hover hover:text-fg"
            >
              <EllipsisIcon size={16} aria-hidden="true" />
            </button>
          )}
        </div>
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0" aria-label={t("roomPanel.members")}>
          {room.members.map((member) => {
            const status =
              member.slug in paused
                ? { text: t("pause.lineOpen"), live: false }
                : memberStatus(member, rows, room.name);
            return (
              <li key={member.slug} className="flex min-w-0 items-center gap-2.5" style={botTokens(member.color)}>
                <StatusFace
                  bot={member}
                  status={memberFaceStatus(member.slug, rows)}
                  size={24}
                  threadId={member.threadId}
                  badgeSilent
                />
                <span className="font-display text-[13px] font-semibold" style={{ color: botTextColor(member.color) }}>
                  {member.name}
                </span>
                <span
                  className={clsx(
                    "min-w-0 truncate text-[12px]",
                    status.live ? "kin-shimmer-text kin-bot-live" : "text-muted",
                  )}
                >
                  {status.text}
                </span>
              </li>
            );
          })}
          <li className="flex items-center gap-2.5">
            <YouMark />
            <span className="text-[13px] font-semibold">{t("words.you")}</span>
            <button
              type="button"
              onClick={() => openDialog({ kind: "room", id: room.id })}
              className="kf-hit ml-auto rounded px-1 text-[12px] text-[var(--text-subtle)] hover:text-fg focus-visible:outline-2 focus-visible:outline-[var(--focus)]"
            >
              {t("roomPanel.addBot")}
            </button>
          </li>
        </ul>
      </div>

      <div className="scroll-thin flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2.5 py-1.5">
        {groups.length === 0 ? (
          <div
            className="m-auto flex max-w-[232px] flex-col items-center gap-2 px-3.5 text-center"
            data-discussions-empty=""
          >
            <Tile size={44}>
              <MessageSquareIcon size={21} />
            </Tile>
            <p className="text-[13.5px] font-semibold">{t("roomPanel.noDiscussions")}</p>
            <p className="text-[12.5px] leading-[18px] text-muted">{t("roomPanel.noDiscussionsHint")}</p>
          </div>
        ) : (
          groups.map(({ group, rows: list }) => (
            <section key={group} aria-label={GROUP_LABEL[group]} data-discussion-group={group}>
              <div className="flex items-center px-2 pt-2.5 pb-1">
                <h3
                  className={clsx(
                    "text-[11.5px] font-semibold",
                    group === "needs-you" ? "text-warn-text" : "text-muted",
                  )}
                >
                  {GROUP_LABEL[group]}
                </h3>
                <span className="tabular ml-auto text-[11px] text-faint">{list.length}</span>
              </div>
              {list.map((row) => (
                <DiscussionRowItem
                  key={row.discussion.id}
                  roomId={room.id}
                  row={row}
                  selected={open === row.discussion.id}
                  now={now}
                />
              ))}
            </section>
          ))
        )}
      </div>

      <div className="shrink-0 px-3 py-2.5">
        <Pill variant="tonal" onClick={() => setCreating(true)} className="w-full">
          <PlusIcon size={14} aria-hidden="true" /> {t("words.newDiscussion")}
        </Pill>
      </div>
      {creating && <NewDiscussion room={room} onClose={() => setCreating(false)} />}
      {roomMenu}
    </aside>
  );
}

function DiscussionRowItem({
  roomId,
  row,
  selected,
  now,
}: {
  roomId: string;
  row: DiscussionRow;
  selected: boolean;
  now: number;
}) {
  const { discussion, group, waiting } = row;
  const Icon = CHAT_ICONS[chatIconKey({ title: discussion.title, main: false, archived: false })];
  const meta = waiting
    ? t("words.waitingForYou")
    : discussion.state.state === "resolved"
      ? discussion.state.summary
      : discussion.running
        ? t("roomPanel.working", { replies: repliesLabel(discussion.replies) })
        : repliesLabel(discussion.replies);
  return (
    <button
      type="button"
      data-discussion-row={discussion.id}
      data-group={group}
      aria-current={selected ? "true" : undefined}
      onClick={() => openDiscussionPanel(roomId, discussion.id)}
      className={clsx(
        "kin-chat-item flex w-full items-start gap-2.5 rounded-xl px-2 py-2 text-left",
        selected && "is-selected",
        group === "resolved" && "opacity-60",
      )}
    >
      <span
        className="kin-chat-icon mt-0.5 grid size-7 shrink-0 place-items-center"
        data-tone={waiting ? "approval" : discussion.running ? "working" : undefined}
        aria-hidden="true"
      >
        <Icon size={15} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex items-center gap-1.5">
          <span className={clsx("min-w-0 flex-1 truncate text-[13.5px] font-medium")}>{discussion.title}</span>
          {discussion.follow === "muted" && (
            <BellOffIcon size={11} className="shrink-0 text-faint" aria-label={t("words.muted")} />
          )}
          <span className="shrink-0 text-[11px] text-muted">{rowStamp(rowTime(discussion), now)}</span>
        </span>
        <span className="flex min-w-0 items-center gap-1.5">
          <Faces slugs={discussion.members.map((member) => member.slug)} size={16} />
          <span
            className={clsx("min-w-0 flex-1 truncate text-[12px]", waiting ? "text-[var(--warn-text)]" : "text-muted")}
          >
            {meta}
          </span>
          {waiting && (
            <span className="shrink-0 rounded-[5px] bg-[var(--warn-bg)] px-1.5 py-px text-[10.5px] font-semibold text-[var(--warn-text)]">
              {waiting.kind === "approval" ? t("words.approval") : t("words.question")}
            </span>
          )}
        </span>
      </span>
    </button>
  );
}
