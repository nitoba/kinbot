// The sidebar of someone invited (option A of board section 45, "mesmo app, enxuto"): the same sidebar, with what is theirs: the
// organizations they are in, Início, Needs you, and the rooms they were given. No Bots, All chats, Work or Bot map, and
// Routines only for a role that manages them. The account row opens Settings, which holds their account and how the app looks (and what
// their role runs there). On a phone it is the menu (board "45 · Celular · Menu da Ana").
import { HoldButton, Menu, type MenuItem, type MenuPoint } from "../../ui";
import { roomReadItem } from "../../Rooms";
import { clsx } from "clsx";
import { useEffect, useState } from "react";
import { BellIcon, CalendarClockIcon, HashIcon, HomeIcon, SettingsIcon } from "../../../icons";
import { GroupAvatar } from "../../Avatar";
import { t } from "../../../lib/i18n";
import { mayOpenPage, permissionsOf } from "../../../lib/kinbot/people/model";
import { roomUnread } from "../../../lib/kinbot/roomUnread";
import { useMembership } from "../../../lib/kinbot/people/personStore";
import { loadRooms, openHome, openNeeds, openRoutines, openSettings, selectRoom, useApp } from "../../../store";
import { NavRow } from "../NavRow";
import { SidebarBrand } from "../SidebarBrand";
import { OrgSwitcher } from "../Organizations";
import { PersonBadge, roleName } from "./PeopleParts";
import { usePerson } from "../../../lib/kinbot/people/personStore";
import type { RoomSummary } from "../../../lib/rooms";
import { homeUnread, useHome } from "../../../lib/kinbot/people/roomRequests";
import { PrivateSection } from "./PrivateSection";

/** How many things wait for the person in the rooms in view (`GET /api/home`'s Needs you). */
export function useWaiting(): number {
  const needs = useHome((state) => state.home?.needs);
  const rooms = useApp((state) => state.rooms);
  // A private chat's approval has no room here: it is the admin's to answer, and still waits for them.
  return needs?.filter((need) => need.private || rooms[need.roomId]).length ?? 0;
}

export function PersonSidebar({ wide = false }: { wide?: boolean }) {
  const page = useApp((state) => state.page);
  const width = useApp((state) => state.sidebarWidth);
  const rooms = useApp((state) => state.rooms);
  const selected = useApp((state) => state.selectedRoom);
  const seen = useApp((state) => state.roomSeen);
  const waiting = useWaiting();
  const home = useHome((state) => state.home);
  const membership = useMembership();
  const person = usePerson((state) => state.person);

  // A room they were not in an hour ago can appear (or go): the list is read again now and then, as the owner's is.
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") void loadRooms().catch(() => {});
    };
    const timer = setInterval(refresh, 30_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);

  const list = Object.values(rooms).toSorted(
    (a, b) =>
      (b.lastActivityAt ?? b.lastTurnAt ?? "").localeCompare(a.lastActivityAt ?? a.lastTurnAt ?? "") ||
      a.name.localeCompare(b.name),
  );
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const open = (room: RoomSummary) => page === "room" && selected === room.id;
  return (
    <aside
      data-person-sidebar=""
      aria-label={t("sidebar.navigation")}
      className={clsx("bot-sidebar flex h-full shrink-0 flex-col bg-sidebar", wide ? "mobile-home w-full" : "py-1.5")}
      style={wide ? undefined : { width }}
    >
      {wide ? (
        <div className="sidebar-header flex h-[52px] shrink-0 items-center px-4">
          <h1 className="font-display text-[20px] font-semibold">{t("people.menu.title")}</h1>
        </div>
      ) : (
        <SidebarBrand>{null}</SidebarBrand>
      )}
      {!wide && <OrgSwitcher />}
      <div className="bot-list scroll-thin min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {wide && <OrgSwitcher inline />}
        <nav aria-label={t("sidebar.navigation")} className={wide ? "kin-nav-tiles" : undefined}>
          <NavRow icon={HomeIcon} label={t("home.title")} large={wide} current={page === "home"} onClick={openHome} />
          <NavRow
            icon={BellIcon}
            label={t("needs.title")}
            large={wide}
            warn={waiting > 0}
            count={{ value: waiting, tone: "warn" }}
            description={waiting > 0 ? t("people.sidebar.waiting", { count: waiting }) : undefined}
            current={page === "needs"}
            onClick={() => openNeeds()}
          />
          {membership && mayOpenPage("routines", permissionsOf(membership)) && (
            <NavRow
              icon={CalendarClockIcon}
              label={t("routines.title")}
              large={wide}
              current={page === "routines"}
              onClick={() => openRoutines()}
            />
          )}
        </nav>
        <div className="room-list mb-2">
          <div className="bot-section-title flex h-7 items-center px-2.5 text-[12.5px] text-muted">
            <HashIcon size={12} aria-hidden="true" />
            <span className="ml-1.5 flex-1">{t("sidebar.rooms")}</span>
          </div>
          {list.map((room) => (
            <PersonRoomRow
              key={room.id}
              room={room}
              selected={open(room)}
              unread={!open(room) && (homeUnread(home, room.id) ?? roomUnread(room, seen[room.id], false))}
              large={wide}
              onMenu={(point) => {
                point.preventDefault();
                setMenu({ x: point.clientX, y: point.clientY, items: [roomReadItem(room)] });
              }}
            />
          ))}
          {menu && <Menu {...menu} onClose={() => setMenu(null)} />}
          {list.length === 0 && (
            <p className="section-empty px-2.5 py-2 text-[13px] text-muted">{t("people.sidebar.noRooms")}</p>
          )}
        </div>
        <PrivateSection large={wide} />
      </div>
      {person && (
        <button
          type="button"
          className="people-account"
          aria-label={t("people.sidebar.account", { name: person.name })}
          aria-current={page === "settings" ? "page" : undefined}
          onClick={() => openSettings(null)}
        >
          <PersonBadge name={person.name} color={person.color} size={32} />
          <span className="people-account-copy">
            <b>{person.name}</b>
            {membership && (
              <span>
                {membership.roleName ?? roleName(membership.role)} · {membership.name}
              </span>
            )}
          </span>
          <SettingsIcon size={16} aria-hidden="true" className="text-muted" />
        </button>
      )}
    </aside>
  );
}

function PersonRoomRow({
  room,
  selected,
  unread,
  large,
  onMenu,
}: {
  onMenu: (point: MenuPoint) => void;
  room: RoomSummary;
  selected: boolean;
  unread: boolean;
  large: boolean;
}) {
  const preview = room.running
    ? t("roomList.answering")
    : room.lastText?.trim() || t("people.room.bots", { count: room.members.length });
  return (
    <HoldButton
      data-unread-room={room.id}
      onMenu={onMenu}
      onClick={() => selectRoom(room.id)}
      aria-current={selected ? "page" : undefined}
      aria-label={t("roomList.openRoom", { name: room.name, unread: unread ? t("roomList.unread") : "" })}
      className={clsx(
        "bot-row flex min-h-11 w-full items-center gap-3 rounded-[10px] px-2 py-[9px] text-left transition-colors",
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
      <span className="min-w-0 flex-1">
        <span className="bot-row-name block truncate text-[13.5px] leading-5 text-fg">{room.name}</span>
        <span className="bot-row-preview block truncate text-[12.5px] leading-[18px] text-muted">{preview}</span>
      </span>
    </HoldButton>
  );
}
