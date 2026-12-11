// Access keys for the owner's own programs: a script on this computer calls the API with `Authorization: Bearer kk_…`
// instead of a sign-in. Only the owner makes one (`kinbot key`, Settings › Your account); it is shown once and only its
// hash is kept, in account.db, in the keys' folder that isolated bots can't read.
//
// A key is narrow. `keyMay` is the whole list of what one can do, and everything that isn't there is refused, whatever else the
// request carries: cookies, an install with no account, another route's bearer. A request with a key is never anything
// more, so nothing after the gateway's door (`open`) ever sees one that isn't on the list.
import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { MAX_KEY_NAME, type AccessKey, type AccessKeyScope } from "../shared/access-keys.mts";
import type { AccessKeyRow, AccountStore } from "./account-store.mts";
import { createAttempts } from "./attempts.mts";
import { safeEqual } from "./safe-equal.mts";

const SHAPE = /^kk_([0-9a-f]{12})_[A-Za-z0-9_-]{43}$/;
/** What a key may do to a room id in a path: the ids rooms have, nothing encoded. */
const ROOM = /^\/api\/rooms\/([A-Za-z0-9_-]{1,64})(\/messages)?$/;
const TOUCH_MS = 60_000;
/** How soon a stream ends once `kinbot key remove`, another process, took its key away. */
const SWEEP_MS = 1_000;
/** Compared with when no key has that id, so a wrong id takes as long as a wrong secret. */
const NOBODY = createHash("sha256").update("nobody").digest("hex");

const hashOf = (key: string) => createHash("sha256").update(key).digest("hex");

export class AccessKeyError extends Error {
  code: "key-name" | "key-taken";
  constructor(code: "key-name" | "key-taken") {
    super(
      code === "key-taken"
        ? "There is already a key with that name."
        : `Name the key, up to ${MAX_KEY_NAME} characters.`,
    );
    this.code = code;
  }
}

/** One line of plain text: it is shown in the room, in lists and in the bots' prompts. */
export function keyName(value: unknown): string {
  const name =
    typeof value === "string"
      ? value
          .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}"]/gu, " ")
          .replace(/\s+/g, " ")
          .trim()
      : "";
  if (!name || name.length > MAX_KEY_NAME) throw new AccessKeyError("key-name");
  return name;
}

const writeScope = (scope: AccessKeyScope) => ("room" in scope ? `room:${scope.room}` : "rooms");
function readScope(text: string): AccessKeyScope | null {
  if (text === "rooms") return { rooms: "all" };
  return text.startsWith("room:") && text.length > 5 ? { room: text.slice(5) } : null;
}

const iso = (at: number) => new Date(at).toISOString();
const shown = (row: AccessKeyRow): AccessKey => ({
  id: row.id,
  name: row.name,
  scope: readScope(row.scope),
  createdAt: iso(row.createdAt),
  lastUsedAt: row.usedAt === null ? null : iso(row.usedAt),
});

export const listKeys = (store: AccountStore): AccessKey[] => store.accessKeys().map(shown);

/** Makes a key. The only time anyone sees it: what is kept can't give it back. */
export function addKey(
  store: AccountStore,
  input: { name: unknown; scope: AccessKeyScope },
): { key: string; made: AccessKey } {
  const name = keyName(input.name);
  const id = randomBytes(6).toString("hex");
  const key = `kk_${id}_${randomBytes(32).toString("base64url")}`;
  if (!store.addAccessKey({ id, name, hash: hashOf(key), scope: writeScope(input.scope) }))
    throw new AccessKeyError("key-taken");
  return { key, made: shown(store.accessKey(id)!) };
}

/** The key a request carries, real or not, or null: from here on it is a program's request, never a page's. */
export function presentedAccessKey(req: Pick<IncomingMessage, "headers">): string | null {
  return /^bearer\s+(kk_.*)$/is.exec(req.headers.authorization ?? "")?.[1]?.trim() ?? null;
}

/** Everything a key of this scope may ask for. Anything else is null: there is no other list, and no default. */
export function keyMay(
  scope: AccessKeyScope | null,
  method: string,
  path: string,
): "events" | "rooms" | "read" | "send" | null {
  if (!scope) return null;
  const everyRoom = "rooms" in scope && scope.rooms === "all";
  if (method === "GET" && path === "/api/events") return "events";
  if (method === "GET" && path === "/api/rooms") return everyRoom ? "rooms" : null;
  const room = ROOM.exec(path);
  if (!room || !(everyRoom || ("room" in scope && scope.room === room[1]))) return null;
  if (room[2]) return method === "POST" ? "send" : null;
  return method === "GET" ? "read" : null;
}

export type AdmittedKey = { id: string; name: string; scope: AccessKeyScope | null };

export type AccessKeys = ReturnType<typeof createAccessKeys>;

export function createAccessKeys({
  store,
  isolated = () => false,
  now = Date.now,
}: {
  store: AccountStore;
  isolated?: () => boolean;
  now?: () => number;
}) {
  // The sign-in's own limit, counted apart: a script left running with a removed key must not keep the owner from
  // signing in. A good key never waits for somebody else's bad ones.
  const attempts = createAttempts({ isolated, now });
  const open = new Map<string, Set<ServerResponse>>();
  let sweeping: ReturnType<typeof setInterval> | null = null;

  const live = (id: string) => store.accessKey(id) !== null;

  function admit(req: IncomingMessage, key: string): AdmittedKey | "wrong" | { waitMs: number } {
    const id = SHAPE.exec(key)?.[1];
    const row = id ? store.accessKey(id) : null;
    if (safeEqual(hashOf(key), row?.hash ?? NOBODY) && row) {
      if (now() - (row.usedAt ?? 0) >= TOUCH_MS)
        try {
          store.touchAccessKey(row.id);
        } catch (error) {
          console.error("[keys]", (error as Error).message);
        }
      return { id: row.id, name: row.name, scope: readScope(row.scope) };
    }
    const waitMs = attempts.waitMs(req, null);
    if (waitMs) return { waitMs };
    attempts.begin(req, null);
    console.warn(`[keys] a wrong access key from ${attempts.clientIp(req)}`);
    return "wrong";
  }

  function close(id: string) {
    for (const res of open.get(id) ?? []) res.destroy();
    open.delete(id);
  }

  /** Keeps a key's answer, so taking the key away cuts one that is still open (the events). */
  function hold(id: string, res: ServerResponse) {
    const set = open.get(id) ?? new Set();
    open.set(id, set.add(res));
    res.once("close", () => {
      set.delete(res);
      if (!set.size && open.get(id) === set) open.delete(id);
      if (!open.size && sweeping) {
        clearInterval(sweeping);
        sweeping = null;
      }
    });
    sweeping ??= setInterval(() => {
      try {
        for (const held of open.keys()) if (!live(held)) close(held);
      } catch (error) {
        console.error("[keys]", (error as Error).message);
      }
    }, SWEEP_MS);
    sweeping.unref();
  }

  return {
    admit,
    live,
    hold,
    /** Takes a key away, and closes what it had open. False when there is none. */
    remove(id: string): boolean {
      const removed = store.removeAccessKey(id);
      close(id);
      return removed;
    },
    stop() {
      if (sweeping) clearInterval(sweeping);
      sweeping = null;
    },
  };
}
