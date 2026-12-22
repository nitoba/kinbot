// Who besides the owner could make a bot act, for the warning before its limits are taken off ("No limits", DESIGN.md "Acesso
// fino"): whether other people share a room or a private chat with it, and the chat apps the owner can reach it from. Only that:
// never who, where or what was said. Each is read on its own, and one that can't be told is warned about.
import type { ChannelId } from "./channel-store.mts";
import type { HearsFrom } from "../shared/tool-access.mts";

type RoomOf = {
  id: string;
  parentId?: string | null;
  members: readonly { slug: string }[];
  privateChat?: unknown;
};
export const CHANNELS = ["telegram", "whatsapp"] as const satisfies readonly ChannelId[];

/** What is said when nothing could be read. */
export const HEARS_IN_DOUBT: HearsFrom = { people: true, channels: [...CHANNELS] };

export function createHearsFrom({
  onlyOwner,
  rooms,
  readers,
  reaches,
}: {
  /** Nobody else ever had an account here. */
  onlyOwner: () => boolean;
  rooms: () => Promise<readonly RoomOf[]>;
  /** The people besides the owner who may read a room; null when that can't be told. */
  readers: (room: RoomOf) => Promise<readonly unknown[] | null>;
  /** Whether the owner's chat on a channel can be with this bot, now or after picking it there. */
  reaches: (channel: ChannelId, slug: string) => Promise<boolean>;
}) {
  async function people(slug: string) {
    if (onlyOwner()) return false;
    const own = (await rooms()).filter((room) => room.members.some((member) => member.slug === slug));
    const heard = await Promise.all(own.map(async (room) => room.privateChat || (await readers(room))?.length !== 0));
    return heard.some(Boolean);
  }
  return async (slug: string): Promise<HearsFrom> => {
    const [withPeople, ...reached] = await Promise.all([
      people(slug).catch(() => true),
      ...CHANNELS.map((channel) => reaches(channel, slug).catch(() => true)),
    ]);
    return { people: withPeople, channels: CHANNELS.filter((_, index) => reached[index]) };
  };
}
