// A room as a person who is not the server's owner is served it (organizations stage 2.5): the room, its members and its turns
// with what the members answered, and none of what is for the machine's owner: no thread, run or message id, no model or run mode,
// no guidance (the owner's words to the bots) unless the person is an admin of the room's organization, and no failure text.
import type { PersonMemberView, PersonRoomView, TurnReplyView } from "../shared/room-people.mts";
import { personTurn } from "./room-replies.mts";
import type { Room, RoomMember } from "./rooms.mts";

/** A bot as the page draws it; `known` is false for a member whose bot no longer exists. */
export type RosterFace = { name: string; label?: string; color?: string; shape?: string; avatarImage?: string | null };

function memberOf(
  member: RoomMember,
  roster: ReadonlyMap<string, RosterFace>,
  removed = false,
  away?: ReadonlySet<string>,
): PersonMemberView {
  const bot = roster.get(member.slug);
  return {
    slug: member.slug,
    name: bot?.name ?? member.name ?? member.slug,
    label: bot?.label ?? "",
    color: bot?.color ?? "gray",
    shape: bot?.shape ?? "sphere",
    avatarImage: bot?.avatarImage ?? null,
    status: roster.has(member.slug) ? member.status : "unavailable",
    ...(removed ? { removed: true } : {}),
    ...(member.threadId && away?.has(member.threadId) ? { otherModel: true } : {}),
  };
}

/** What an admin of the room's organization also reads: how the room is told to work. */
export type RoomManagement = {
  guidance: string;
  settings: Room["settings"];
  routing?: Room["routing"];
  /** (stage 3) Members of the room approve what its bots ask (the admin's switch). */
  membersApprove?: boolean;
  /** (stage 3) Private chats with this room's bots are off (the admin's switch). */
  privateChatsOff?: boolean;
};

export function personRoom(
  room: Room,
  roster: ReadonlyMap<string, RosterFace>,
  replies: ReadonlyMap<string, TurnReplyView[]> | null,
  {
    admin = false,
    rules,
    away,
  }: {
    admin?: boolean;
    rules?: { membersApprove: boolean; privateChatsOff: boolean };
    /** (#423) The threads on their reserve model. */ away?: ReadonlySet<string>;
  } = {},
): PersonRoomView & { management?: RoomManagement } {
  return {
    id: room.id,
    name: room.name,
    description: room.description,
    section: room.section,
    pinned: room.pinned,
    createdAt: room.createdAt,
    ...(room.parentId ? { parentId: room.parentId } : {}),
    settings: { mode: room.settings.mode, lead: room.settings.lead },
    members: room.members.map((member) => memberOf(member, roster, false, away)),
    formerMembers: room.formerMembers.map((member) => memberOf(member, roster, true)),
    turns: room.turns.map((turn) => personTurn(room, turn, replies?.get(turn.id) ?? [])),
    ...(admin
      ? {
          management: {
            guidance: room.guidance,
            settings: room.settings,
            ...(room.routing ? { routing: room.routing } : {}),
            ...(rules ? rules : {}),
          },
        }
      : {}),
  };
}

/**
 * The room's line in a list, for a person: the owner's line without the member threads (`threadId`, `threadIds`) the page of a
 * person never uses, and its discussions' members by their bot alone. A discussion's other fields are Kinbot's own (its room id,
 * title, the message it hangs from); nothing of T3 is in them.
 */
export function personSummary<T extends { members: { threadId?: unknown }[] }>(
  summary: T,
): Omit<T, "members" | "threadIds" | "work"> & { members: Omit<T["members"][number], "threadId">[] } {
  const {
    members,
    threadIds: _threads,
    work: _work,
    discussions,
    ...rest
  } = summary as T & {
    threadIds?: unknown;
    work?: unknown;
    discussions?: { members?: { slug: string }[]; work?: unknown }[];
  };
  return {
    ...rest,
    members: members.map(({ threadId: _thread, ...member }) => member),
    ...(Array.isArray(discussions)
      ? {
          discussions: discussions.map(({ work: _left, ...discussion }) => ({
            ...discussion,
            members: (discussion.members ?? []).map(({ slug }) => ({ slug })),
          })),
        }
      : {}),
  } as never;
}
