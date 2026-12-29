// The room's left panel: its name and topic, who is in it and what each is doing, "+ Add bot", the discussions
// grouped Needs you / Working / Not working, and "New discussion". The channel's own list is the sidebar; this is the room.
import { useMemo, useState, type CSSProperties } from "react";
import { clsx } from "clsx";
import {
  BellOffIcon,
  CheckIcon,
  ChevronLeftIcon,
  EllipsisIcon,
  HandIcon,
  HashIcon,
  MessageSquareIcon,
  PlusIcon,
} from "../../icons";
import { usePauses } from "../../lib/kinbot/pauseStore";
import { StatusFace } from "./StatusFace";
import { openDialog, useApp } from "../../store";
import { botTextColor } from "../../lib/character";
import { botTokens } from "../../lib/kinbot/botTokens";
import { openDiscussionPanel, setRoomPanelShown, useOpenDiscussion } from "../../lib/kinbot/discussionPanel";
import {
  GROUP_LABEL,
  activityRows,
  discussionStatus,
  elapsed,
  groupDiscussions,
  memberStatus,
  rowStamp,
  rowTime,
  type DiscussionRow,
  memberFaceStatus,
} from "../../lib/kinbot/roomDiscussions";
import type { RoomView } from "../../lib/rooms";
import { Faces, YouMark } from "./DiscussionParts";
import { useRoomMenu } from "../Rooms";
import { botColor } from "../../lib/character";
import { IconButton, Pill } from "../ui";
import { RoomMembers } from "../RoomMembers";
import { Card, Tile } from "./finish";
import { RoomFolderBar } from "./RoomFolder";
import { NewDiscussion } from "./NewDiscussion";
import { useNow } from "./useNeedsYou";
import { roomThreadIds, useShells } from "../../lib/kinbot/threadParts";
import { t } from "../../lib/i18n";

/** The light over a room's column is its bots' colours, side by side. */
function roomLight(members: readonly { color: string }[]) {
  const [a, b = a, c = b] = members.map((member) => botColor(member.color));
  return { "--room-a": a, "--room-b": b, "--room-c": c } as CSSProperties;
}

/** `onBack`: on a phone the panel is where the room opens, so its way back leaves the room; without it, it closes the panel. */
export function RoomPanel({ room, onBack }: { room: RoomView; onBack?: () => void }) {
  const summary = useApp((s) => s.rooms[room.id]);
  const threads = useShells(roomThreadIds(room.members, summary?.discussions));
  const paused = usePauses((s) => s.notices);
  const open = useOpenDiscussion(room.id);
  const now = useNow();
  const [creating, setCreating] = useState(false);
  const [listing, setListing] = useState(false);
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
          <IconButton
            onClick={onBack ?? (() => setRoomPanelShown(false))}
            aria-label={t("roomPanel.back")}
            className="kin-panel-back size-8"
          >
            <ChevronLeftIcon size={22} />
          </IconButton>
          <span className="kin-room-tile" aria-hidden="true">
            <HashIcon size={22} />
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <h2 className="font-display text-[20px] leading-6 font-semibold break-words">{room.name}</h2>
            {room.description.trim() ? (
              <p className="text-[12.5px] leading-[17px] text-muted [overflow-wrap:anywhere]">{room.description}</p>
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
        <RoomFolderBar room={room} />
        {room.folder ? (
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <button type="button" className="kin-room-team" onClick={() => setListing(true)}>
              <Faces slugs={room.members.map((member) => member.slug)} size={26} overlap={8} most={8} />
              <span>{t("roomPanel.bots", { count: room.members.length })}</span>
            </button>
            <button
              type="button"
              className="kin-room-talk kf-btn"
              data-pill="soft"
              onClick={() => setRoomPanelShown(false)}
            >
              <MessageSquareIcon size={14} aria-hidden="true" /> {t("roomPanel.conversation")}
            </button>
          </div>
        ) : (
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
                  <span
                    className="font-display text-[13px] font-semibold"
                    style={{ color: botTextColor(member.color) }}
                  >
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
        )}
      </div>

      <div className="kin-topics kf-fade scroll-thin">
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
              <div className="flex items-center px-1 pt-3 pb-1.5">
                <h3
                  className={clsx(
                    "text-[12.5px] font-semibold",
                    group === "needs-you" ? "text-warn-text" : "text-muted",
                  )}
                >
                  {GROUP_LABEL[group]}
                </h3>
                <span className="tabular ml-auto text-[12px] text-muted">{list.length}</span>
              </div>
              <div className="flex flex-col gap-2">
                {list.map((row) => (
                  <DiscussionRowItem
                    key={row.discussion.id}
                    room={room}
                    row={row}
                    selected={open === row.discussion.id}
                    now={now}
                  />
                ))}
              </div>
            </section>
          ))
        )}
      </div>

      <div className="shrink-0 px-3 py-2.5">
        <Pill variant={room.folder ? "primary" : "tonal"} onClick={() => setCreating(true)} className="w-full">
          <PlusIcon size={14} aria-hidden="true" /> {t("words.newDiscussion")}
        </Pill>
      </div>
      {creating && <NewDiscussion room={room} onClose={() => setCreating(false)} />}
      {listing && <RoomMembers room={room} onClose={() => setListing(false)} />}
      {roomMenu}
    </aside>
  );
}

function DiscussionRowItem({
  room,
  row,
  selected,
  now,
}: {
  room: Pick<RoomView, "id" | "members">;
  row: DiscussionRow;
  selected: boolean;
  now: number;
}) {
  const bots = useApp((s) => s.bots);
  const { discussion, group, waiting, working, left, face } = row;
  const botOf = (slug: string) => room.members.find((member) => member.slug === slug) ?? bots[slug];
  const bot = face ? botOf(face) : undefined;
  const resolved = discussion.state.state === "resolved";
  const since = working[0]?.since ?? (waiting ? null : left[0]?.startedAt);
  return (
    <Card
      onClick={() => openDiscussionPanel(room.id, discussion.id)}
      tone={waiting ? "warn" : undefined}
      selected={selected}
      className="kin-topic"
      style={botTokens(bot?.color)}
      data-discussion-row={discussion.id}
      data-group={group}
      aria-current={selected ? "true" : undefined}
    >
      <StatusFace
        bot={bot ?? { shape: "sphere", color: "gray" }}
        status={waiting ? "waiting" : working.length || left.length ? "working" : "idle"}
        size={36}
        threadId={discussion.members.find((member) => member.slug === face)?.threadId}
        badgeSilent
      />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="kin-topic-title">{discussion.title}</span>
        <span className="kin-topic-line" data-tone={waiting ? "warn" : resolved ? "success" : undefined}>
          {waiting ? <HandIcon size={14} aria-hidden="true" /> : resolved && <CheckIcon size={14} aria-hidden="true" />}
          <span className={clsx("min-w-0", group === "working" && "kin-shimmer-text kin-bot-live")}>
            {discussionStatus(row, (slug) => botOf(slug)?.name ?? slug)}
          </span>
        </span>
      </span>
      <span className="kin-topic-when">
        {since ? elapsed(since, now) : rowStamp(rowTime(discussion), now)}
        {discussion.follow === "muted" && <BellOffIcon size={11} aria-label={t("words.muted")} />}
      </span>
    </Card>
  );
}
