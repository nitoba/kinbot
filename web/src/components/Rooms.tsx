import { inPersonMode } from "../lib/kinbot/people/mode";
import { homeUnread, useHome } from "../lib/kinbot/people/roomRequests";
import { setUnread } from "../lib/kinbot/unread";
import { CheckCheckIcon, MessageSquareDotIcon } from "../icons";
import { useEffect, useMemo, useState } from "react";
import clsx from "clsx";
import {
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  EllipsisIcon,
  FolderIcon,
  FolderInputIcon,
  FolderPlusIcon,
  MessageSquareIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  TrashIcon,
  UsersIcon,
} from "../icons";
import { GroupAvatar } from "./Avatar";
import { HoldButton, Menu, Modal, Pill, Spinner, type MenuItem, type MenuPoint } from "./ui";
import { RoomRoutinesNote } from "./kinbot/RoomRoutinesNote"; // what a deleted room does to its routines
import { useGrowth } from "../lib/kinbot/sidebarGrowth";
import { loadRooms, openDialog, removeRoom, saveRoom, saveSettings, selectRoom, toast, useApp } from "../store";
import { type RoomSummary } from "../lib/rooms";
import { copyText } from "../lib/t3";
import { availableSections } from "../lib/sections";
import { roomUnread } from "../lib/kinbot/roomUnread";
import { t } from "../lib/i18n";

const COLLAPSED_KEY = "kinbot.rooms.collapsed";

/** A broken or absent value is not worth crashing the sidebar over. */
function readCollapsed(): Record<string, boolean> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "{}");
    return parsed && typeof parsed === "object" ? (parsed as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

/** The room row menu, shared by the normal sidebar and the compact one. */
/** "Mark as unread", or as read when it has news: the same in the owner's menu of a room and in a person's. */
export function roomReadItem(room: RoomSummary): MenuItem {
  const { roomSeen } = useApp.getState();
  const news = inPersonMode() ? homeUnread(useHome.getState().home, room.id) : undefined;
  const unread = news ?? roomUnread(room, roomSeen[room.id], false);
  return {
    label: unread ? t("words.markRead") : t("words.markUnread"),
    icon: unread ? <CheckCheckIcon size={14} /> : <MessageSquareDotIcon size={14} />,
    ...(unread ? {} : { detail: t("unread.key") }),
    onSelect: () => void setUnread({ room: room.id }, !unread),
  };
}

export function useRoomMenu() {
  // The sidebar draws the rooms and keeps this menu
  const settings = useApp((s) => s.settings);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [deleting, setDeleting] = useState<RoomSummary | null>(null);
  const [busy, setBusy] = useState(false);

  const openRoomMenu = (point: MenuPoint, room: RoomSummary) => {
    point.preventDefault();
    const { bots, rooms } = useApp.getState();
    const sections = availableSections(settings?.sections, bots, rooms);
    const fail = (error: unknown) => toast(error instanceof Error ? error.message : t("roomList.updateFailed"));
    const move = (section: string | null) => {
      void saveRoom(room.id, { section }).catch(fail);
    };
    setMenu({
      x: point.clientX,
      y: point.clientY,
      items: [
        { label: t("words.open"), icon: <MessageSquareIcon size={14} />, onSelect: () => selectRoom(room.id) },
        {
          label: t("words.editRoom"),
          icon: <PencilIcon size={14} />,
          onSelect: () => openDialog({ kind: "room", id: room.id }),
        },
        {
          label: room.pinned ? t("words.unpin") : t("words.pinTop"),
          icon: room.pinned ? <PinOffIcon size={14} /> : <PinIcon size={14} />,
          onSelect: () => {
            void saveRoom(room.id, { pinned: !room.pinned }).catch(fail);
          },
        },
        roomReadItem(room),
        {
          label: t("words.moveTo"),
          icon: <FolderIcon size={14} />,
          items: [
            ...sections.map((name) => ({
              label: name,
              icon: room.section === name ? <CheckIcon size={14} /> : <FolderInputIcon size={14} />,
              onSelect: () => move(name),
            })),
            {
              label: t("words.noSection"),
              icon: <FolderInputIcon size={14} />,
              disabled: !room.section,
              onSelect: () => move(null),
            },
            {
              label: t("words.newSection"),
              icon: <FolderPlusIcon size={14} />,
              onSelect: () => {
                const name = prompt(t("words.sectionName"))?.trim();
                if (!name) return;
                void (async () => {
                  if (!sections.includes(name)) await saveSettings({ sections: [...sections, name] });
                  await saveRoom(room.id, { section: name });
                })().catch(fail);
              },
            },
          ],
        },
        {
          label: t("words.copyLink"),
          icon: <CopyIcon size={14} />,
          onSelect: () => {
            void copyText(`${location.origin}/?room=${room.id}`).then(
              () => toast(t("roomList.linkCopied")),
              () => toast(t("roomList.linkFailed")),
            );
          },
        },
        "divider",
        {
          label: t("words.deleteRoom"),
          icon: <TrashIcon size={14} />,
          danger: true,
          onSelect: () => setDeleting(room),
        },
      ],
    });
  };

  const destroy = async () => {
    if (!deleting || busy) return;
    setBusy(true);
    try {
      const result = await removeRoom(deleting.id);
      const failed = result.threads.failed.length;
      toast(
        result.threads.unlinked
          ? t("rooms.deletedUnlinked", { count: result.threads.unlinked })
          : failed > 0
            ? t("rooms.deletedThreadsLeft", { count: failed })
            : result.threads.deleted > 0
              ? t("rooms.deletedWithThreads", { count: result.threads.deleted })
              : t("words.roomDeleted"),
      );
      setDeleting(null);
    } catch (error) {
      toast(error instanceof Error ? error.message : t("words.deleteRoomFailed"));
    } finally {
      setBusy(false);
    }
  };

  const nodes = (
    <>
      {menu && <Menu {...menu} onClose={() => setMenu(null)} />}
      {deleting && (
        <Modal
          onClose={() => {
            if (!busy) setDeleting(null);
          }}
          className="w-[340px]"
        >
          <div className="p-5 text-[16px]">{t("roomList.deleteAsk", { name: deleting.name })}</div>
          <p className="px-5 pb-2 text-[13px] text-muted">{t("roomList.deleteText")}</p>
          <RoomRoutinesNote
            roomId={deleting.id}
            className="mx-5 mb-2 flex flex-col gap-1.5 rounded-xl bg-warn-bg px-3 py-2.5 text-[13px] text-warn-text"
          />
          <div className="flex justify-end gap-3 p-4">
            <Pill variant="ghost" disabled={busy} onClick={() => setDeleting(null)}>
              {t("words.cancel")}
            </Pill>
            <Pill variant="danger" disabled={busy} onClick={() => void destroy()}>
              {busy && <Spinner />} {t("words.delete")}
            </Pill>
          </div>
        </Modal>
      )}
    </>
  );

  return { openRoomMenu, nodes };
}

/** The sidebar section: pinned rooms first, then the same sections the Bots use. */
export function RoomsSection({ large = false }: { large?: boolean }) {
  const rooms = useApp((s) => s.rooms);
  const settings = useApp((s) => s.settings);
  const selectedRoom = useApp((s) => s.selectedRoom);
  const page = useApp((s) => s.page);
  const roomSeen = useApp((s) => s.roomSeen);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(readCollapsed);
  const { openRoomMenu, nodes: roomMenu } = useRoomMenu();
  const grown = useGrowth("rooms", page === "room");

  // Rooms that aren't open still get replies: refresh the list now and then so their unread dot
  // and "answering" state don't wait for a reload.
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
  // Folding is a view preference: it survives a reload like the sidebar width does.
  useEffect(() => {
    try {
      localStorage.setItem(COLLAPSED_KEY, JSON.stringify(collapsed));
    } catch {
      /* private mode */
    }
  }, [collapsed]);

  const { pinned, groups, empty, total } = useMemo(() => {
    const all = Object.values(rooms).sort(
      (a, b) =>
        (b.lastActivityAt ?? b.lastTurnAt ?? "").localeCompare(a.lastActivityAt ?? a.lastTurnAt ?? "") ||
        a.name.localeCompare(b.name),
    );
    const pinnedRooms = all.filter((room) => room.pinned);
    const rest = all.filter((room) => !room.pinned);
    const order = [...(settings?.sections ?? [])];
    for (const room of rest) if (room.section && !order.includes(room.section)) order.push(room.section);
    const grouped = order
      .map((name) => ({ name, rooms: rest.filter((room) => room.section === name) }))
      .filter((group) => group.rooms.length > 0);
    const unassigned = rest.filter((room) => !room.section || !order.includes(room.section));
    if (unassigned.length) grouped.push({ name: grouped.length ? t("words.unassigned") : "", rooms: unassigned });
    return { pinned: pinnedRooms, groups: grouped, empty: all.length === 0, total: all.length };
  }, [rooms, settings?.sections]);

  const selected = (room: RoomSummary) => page === "room" && selectedRoom === room.id;
  const unread = (room: RoomSummary) => roomUnread(room, roomSeen[room.id], selected(room)); // Only what is for the person
  const fold = (key: string) => setCollapsed((current) => ({ ...current, [key]: !current[key] }));
  // Rooms come into the sidebar with the first one (the list above keeps loading, so the first one is found).
  if (!grown.show) return null;

  return (
    <div className="room-list mb-2">
      <div className="bot-section-title group flex h-7 items-center px-2.5 text-[12.5px] text-muted hover:text-fg">
        <button
          type="button"
          onClick={() => fold("rooms")}
          aria-expanded={!collapsed.rooms}
          aria-label={t("rooms.sidebarCount", { count: total })}
          className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left"
        >
          <UsersIcon size={12} />
          <span className="flex-1">{t("sidebar.rooms")}</span>
          {collapsed.rooms && <span className="section-count">{total}</span>}
          <ChevronDownIcon
            size={12}
            className={clsx(
              "section-chevron opacity-0 transition group-hover:opacity-100",
              collapsed.rooms && "-rotate-90",
            )}
          />
        </button>
      </div>
      {!collapsed.rooms && (
        <>
          {pinned.map((room) => (
            <RoomRow
              key={room.id}
              room={room}
              selected={selected(room)}
              unread={unread(room)}
              large={large}
              onMenu={openRoomMenu}
            />
          ))}
          {groups.map((group) => {
            const key = `section:${group.name}`;
            return (
              <div key={group.name || "_"} className="mb-1">
                {group.name && (
                  <button
                    type="button"
                    onClick={() => fold(key)}
                    aria-expanded={!collapsed[key]}
                    aria-label={t("rooms.groupCount", { name: group.name, count: group.rooms.length })}
                    className="group flex h-7 w-full items-center gap-1 px-2.5 text-[12px] text-muted hover:text-fg"
                  >
                    <span className="min-w-0 flex-1 truncate text-left">{group.name}</span>
                    {collapsed[key] && <span className="section-count">{group.rooms.length}</span>}
                    <ChevronDownIcon
                      size={12}
                      className={clsx(
                        "section-chevron opacity-0 transition group-hover:opacity-100",
                        collapsed[key] && "-rotate-90",
                      )}
                    />
                  </button>
                )}
                {!collapsed[key] &&
                  group.rooms.map((room) => (
                    <RoomRow
                      key={room.id}
                      room={room}
                      selected={selected(room)}
                      unread={unread(room)}
                      large={large}
                      onMenu={openRoomMenu}
                    />
                  ))}
              </div>
            );
          })}
          {empty && <p className="section-empty px-2.5 py-2 text-[13px] text-muted">{t("sidebar.noRooms")}</p>}
        </>
      )}
      {roomMenu}
    </div>
  );
}

function RoomRow({
  room,
  selected,
  unread,
  large,
  onMenu,
}: {
  room: RoomSummary;
  selected: boolean;
  unread: boolean;
  large: boolean;
  onMenu: (point: MenuPoint, room: RoomSummary) => void;
}) {
  const preview = room.running
    ? t("roomList.answering")
    : room.queued > 0
      ? t("roomList.queued", { count: room.queued })
      : room.lastText?.trim() ||
        t("roomList.bots", {
          count: room.members.length,
          mode: room.mode === "roundtable" ? t("words.roundtable") : t("words.panel"),
        });
  return (
    <div className="relative">
      <HoldButton
        onMenu={(point) => onMenu(point, room)}
        onClick={() => selectRoom(room.id)}
        aria-current={selected ? "page" : undefined}
        aria-label={t("roomList.openRoom", { name: room.name, unread: unread ? t("roomList.unread") : "" })}
        className={clsx(
          "bot-row flex w-full items-center gap-3 rounded-[10px] px-2 py-[9px] text-left transition-colors",
          selected ? "bg-active" : "hover:bg-hover",
        )}
      >
        <span className="relative shrink-0">
          <GroupAvatar members={room.members} size={large ? 44 : 36} />
          {unread && (
            <span
              className="absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full bg-[var(--attention)] ring-2 ring-[var(--bg-sidebar)]"
              aria-hidden="true"
            />
          )}
        </span>
        <span className="min-w-0 flex-1 pr-7">
          <span className="bot-row-name block truncate text-[13.5px] leading-5 text-fg">{room.name}</span>
          <span className="bot-row-preview flex min-w-0 items-center gap-1.5 text-[12.5px] leading-[18px] text-muted">
            <span className="min-w-0 truncate">{preview}</span>
          </span>
        </span>
      </HoldButton>
      <button
        aria-label={t("words.optionsFor", { name: room.name })}
        title={t("words.optionsFor", { name: room.name })}
        onClick={(event) => onMenu(event, room)}
        className="room-options absolute top-1/2 right-1 grid size-8 -translate-y-1/2 place-items-center rounded-full text-muted after:absolute after:-inset-1.5 hover:bg-hover"
      >
        <EllipsisIcon size={16} />
      </button>
    </div>
  );
}

/** The compact sidebar's room avatars, after the Bot avatars. */
export function RoomsCompact() {
  const rooms = useApp((s) => s.rooms);
  const selectedRoom = useApp((s) => s.selectedRoom);
  const page = useApp((s) => s.page);
  const roomSeen = useApp((s) => s.roomSeen);
  const { openRoomMenu, nodes: roomMenu } = useRoomMenu();

  useEffect(() => {
    void loadRooms().catch(() => {});
  }, []);

  const list = Object.values(rooms).sort(
    (a, b) =>
      (b.lastActivityAt ?? b.lastTurnAt ?? "").localeCompare(a.lastActivityAt ?? a.lastTurnAt ?? "") ||
      a.name.localeCompare(b.name),
  );
  if (!list.length) return null;
  const selected = (room: RoomSummary) => page === "room" && selectedRoom === room.id;
  const unread = (room: RoomSummary) => roomUnread(room, roomSeen[room.id], selected(room)); // Only what is for the person
  return (
    <div className="flex w-full flex-col items-center gap-2 border-t border-line pt-3 pb-1">
      {list.map((room) => (
        <HoldButton
          key={room.id}
          type="button"
          onMenu={(point) => openRoomMenu(point, room)}
          onClick={() => selectRoom(room.id)}
          title={room.name}
          aria-label={t("roomList.openRoom", { name: room.name, unread: unread(room) ? t("roomList.unread") : "" })}
          aria-current={selected(room) ? "page" : undefined}
          className={clsx(
            "relative grid size-[54px] place-items-center rounded-[14px]",
            selected(room) ? "bg-active" : "hover:bg-hover",
          )}
        >
          <GroupAvatar members={room.members} size={36} />
          {unread(room) && (
            <span
              className="absolute right-2 bottom-2 size-2.5 rounded-full bg-[var(--attention)] ring-2 ring-[var(--bg-sidebar)]"
              aria-hidden="true"
            />
          )}
        </HoldButton>
      ))}
      {roomMenu}
    </div>
  );
}
