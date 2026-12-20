// The admin's switches for private chats and for who approves in a room (organizations stage 3, front 1). Proposal's "Regras":
// "Falar a sós com bots: Membros podem, com todos os bots das salas deles. O admin desliga onde quiser". Three things are kept, in one
// small file in the app's folder (never in a bot's reach: bots are isolated from it like the people's files):
//
// - `bots`: bots whose private chats are off (every person's, an admin's too: the admin turns it back on).
// - `rooms`: rooms whose bots' private chats are off. A person reaches a bot through the rooms they are in; a bot is closed to them
//   only when every room they share it in is off (and the bot itself isn't).
// - `membersApprove`: rooms where Members (not only admins) approve what that room's bots ask. Never full access or "approve
//   everything": those stay the server owner's (docs/internals.md, "The gatekeeper").
//
// Reads are from memory, so the rules the engine asks before each message cost nothing; writes are serialized and atomic.
import { promises as fs } from "node:fs";
import path from "node:path";
import { replaceFile } from "./safe-write.mts";
import { cleanName } from "./room-author.mts";
import type { PrivateOff, PrivateRules } from "../shared/private-chats.mts";

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
const MAX = 2000;

export type Setter = { personId: string; name: string };

type File = {
  version: 1;
  bots: Record<string, PrivateOff>;
  rooms: Record<string, PrivateOff>;
  membersApprove: string[];
};
const empty = (): File => ({ version: 1, bots: {}, rooms: {}, membersApprove: [] });

function off(value: unknown): PrivateOff | null {
  if (!value || typeof value !== "object") return null;
  const found = value as Partial<PrivateOff>;
  if (found.scope !== "bot" && found.scope !== "room") return null;
  if (typeof found.at !== "string") return null;
  return { scope: found.scope, by: typeof found.by === "string" ? cleanName(found.by) || null : null, at: found.at };
}

export function createPrivateChatRules({
  file,
  now = () => new Date().toISOString(),
  onChange = () => {},
}: {
  file: string;
  now?: () => string;
  /** Something changed: the live channels look now (a card open on a room's request follows the switch). */
  onChange?: (change: { rooms: string[] }) => void;
}) {
  let state: File = empty();
  let loaded: Promise<void> | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  function load(): Promise<void> {
    loaded ??= (async () => {
      try {
        const raw = JSON.parse(await fs.readFile(file, "utf8")) as Partial<File>;
        const next = empty();
        for (const [slug, value] of Object.entries(raw.bots ?? {})) {
          const found = off(value);
          if (SLUG.test(slug) && found) next.bots[slug] = found;
        }
        for (const [id, value] of Object.entries(raw.rooms ?? {})) {
          const found = off(value);
          if (ID.test(id) && found) next.rooms[id] = found;
        }
        next.membersApprove = Array.isArray(raw.membersApprove)
          ? [...new Set(raw.membersApprove.filter((id): id is string => typeof id === "string" && ID.test(id)))]
          : [];
        state = next;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    })();
    return loaded;
  }

  function write<T>(change: (draft: File) => T): Promise<T> {
    const run = queue.then(async () => {
      await load();
      const draft: File = JSON.parse(JSON.stringify(state));
      const out = change(draft);
      if (
        Object.keys(draft.bots).length > MAX ||
        Object.keys(draft.rooms).length > MAX ||
        draft.membersApprove.length > MAX
      )
        throw new Error("too many switches");
      await fs.mkdir(path.dirname(file), { recursive: true });
      await replaceFile(file, `${JSON.stringify(draft, null, 2)}\n`, 0o600);
      state = draft;
      return out;
    });
    queue = run.catch(() => {});
    return run;
  }

  return {
    /** Reads the file once; every later answer is from memory. Without it the rules are all "on", which `ready` says. */
    load,
    snapshot: (): PrivateRules => ({
      bots: { ...state.bots },
      rooms: { ...state.rooms },
      membersApprove: [...state.membersApprove],
    }),
    /** The switch that closes private chats with this bot, or null. */
    botOff: (slug: string): PrivateOff | null => state.bots[slug] ?? null,
    roomOff: (roomId: string): PrivateOff | null => state.rooms[roomId] ?? null,
    /** Whether Members approve what the room's bots ask. */
    membersApprove: (roomId: string): boolean => state.membersApprove.includes(roomId),

    /** Turns private chats off (`closed: true`) or on for one bot. */
    async setBot(slug: string, closed: boolean, by: Setter): Promise<void> {
      if (!SLUG.test(slug)) throw new Error("not a bot");
      return write((draft) => {
        if (closed) draft.bots[slug] = { scope: "bot", by: cleanName(by.name) || null, at: now() };
        else delete draft.bots[slug];
      }).then(() => onChange({ rooms: [] }));
    },
    async setRoom(roomId: string, closed: boolean, by: Setter): Promise<void> {
      if (!ID.test(roomId)) throw new Error("not a room");
      return write((draft) => {
        if (closed) draft.rooms[roomId] = { scope: "room", by: cleanName(by.name) || null, at: now() };
        else delete draft.rooms[roomId];
      }).then(() => onChange({ rooms: [] }));
    },
    async setMembersApprove(roomId: string, on: boolean): Promise<void> {
      if (!ID.test(roomId)) throw new Error("not a room");
      return write((draft) => {
        const without = draft.membersApprove.filter((id) => id !== roomId);
        draft.membersApprove = on ? [...without, roomId] : without;
      }).then(() => onChange({ rooms: [roomId] }));
    },
    /** A deleted room or bot leaves no switch behind. */
    forgetRoom(roomId: string): Promise<void> {
      if (!state.rooms[roomId] && !state.membersApprove.includes(roomId)) return Promise.resolve();
      return write((draft) => {
        delete draft.rooms[roomId];
        draft.membersApprove = draft.membersApprove.filter((id) => id !== roomId);
      });
    },
    forgetBot(slug: string): Promise<void> {
      if (!state.bots[slug]) return Promise.resolve();
      return write((draft) => {
        delete draft.bots[slug];
      });
    },
  };
}
export type PrivateChatRules = ReturnType<typeof createPrivateChatRules>;
