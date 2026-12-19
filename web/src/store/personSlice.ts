// The app run as a person (organizations stage 2, board "45 · Membro · …"): someone who came by an invite, whom the gatekeeper lets
// reach only their rooms, the event stream and their own account. Nothing here asks T3 or a route that is the owner's: the
// start reads the session (which already says which organizations they are in), then the rooms of the one in view. When
// the session says something took their access away (a role, a room, the organization), the app says so in words (see
// `AccessNotice`), instead of showing an empty page or an error.
import { setRoomDraftScope } from "../lib/roomDrafts";
import { api } from "../lib/api";
import { stopCacheWrites } from "../lib/threadCache";
import {
  ORG_COLORS,
  firstOrganization,
  keepTabOrganization,
  setOrganizationState,
  useOrganizations,
  type OrgColor,
  type Organization,
} from "../lib/kinbot/organizations";
import { setPersonMode } from "../lib/kinbot/people/mode";
import { whatChanged, type PersonSession, type SessionMembership } from "../lib/kinbot/people/model";
import { currentMembership, personState, usePerson } from "../lib/kinbot/people/personStore";
import { loadHome, fetchRoomRequests } from "../lib/kinbot/people/roomRequests";
import { liveOpen, startRoomLive } from "../lib/kinbot/people/roomLive";
import { applyLive, setRoomRequests } from "../lib/kinbot/people/roomLiveModel";
import { get, rescope, set, storeShared } from "./context";
import { startGatewayEvents } from "./events";
import { loadRoom, loadRooms, selectRoom } from "./roomsSlice";
import { openHome } from "./uiSlice";

type Member = PersonSession & { memberships: SessionMembership[] };

const colorOf = (color: string): OrgColor =>
  (ORG_COLORS as readonly string[]).includes(color) ? (color as OrgColor) : "teal";

/** A membership as the switcher's list wants an organization. */
const organizationOf = (membership: SessionMembership): Organization => ({
  id: membership.orgId,
  name: membership.name,
  personal: false,
  renamed: true,
  createdAt: "",
  color: colorOf(membership.color),
  logo: membership.logo,
  bots: 0,
  rooms: membership.roomIds.length,
});

/** Puts the person's organizations where the switcher and the room lists read them. The one in view stays when it still is theirs. */
export function applyMemberships(memberships: readonly SessionMembership[]) {
  const list = memberships.map(organizationOf);
  const rooms: Record<string, string> = {};
  for (const membership of memberships) for (const id of membership.roomIds) rooms[id] = membership.orgId;
  const before = useOrganizations.getState();
  const current = list.some((org) => org.id === before.current)
    ? before.current
    : (firstOrganization(list)?.id ?? null);
  setOrganizationState({ list, current, placement: { bots: {}, rooms } });
  keepTabOrganization(current);
  rescope();
}

/**
 * The start of the app for a person: no cache of this device (what a person sees is the organization's, and signing out must
 * leave nothing), no T3, no bots. Rooms and the stream of events are all there is to read.
 */
export function startPerson(person: Member) {
  setPersonMode(true);
  setRoomDraftScope(person.id); // what they write is theirs, not the next person's at this browser
  stopCacheWrites(); // a person's rooms are never kept on the device
  storeShared.forgetting = true;
  usePerson.setState({ person, access: person.memberships.length ? null : { kind: "none" } });
  applyMemberships(person.memberships);
  set({ auth: "ready", settings: null, connection: "open", shellPending: false });
  void loadRooms().catch(() => {});
  void loadHome(); // Início's unread and Needs you, as the gateway counts them for this person
  startPersonEvents();
}

let streaming = false;
/** The room in view and what its bots wait on, read once (the live channel keeps them after that). */
function readOpenRoom() {
  const id = get().selectedRoom;
  if (!id) return;
  void loadRoom(id, true);
  void fetchRoomRequests(id).then((list) => setRoomRequests(id, list));
}
const resync = (reconnected: boolean) => {
  void refreshPerson();
  void loadHome();
  // While the live channel is open it keeps the room in view: a rooms event is not a reason to read it again.
  if (reconnected || !liveOpen()) readOpenRoom();
};

/**
 * Looks at a room: the live channel (`GET /api/room-live`) is open for as long as the returned function isn't called. It puts what
 * happens in the room in view (a message, each bot's part of an answer, what the bots wait on) where the page reads it, so nothing
 * asks the gateway again; a room given, taken or changed, and a gap, are read once.
 */
export function followPersonRoom(): () => void {
  return startRoomLive({
    onEvent: (event) => {
      switch (event.type) {
        case "turn":
        case "reply": {
          const view = get().roomView;
          if (!view || view.id !== event.roomId) return;
          const applied = applyLive(view, event);
          set({ roomView: applied.room });
          if (applied.resync) void loadRoom(view.id, true);
          return;
        }
        case "requests":
          setRoomRequests(event.roomId, event.requests);
          void loadHome(); // what is Needs you's changed with it
          return;
        case "room":
          void refreshPerson();
          void loadRooms().catch(() => {});
          if (event.access === "changed" && get().selectedRoom === event.roomId) void loadRoom(event.roomId, true);
          return;
        case "resync":
          if (get().selectedRoom === event.roomId) {
            void loadRoom(event.roomId, true);
            void fetchRoomRequests(event.roomId).then((list) => setRoomRequests(event.roomId, list));
          }
          return;
        case "end":
          void refreshPerson();
          return;
        default:
      }
    },
    onReconnect: readOpenRoom,
    onClosed: () => void refreshPerson(),
  });
}

function startPersonEvents() {
  if (streaming) return;
  streaming = true;
  startGatewayEvents({
    onBots: () => {},
    onMachines: () => {},
    onMcp: () => {},
    onRooms: () => resync(false),
    onReconnect: () => resync(true),
    // The gateway ends a device's streams the moment its access ends: a closed stream is worth one question.
    onClosed: () => void refreshPerson(),
  });
}

let reading: Promise<void> | null = null;

/**
 * Asks the session who the person is now and what they are in. A change is said, once: an organization taken away (the one in
 * view, else a note), a room taken away from the one they were looking at, or the whole session over.
 */
export function refreshPerson(): Promise<void> {
  if (reading) return reading;
  reading = (async () => {
    const session = await api.session().catch(() => null);
    const before = personState().person;
    if (!session || !before) return; // no connection says nothing
    const view = currentMembership();
    if (!session.authenticated) {
      usePerson.setState({
        access: { kind: "ended", orgName: view?.name ?? "" },
      });
      return;
    }
    const now = session.person;
    if (!now || now.role !== "person") return;
    const memberships = now.memberships ?? [];
    const change = whatChanged(before.memberships, memberships);
    const person = { ...now, memberships };
    usePerson.setState({ person });
    applyMemberships(memberships);
    const inView = view?.orgId;
    const goneInView = change.goneOrgs.find((org) => org.orgId === inView) ?? null;
    if (goneInView || (memberships.length === 0 && change.goneOrgs.length)) {
      const gone = goneInView ?? change.goneOrgs[0]!;
      const stays = memberships[0];
      usePerson.setState({
        access: {
          kind: "org",
          orgName: gone.name,
          stays: stays ? { orgId: stays.orgId, name: stays.name } : null,
        },
      });
      return;
    }
    const open = get().selectedRoom;
    const lost = open ? change.goneRooms.find((room) => room.roomId === open) : null;
    if (lost) {
      const name = get().roomView?.id === open ? get().roomView!.name : (get().allRooms[open!]?.name ?? "");
      const here = memberships.find((membership) => membership.orgId === lost.orgId);
      const nextId = here?.roomIds[0] ?? null;
      usePerson.setState({
        access: {
          kind: "room",
          roomName: name,
          next: nextId ? { id: nextId, name: get().allRooms[nextId]?.name ?? "" } : null,
        },
      });
    }
    if (change.goneRooms.length || change.newRooms.length || change.roleChanged) void loadRooms().catch(() => {});
  })().finally(() => {
    reading = null;
  });
  return reading;
}

/** "Open the Personal": the other organization they still have, from the screen that says they lost one. */
export function acceptAccessNotice(openOrg?: string) {
  const notice = usePerson.getState().access;
  usePerson.setState({ access: null });
  if (notice?.kind === "room") {
    if (notice.next) selectRoom(notice.next.id);
    else openHome();
    return;
  }
  if (openOrg) void switchPersonOrganization(openOrg);
}

/** Opens another organization of theirs: nothing is asked of the gateway, they are the same session. */
export async function switchPersonOrganization(id: string) {
  if (useOrganizations.getState().current === id) return;
  setOrganizationState({ current: id, switching: true });
  keepTabOrganization(id);
  rescope();
  openHome();
  await loadRooms().catch(() => {});
  setOrganizationState({ switching: false });
}

export function resetPersonSliceForTest() {
  streaming = false;
  reading = null;
}
