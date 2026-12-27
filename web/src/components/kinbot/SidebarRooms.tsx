// ROOMS in the sidebar (Guide · Sidebar): "# name" with the member faces at the right and an unread dot; on the
// rail the "#" with its faces under it. Kinbot's room rows (a face cluster and the last message) stay for the phone.
import { useEffect, useMemo } from "react";
import { clsx } from "clsx";
import { loadRooms, openDialog, selectRoom, useApp } from "../../store";
import type { MemberView, RoomSummary } from "../../lib/rooms";
import { enterOnce } from "../../lib/kinbot/enter";
import { Avatar } from "../Avatar";
import { FaceStack } from "./FaceStack";
import { useRoomMenu } from "../Rooms";
import { HoldButton } from "../ui";
import { Fold, SectionHeader, useFolded } from "./SidebarBots";
import { ShimmerText } from "./Shimmer";
import { useGrowth } from "../../lib/kinbot/sidebarGrowth";
import { roomUnread } from "../../lib/kinbot/roomUnread";
import { t } from "../../lib/i18n";

const stamp = (room: RoomSummary) => room.lastActivityAt ?? room.lastTurnAt ?? "";

/** Pinned rooms first, then the most recent: the order the rooms were always listed in. */
export function roomOrder(rooms: Record<string, RoomSummary>): RoomSummary[] {
  return Object.values(rooms).toSorted(
    (a, b) => Number(b.pinned) - Number(a.pinned) || stamp(b).localeCompare(stamp(a)) || a.name.localeCompare(b.name),
  );
}

/** Rooms that aren't open still get replies: refresh the list now and then so the unread dot doesn't wait for a reload. */
function useRoomsRefresh() {
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") void loadRooms().catch(() => {});
    };
    refresh();
    const timer = setInterval(refresh, 15_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
}

/** The bots in a room, as small faces side by side; the ones that left are not drawn. */
export function MemberFaces({
  members,
  size = 18,
  max = 3,
  overlap = size * 0.3,
  narrow = false,
}: {
  members: readonly MemberView[];
  size?: number;
  max?: number;
  /** How far a face sits over the one before it, in px. */
  overlap?: number;
  /** In the rail's 40 px: the count takes a face's place, and is smaller. */
  narrow?: boolean;
}) {
  const here = members.filter((member) => !member.removed);
  const shown = here.slice(0, narrow && here.length > max ? max - 1 : max);
  const more = here.length - shown.length;
  return (
    <FaceStack
      className="kin-member-faces"
      surface="sidebar"
      overlap={overlap}
      faces={shown.map((member) => ({
        key: member.slug,
        face: (
          <Avatar
            shape={member.shape}
            color={member.color}
            picture={member.avatarImage}
            size={size}
            still
            glow={false}
          />
        ),
      }))}
    >
      {more > 0 && (
        <span
          className={clsx(
            "kin-member-more tabular text-text-subtle",
            narrow ? "ml-0.5 text-[9.5px] leading-3" : "ml-1 text-[10.5px]",
          )}
        >
          +{more}
        </span>
      )}
    </FaceStack>
  );
}

function useRoomState() {
  const rooms = useApp((state) => state.rooms);
  const selectedRoom = useApp((state) => state.selectedRoom);
  const page = useApp((state) => state.page);
  const roomSeen = useApp((state) => state.roomSeen);
  const list = useMemo(() => roomOrder(rooms), [rooms]);
  const selected = (room: RoomSummary) => page === "room" && selectedRoom === room.id;
  const unread = (room: RoomSummary) => roomUnread(room, roomSeen[room.id], selected(room));
  const { show, fresh } = useGrowth("rooms", page === "room");
  return { list, selected, unread, show, fresh };
}

const label = (room: RoomSummary, unread: boolean) =>
  [
    t("sidebar.room.open", { name: room.name }),
    room.running ? t("sidebar.room.answering") : "",
    unread ? t("sidebar.room.unread") : "",
  ]
    .filter(Boolean)
    .join(", ");

export function RoomsSection() {
  const { list, selected, unread, show, fresh } = useRoomState();
  const { openRoomMenu, nodes } = useRoomMenu();
  const [open, toggle] = useFolded("rooms");
  useRoomsRefresh();
  if (!show) return null;
  return (
    <section aria-label={t("sidebar.rooms")} className="kin-rooms">
      <SectionHeader
        title={t("sidebar.rooms")}
        fresh={fresh}
        count={list.length}
        open={open}
        onToggle={toggle}
        addLabel={t("sidebar.newRoom")}
        onAdd={() => openDialog({ kind: "room" })}
      />
      <Fold open={open}>
        {list.map((room) => (
          <div
            key={room.id}
            ref={enterOnce}
            data-unread-room={room.id}
            className="kin-room-row relative"
            data-running={room.running || undefined}
          >
            <HoldButton
              onMenu={(point) => openRoomMenu(point, room)}
              onClick={() => selectRoom(room.id)}
              aria-current={selected(room) ? "page" : undefined}
              aria-label={label(room, unread(room))}
              className={clsx(
                "kin-room-button flex h-[42px] w-full items-center gap-3 rounded-xl pr-2.5 pl-3 text-left",
                selected(room) ? "bg-active" : "hover:bg-hover",
              )}
              data-selected={selected(room) || undefined}
            >
              <span className="kin-room-hash grid size-8 shrink-0 place-items-center rounded-[10px] bg-fill-1 text-base font-semibold text-muted">
                #
              </span>
              <span
                className={clsx(
                  "bot-row-name min-w-0 flex-1 truncate text-[13.5px] leading-5 text-fg",
                  unread(room) ? "font-semibold" : "font-medium",
                )}
              >
                {room.running ? <ShimmerText>{room.name}</ShimmerText> : room.name}
              </span>
              <MemberFaces members={room.members} size={16} overlap={5} />
              {unread(room) && (
                <span
                  className="kin-room-dot kin-count size-2 shrink-0 rounded-full bg-fg"
                  role="img"
                  aria-label={t("sidebar.unread")}
                />
              )}
            </HoldButton>
          </div>
        ))}
        {list.length === 0 && (
          <p className="kin-rooms-none">
            <span aria-hidden="true">#</span>
            {t("sidebar.noRooms")}
          </p>
        )}
      </Fold>
      {nodes}
    </section>
  );
}

/** The rail's rooms: "#" with the members' faces under it. */
export function RoomsRail() {
  const { list, selected, unread, show } = useRoomState();
  const { openRoomMenu, nodes } = useRoomMenu();
  useRoomsRefresh();
  if (!list.length || !show) return null;
  return (
    <div className="kin-rail-rooms flex w-full flex-col items-center gap-0.5 border-t border-line pt-3 pb-1">
      {list.map((room) => (
        <HoldButton
          key={room.id}
          ref={enterOnce}
          type="button"
          onMenu={(point) => openRoomMenu(point, room)}
          onClick={() => selectRoom(room.id)}
          title={room.name}
          aria-label={label(room, unread(room))}
          aria-current={selected(room) ? "page" : undefined}
          className={clsx(
            "relative flex size-10 flex-col items-center justify-center gap-0.5 rounded-[12px]",
            selected(room) ? "bg-active" : "hover:bg-hover",
          )}
        >
          <span className="text-[15px] leading-4 font-semibold text-muted">#</span>
          <MemberFaces members={room.members} size={13} overlap={4} narrow />
          {unread(room) && (
            <span
              className="kin-room-dot kin-count absolute top-0.5 right-0.5 size-2 rounded-full bg-fg ring-2 ring-[var(--bg-sidebar)]"
              role="img"
              aria-label={t("sidebar.unread")}
            />
          )}
        </HoldButton>
      ))}
      {nodes}
    </div>
  );
}
