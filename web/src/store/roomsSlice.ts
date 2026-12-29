import { keepParts } from "../lib/sameParts";
import { forgetRoomAside } from "../lib/kinbot/composerField";
import { revokeAssetHandles } from "../lib/assetCopies";
import { clearRoomDraft } from "../lib/roomDrafts";
import { inPersonMode } from "../lib/kinbot/people/mode";
import { markHomeSeen, markHomeUnread } from "../lib/kinbot/people/roomRequests";
import { isPrivateId, viewPrivate } from "../lib/kinbot/people/privateChats";
import {
  createRoom as createRoomApi,
  deleteRoom as deleteRoomApi,
  fetchRoom,
  fetchRooms,
  putRoomFolder,
  resetRoom as resetRoomApi,
  sendRoomMessage as sendRoomMessageApi,
  stopRoom as stopRoomApi,
  updateRoom as updateRoomApi,
  type CreateRoomInput,
  type RoomSummary,
  type RoomTurn,
  type RoomView,
  type UpdateRoomInput,
} from "../lib/rooms";
import { deletedRecords, forgetRoom, readRoom, readRooms, writeRoom, writeRooms } from "../lib/threadCache";
import {
  deadline,
  dropRoom,
  GATEWAY_PATIENCE_MS,
  get,
  patchRoom,
  roomsState,
  set,
  storeShared,
  useApp,
  roomsRecord,
  type Attachment,
} from "./context";
import { forgetThreadCopy } from "./threadsSlice";
import { noteSeen } from "../lib/kinbot/roomUnread";
import { lastAttentionAt } from "../../../shared/room-attention.mts";
import { runningWork } from "../../../shared/long-work.mts";
import { t } from "../lib/i18n.ts";
import { claimTabOrganization } from "../lib/kinbot/organizations"; // (#306)

export function noteRoomMembers(room: RoomView) {
  for (const member of [...(room.members ?? []), ...(room.formerMembers ?? [])]) {
    if (typeof member.threadId === "string" && member.threadId) storeShared.roomOfThread.set(member.threadId, room.id);
  }
}

export function stopRoomPoll() {
  // Room updates arrive via /api/events SSE; kept for callers that clean up on navigation.
}

/**
 * The sidebar's room list: what this device kept answers first, the gateway refreshes behind it.
 * A phone that cannot reach the network does not hold the list until a request times out.
 */
export async function loadRooms() {
  await hydrateRooms();
  const fetched = await fetchRooms(deadline(GATEWAY_PATIENCE_MS)).catch(() => null);
  if (!fetched) return Object.values(get().rooms);
  // A list fetched before a room was deleted (in this tab or another) must not bring it back.
  const tombstoned = await deletedRecords(fetched.map((room) => `room:${room.id}`));
  const list = fetched.filter((room) => !storeShared.deletedRooms.has(room.id) && !tombstoned.has(`room:${room.id}`));
  set(roomsState(list));
  void writeRooms(list);
  return list;
}

/** Paints the kept list once, before any request: a cold start with no network still names the rooms. */
export async function hydrateRooms() {
  if (Object.keys(get().allRooms).length) return;
  const saved = await readRooms().catch(() => null);
  if (!saved || Object.keys(get().allRooms).length) return;
  // Another tab may have deleted a room after this list was saved.
  const gone = await deletedRecords(saved.map((room) => `room:${room.id}`));
  const kept = saved.filter((room) => !gone.has(`room:${room.id}`) && !storeShared.deletedRooms.has(room.id));
  if (Object.keys(get().allRooms).length) return;
  set(roomsState(kept));
}

/** Everything the room view renders; an identical room must not replace the object. */
/** What a person's view adds to a turn: the replies (their words and how the bots stand) and the files. */
function replyFingerprint(turn: RoomView["turns"][number]): string {
  return [
    (turn.attachments ?? []).map((file) => file.id).join(","),
    (turn.replies ?? [])
      .map(
        (reply) =>
          `${reply.slug}/${reply.status}/${reply.text.length}/${reply.at ?? ""}/${reply.files.length}/${JSON.stringify(reply.progress)}`,
      )
      .join(";"),
  ].join("~");
}

function roomFingerprint(room: RoomView): string {
  return [
    room.name,
    room.description,
    room.section ?? "",
    String(room.pinned),
    JSON.stringify(room.settings),
    JSON.stringify([room.folder ?? null, room.folderOff ?? null]),
    room.members.map((member) => `${member.slug}:${member.threadId}:${member.status}:${member.lastTurnAt}`).join(","),
    (room.formerMembers ?? []).map((member) => `${member.slug}:${member.threadId}`).join(","),
    room.turns
      .map(
        (turn) =>
          `${turn.id}:${turn.status}:${turn.runs.map((run) => `${run.slug}:${run.runId}:${run.status ?? ""}:${run.late ?? ""}:${(run.work ?? []).map((work) => `${work.id}${work.stopping ?? ""}${work.end ?? ""}`).join()}`).join("+")}:${turn.cut?.at ?? ""}:${replyFingerprint(turn)}`,
      )
      .join(","),
  ].join("|");
}

function roomActivity(room: RoomView): string | null {
  return (
    [room.turns.at(-1)?.at ?? null, ...room.members.map((member) => member.lastTurnAt)]
      .filter((at): at is string => !!at)
      .sort()
      .at(-1) ?? null
  );
}

// The unread dot follows what is for the person (shared/room-attention.mts), the same rule the gateway's list uses.
const roomAttention = (room: RoomView) => lastAttentionAt(room.turns);

function summaryPatch(room: RoomView, existing: RoomSummary): RoomSummary {
  const lastTurn = room.turns.at(-1);
  return {
    ...existing,
    id: room.id,
    name: room.name,
    description: room.description,
    section: room.section,
    pinned: room.pinned,
    mode: room.settings.mode,
    members: room.members,
    lastTurnAt: lastTurn?.at ?? existing.lastTurnAt,
    lastActivityAt: roomActivity(room) ?? existing.lastActivityAt,
    lastAttentionAt: roomAttention(room),
    lastText: room.turns.findLast((turn) => !turn.woke)?.text.slice(0, 80) ?? room.description,
    queued: room.turns.filter((turn) => turn.status === "queued").length,
    running: room.turns.some((turn) => turn.status === "running"),
    work: runningWork(room.turns),
  };
}

// What was seen before this visit, for the channel's "New since" divider. Only the paths that open the room call it.
const openSeen = (id: string) => noteSeen(id, get().roomSeen[id]);

/** A room marked unread while it is open, with the news it had: it stays unread until it is opened again, or more comes. */
let leftUnread: { id: string; at: string | null } | null = null;

function saveSeen(roomSeen: Record<string, string>) {
  try {
    localStorage.setItem("kinbot.rooms.seen", JSON.stringify(roomSeen));
  } catch {
    /* private mode */
  }
  set({ roomSeen });
}

/** Marks a room unread: its last news is to read again. Whether there was any. */
export async function markRoomUnread(id: string): Promise<boolean> {
  const room = get().rooms[id];
  const last = room && (room.lastAttentionAt === undefined ? room.lastActivityAt : room.lastAttentionAt);
  if (inPersonMode()) await markHomeUnread(id);
  else if (!last) return false;
  leftUnread = { id, at: last ?? null };
  const before = Date.parse(last ?? "") - 1;
  if (Number.isFinite(before)) saveSeen({ ...get().roomSeen, [id]: new Date(before).toISOString() });
  return true;
}

/** `refreshed`: the open room was read again, rather than opened. */
export function markRoomSeen(id: string, refreshed = false) {
  if (refreshed && leftUnread?.id === id && leftUnread.at === (get().rooms[id]?.lastAttentionAt ?? null)) return;
  if (leftUnread?.id === id) leftUnread = null;
  const roomSeen = { ...get().roomSeen, [id]: new Date().toISOString() };
  saveSeen(roomSeen);
  if (inPersonMode()) markHomeSeen(id); // the gateway keeps what a person saw (Início's unread), not this device
}

// Requests for a room overlap (opening it, a `rooms` event, the online resync); an answer from a request
// that started before one already applied is older than what is on screen.
let roomRequests = 0;
const appliedRoomRequest = new Map<string, number>();

export async function loadRoom(id: string, quiet = false) {
  const request = ++roomRequests;
  const superseded = () => (appliedRoomRequest.get(id) ?? 0) > request;
  try {
    let room = await fetchRoom(id, deadline(GATEWAY_PATIENCE_MS));
    if (get().selectedRoom !== id || superseded()) return;
    // An answer that left before the room was found deleted is older than the deletion.
    if (storeShared.deletedRooms.has(id) || get().roomGone || (await deletedRecords([`room:${id}`])).size) return;
    if (get().selectedRoom !== id || storeShared.deletedRooms.has(id) || get().roomGone || superseded()) return;
    appliedRoomRequest.set(id, request);
    const previous = get().roomView?.id === id ? get().roomView : null;
    noteRoomMembers(room);
    // An identical room must not re-render the page.
    // A saved copy is always replaced by the first live answer: its fingerprint does not cover everything it shows.
    if (previous && !get().roomStale && roomFingerprint(previous) === roomFingerprint(room)) {
      if (!quiet && get().roomError) set({ roomError: null });
      return;
    }
    room = keepParts(previous, room); // the turns that say the same stay the objects on screen
    set((s) => ({
      roomView: room,
      roomStale: false,
      roomMissing: false,
      roomGone: false,
      roomError: null,
      // Keep the sidebar row in step without another list request.
      ...patchRoom(s, room.id, (summary) => summaryPatch(room, summary)),
    }));
    // A reply that arrives while the room is open has been seen; leaving the room must not mark
    // the row unread for something the user just read.
    if (get().selectedRoom === id) markRoomSeen(id, true);
    void writeRoom(room);
  } catch (error) {
    if (get().selectedRoom !== id || superseded()) return;
    // Deleted on another device: the copy is not a way back in, and retrying will not bring it back.
    if ((error as { status?: number })?.status === 404 && !get().roomGone) {
      stopRoomPoll();
      void forgetRoomCopy(id);
      set((s) => ({
        ...dropRoom(s, id),
        roomView: null,
        roomStale: false,
        roomMissing: false,
        roomGone: true,
        roomError: null,
      }));
      void writeRooms(Object.values(get().allRooms));
      return;
    }
    // A background refresh failure is transient; only the first load replaces the view with an error.
    if (quiet) return;
    const kept = await readRoom(id);
    if (get().selectedRoom !== id || superseded()) return;
    if (kept) noteRoomMembers(kept);
    if (kept)
      return set({
        roomView: kept,
        roomStale: true,
        roomMissing: false,
        roomError: null,
        ...patchRoom(get(), id, (summary) => summaryPatch(kept, summary)),
      });
    set({ roomMissing: true, roomError: error instanceof Error ? error.message : t("roomDialog.loadFailed") });
  }
}

/** A deleted room leaves nothing behind: its copy, and the copies of the conversations it held. */
async function forgetRoomCopy(id: string) {
  storeShared.deletedRooms.add(id);
  const room = get().roomView?.id === id ? get().roomView : await readRoom(id).catch(() => null);
  const members = new Set(
    (room?.members ?? []).flatMap((member) =>
      typeof member.threadId === "string" && member.threadId ? [member.threadId] : [],
    ),
  );
  for (const [threadId, roomId] of storeShared.roomOfThread) if (roomId === id) members.add(threadId);
  forgetThreadCopy([...members]);
  // Member copies saved for this room (former members too) and the pictures it showed go with it.
  revokeAssetHandles(await forgetRoom(id));
}

/**
 * Paints the room this device kept while the gateway answers; the live fetch replaces it whole.
 * Finding nothing is an answer too, and it comes from storage: the page must not wait for a
 * network timeout to say the room is not here.
 */
async function hydrateRoom(id: string) {
  const kept = await readRoom(id);
  if (get().selectedRoom !== id || get().roomView || get().roomGone) return;
  if (!kept) return set({ roomMissing: true });
  noteRoomMembers(kept);
  set((s) => ({
    roomView: kept,
    roomStale: true,
    roomMissing: false,
    roomError: null,
    ...patchRoom(s, id, (summary) => summaryPatch(kept, summary)),
  }));
}

/**
 * (stage 3) Opens a private conversation, or the first time with a bot (`dm_new-<bot>`): a page of the room kind that asks nothing of
 * the rooms' routes (a person's private chat is not a room, and `/api/rooms/dm_…` would only be a 404).
 */
function showPrivate(id: string) {
  stopRoomPoll();
  set({
    selectedRoom: id,
    roomView: null,
    roomStale: false,
    roomMissing: false,
    roomGone: false,
    roomError: null,
    page: "room",
    dialog: null,
    projectItemId: null,
    exchangeBotSlug: null,
  });
  viewPrivate(id);
}

/** Opens a room. Live updates arrive via /api/events SSE. */
export function selectRoom(id: string | null) {
  if (isPrivateId(id)) return showPrivate(id);
  stopRoomPoll();
  if (!id) {
    set({
      selectedRoom: null,
      roomView: null,
      roomStale: false,
      roomMissing: false,
      roomGone: false,
      roomError: null,
      page: get().page === "room" ? null : get().page,
    });
    return;
  }
  set({
    selectedRoom: id,
    roomView: null,
    roomStale: false,
    roomMissing: false,
    roomGone: false,
    roomError: null,
    page: "room",
    projectItemId: null,
    exchangeBotSlug: null,
  });
  openSeen(id);
  markRoomSeen(id);
  void hydrateRoom(id);
  void loadRoom(id);
}

/** RoomView calls this after history restore put the room page back without `selectRoom`. */
export function ensureRoom(id: string) {
  if (isPrivateId(id)) return showPrivate(id);
  if (get().selectedRoom !== id) {
    if (get().roomView?.id === id) {
      set({ selectedRoom: id, page: "room", projectItemId: null, exchangeBotSlug: null });
      openSeen(id);
      markRoomSeen(id);
      return;
    }
    selectRoom(id);
    return;
  }
  markRoomSeen(id);
  void loadRoom(id, true);
}

/** Creates the room. It does not open it: the caller decides with `showRoom` how the page moves. */
export async function createRoom(input: CreateRoomInput) {
  await claimTabOrganization(); // (#306) made in this tab's organization, whatever another tab chose
  const room = await createRoomApi(input);
  await loadRooms().catch(() => {});
  return room;
}

/** Closes the open dialog and opens the room in one update. */
export function showRoom(id: string) {
  if (isPrivateId(id)) return showPrivate(id);
  stopRoomPoll();
  set({
    dialog: null,
    selectedRoom: id,
    roomView: null,
    roomStale: false,
    roomMissing: false,
    roomGone: false,
    roomError: null,
    page: "room",
    projectItemId: null,
    exchangeBotSlug: null,
  });
  openSeen(id);
  markRoomSeen(id);
  void hydrateRoom(id);
  void loadRoom(id);
}

/**
 * (beta) Gives the room its project folder, or takes it away (null). `working`: the conversations of it that are answering, which stop
 * first, so none goes on in the folder that was.
 */
export async function changeRoomFolder(id: string, path: string | null, working: readonly string[] = []) {
  await Promise.all(working.map((one) => stopRoomApi(one)));
  return keepSaved(await putRoomFolder(id, path));
}

export async function saveRoom(id: string, input: UpdateRoomInput) {
  return keepSaved(await updateRoomApi(id, input));
}

/** What the gateway answered to a change is the room from now on. */
function keepSaved(room: RoomView) {
  const fallback: RoomSummary = {
    id: room.id,
    name: room.name,
    description: room.description,
    section: room.section,
    pinned: room.pinned,
    mode: room.settings.mode,
    members: [],
    lastTurnAt: null,
    lastActivityAt: null,
    lastAttentionAt: null,
    lastText: "",
    queued: 0,
    running: false,
  };
  set((s) => ({
    ...roomsRecord({ ...s.allRooms, [room.id]: summaryPatch(room, s.allRooms[room.id] ?? fallback) }),
    roomView: s.selectedRoom === room.id ? room : s.roomView,
    ...(s.selectedRoom === room.id ? { roomStale: false } : {}),
  }));
  void writeRoom(room);
  return room;
}

export async function removeRoom(id: string) {
  const result = await deleteRoomApi(id);
  clearRoomDraft(id);
  forgetRoomAside(id); // (#227) the draft a question put aside
  void forgetRoomCopy(id);
  try {
    const roomSeen = { ...get().roomSeen };
    delete roomSeen[id];
    localStorage.setItem("kinbot.rooms.seen", JSON.stringify(roomSeen));
    set({ roomSeen });
  } catch {
    /* private mode */
  }
  const leaving = get().selectedRoom === id;
  stopRoomPoll();
  set((s) => {
    return {
      ...dropRoom(s, id),
      ...(leaving
        ? {
            selectedRoom: null,
            roomView: null,
            roomStale: false,
            roomMissing: false,
            roomGone: false,
            roomError: null,
            page: s.page === "room" ? null : s.page,
          }
        : {}),
    };
  });
  // The saved sidebar list must not name a deleted room on the next launch.
  void writeRooms(Object.values(get().allRooms));
  return result;
}

/** A room on screen from its saved copy may have changed: nothing is changed in it until it is live. */
function liveRoom(id: string) {
  if (get().selectedRoom === id && get().roomStale) throw new Error(t("roomsStore.savedCopy"));
}

export async function resetRoom(id: string) {
  liveRoom(id);
  const room = await resetRoomApi(id);
  set((s) => ({
    roomView: s.selectedRoom === id ? room : s.roomView,
    ...(s.selectedRoom === id ? { roomStale: false } : {}),
  }));
  void writeRoom(room);
  await loadRooms().catch(() => {});
  return room;
}

/** Sends from the room composer; the turn index is re-read so the user's bubble lands at once. */
export async function sendRoomMessage(
  id: string,
  text: string,
  mentions: string[],
  replyTo: string | null = null,
  attachments: Attachment[] = [],
): Promise<RoomTurn> {
  // The room keeps the metadata; T3 keeps the bytes, and every addressed member claims its own copy.
  const turn = await sendRoomMessageApi(id, {
    text,
    mentions,
    replyTo,
    attachments: attachments.map(({ previewUrl: _preview, environmentId: _environment, ...attachment }) => attachment),
  });
  await loadRoom(id, true);
  void loadRooms().catch(() => {});
  return turn;
}

/** (#204) The answer to a card a member drew in this room: a room message that names the card, so the first answer wins. */
export async function answerRoomCard(
  id: string,
  text: string,
  botSlug: string,
  answersCard: { threadId: string; itemId: string },
): Promise<RoomTurn> {
  try {
    return await sendRoomMessageApi(id, { text, mentions: [botSlug], answersCard });
  } finally {
    await loadRoom(id, true).catch(() => {});
    void loadRooms().catch(() => {});
  }
}

export async function stopRoom(id: string) {
  liveRoom(id);
  await stopRoomApi(id);
  await loadRoom(id, true);
  void loadRooms().catch(() => {});
}

// Back/forward can leave the room page without going through `select` or `selectThread`.
useApp.subscribe((state, prev) => {
  if (prev.page === "room" && state.page !== "room" && state.selectedRoom) {
    stopRoomPoll();
    set({ selectedRoom: null, roomView: null, roomError: null });
  }
});
