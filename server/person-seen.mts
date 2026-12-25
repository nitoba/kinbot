// When each person last looked at each room (organizations stage 2.8): the unread dot is theirs, not the install's. One small JSON
// file, written whole by one writer at a time, with the clock the gateway has: a page can't say it looked at a time that hasn't come.
import { promises as fs } from "node:fs";
import path from "node:path";
import { replaceFile } from "./safe-write.mts";

export type PersonSeen = ReturnType<typeof createPersonSeen>;

const MAX_ROOMS = 500;
const MAX_PEOPLE = 2_000;

export function createPersonSeen({ file, now = Date.now }: { file?: string; now?: () => number } = {}) {
  let state: Record<string, Record<string, string>> | null = null;
  let chain: Promise<unknown> = Promise.resolve();
  const queued = <T,>(job: () => Promise<T>): Promise<T> => {
    const next = chain.then(job);
    chain = next.catch(() => {});
    return next;
  };
  const read = async () => {
    if (state) return state;
    const raw = file
      ? await fs.readFile(file, "utf8").then(
          (text) => JSON.parse(text) as unknown,
          () => null,
        )
      : null;
    const kept: Record<string, Record<string, string>> = {};
    if (raw && typeof raw === "object" && !Array.isArray(raw))
      for (const [person, rooms] of Object.entries(raw)) {
        if (!rooms || typeof rooms !== "object" || Array.isArray(rooms)) continue;
        kept[person] = Object.fromEntries(
          Object.entries(rooms).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string" && Number.isFinite(Date.parse(entry[1])),
          ),
        );
      }
    return (state = kept);
  };
  return {
    get: (personId: string) => queued(async () => ({ ...(await read())[personId] })),
    /** The person looked at the room just now; or, marking it unread, as if they last looked at `at`. */
    mark: (personId: string, roomId: string, at?: string) =>
      queued(async () => {
        const all = await read();
        const seenAt = at ?? new Date(now()).toISOString();
        const mine = { ...all[personId], [roomId]: seenAt };
        const newest = Object.entries(mine)
          .toSorted((a, b) => b[1].localeCompare(a[1]))
          .slice(0, MAX_ROOMS);
        const next = { ...all, [personId]: Object.fromEntries(newest) };
        const people = Object.keys(next);
        if (people.length > MAX_PEOPLE) delete next[people[0]!];
        state = next;
        if (file) {
          await fs.mkdir(path.dirname(file), { recursive: true });
          await replaceFile(file, `${JSON.stringify(next, null, 2)}\n`, 0o600);
        }
        return seenAt;
      }),
    /** A person who is gone: what they looked at goes with them. */
    forget: (personId: string) =>
      queued(async () => {
        const all = await read();
        if (!(personId in all)) return;
        const { [personId]: _gone, ...rest } = all;
        state = rest;
        if (file) await replaceFile(file, `${JSON.stringify(rest, null, 2)}\n`, 0o600);
      }),
  };
}
