// (beta) The files of a room's project folder that its bots name in a reply, opened in the app (`roomFolder`, room-folder.mts). T3's
// signed addresses don't serve here: they open what a conversation's own folder holds, and the room's is no conversation's.
//   GET /api/rooms/:id/folder/files?path=…&path=…   which of these are there: `{ files: RoomFolderFile[] }`, each with its address
//   GET /api/rooms/:id/folder/file?path=…&until=…&sign=…   one file, by an address the route above gave
//
// Only the server's owner, and only while the room can use its folder. A file is opened by its real path, which must be inside the
// folder and hold no hidden part (.git, .claude, .env, …) nor a name keys and passwords go by, and the open file's own place is checked
// again. Only kinds the app shows are served, never as a page: nothing here can run in the app's origin.
import { createHmac, randomBytes } from "node:crypto";
import { constants, promises as fs, type Stats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { MAX_NAMED_FILES, folderFileKind, folderFileMime, type RoomFolderFile } from "../shared/room-folder.mts";
import type { Room } from "./rooms.mts";
import { safeEqual } from "./safe-equal.mts";
import { PREVIEW_CUT_HEADER, PREVIEW_HEADER, PREVIEW_MASK_MAX, maskedPreview, type TextMask } from "./t3-proxy.mts";

const ROUTE = /^\/api\/rooms\/([A-Za-z0-9_-]{1,64})\/folder\/(files|file)$/;
/** How long an address is good for, as T3's. */
const ADDRESS_MS = 3600_000;
const SECRET = "secrets?|credentials?|credenciais|passwords?|passwd|senhas?|tokens?|api[-_]?keys?|service[-_]?account";
/** A key's file, or a name that is only such a word: `senhas.md`, `secrets/`. */
const KEYS = new RegExp(
  `^id_(rsa|dsa|ecdsa|ed25519)|\\.(env|pem|key|p12|pfx|jks|kdbx|keystore)$|^(${SECRET})(\\.[a-z\\d]+)?$`,
  "i",
);
/** In what a program reads, one of these words anywhere: `client_secret_1.json`. A text or a video may well be about a secret. */
const HOLDS_KEYS = new RegExp(
  `(^|[-_. ])(${SECRET})([-_. ].*)?\\.(json|ya?ml|xml|txt|csv|log|[cm]?[jt]s|sh|py|sql)$`,
  "i",
);

const inside = (root: string, file: string) => file.startsWith(root + path.sep);
/** Whether a path in the folder is one nobody is shown: something hidden on the way, or a name secrets go by. */
export const isKept = (relative: string) =>
  relative.split(path.sep).some((part) => part.startsWith(".") || KEYS.test(part) || HOLDS_KEYS.test(part));

type Opened = { handle: FileHandle; stat: Stats; relative: string };

/** Opens a file of the folder, or null: not there, not one to show, or not really in the folder. The caller closes it. */
export async function openInFolder(folder: string, asked: string): Promise<Opened | null> {
  if (!asked || asked.length > 1024 || asked.includes("\0")) return null;
  let handle: FileHandle | undefined;
  try {
    const root = await fs.realpath(folder);
    // A whole path may name the folder by its real place, where the room has it by a link (`/home` is one on some systems).
    const named = path.normalize(asked);
    const wanted = inside(root, named) ? path.join(folder, path.relative(root, named)) : path.resolve(folder, named);
    // As it is asked for too: a link named `.env` is as hidden as the file.
    if (isKept(path.relative(folder, wanted))) return null;
    const real = await fs.realpath(wanted);
    const relative = path.relative(root, real);
    if (!inside(root, real) || isKept(relative) || !folderFileKind(real)) return null;
    handle = await fs.open(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const stat = await handle.stat();
    // One name only: a hard link could be a file from outside.
    let there = stat.isFile() && stat.nlink === 1;
    if (there) {
      // A folder on the way may have been swapped for a link between the check and the open.
      const actual = await fs.readlink(`/proc/self/fd/${handle.fd}`).catch(() => null);
      if (actual !== null) there = actual === real;
      else {
        const [again, now] = [await fs.realpath(real), await fs.stat(real)];
        there = again === real && now.ino === stat.ino && now.dev === stat.dev;
      }
    }
    if (there) return { handle, stat, relative: relative.split(path.sep).join("/") };
  } catch {
    /* not there, or not to be read */
  }
  await handle?.close().catch(() => {});
  return null;
}

/** The bytes asked for (`Range`, one piece): all of them without one, null when there are none there. */
export function rangeOf(
  header: string | undefined,
  size: number,
): { start: number; end: number; part: boolean } | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? "");
  if (!match || (!match[1] && !match[2])) return { start: 0, end: size - 1, part: false };
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return start > end ? null : { start, end, part: true };
}

const disposition = (kind: "inline" | "attachment", name: string) =>
  `${kind}; filename="${name.replace(/[^\x20-\x7e]|["\\]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`;

export function createRoomFolderFiles({
  rooms,
  folderOf,
  mine,
  mask,
  send,
  now = Date.now,
}: {
  rooms: { get(id: string): Promise<Room | null | undefined> };
  /** The folder the room works in, null while it can't be used. */
  folderOf: (room: Room) => Promise<string | null>;
  /** It is the server's owner who asks. */
  mine: (req: IncomingMessage) => boolean;
  mask: TextMask;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  now?: () => number;
}) {
  const secret = randomBytes(32);
  const signed = (folder: string, roomId: string, file: string, until: number) =>
    createHmac("sha256", secret)
      .update(JSON.stringify([folder, roomId, file, until]))
      .digest("base64url");

  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      const match = ROUTE.exec(url.pathname);
      if (!match) return false;
      const [, roomId, what] = match as unknown as [string, string, "files" | "file"];
      const answer = (status: number, body: object) => (send(res, status, body, { "cache-control": "no-store" }), true);
      if (req.method !== "GET" && req.method !== "HEAD") return answer(405, { error: "method not allowed" });
      if (!mine(req)) return answer(403, { error: "Only the server's owner opens them.", code: "server-owner-only" });
      const room = await rooms.get(roomId);
      const folder = room ? await folderOf(room) : null;
      if (!folder) return answer(404, { error: "not found" });

      if (what === "files") {
        const files: RoomFolderFile[] = [];
        for (const asked of new Set(url.searchParams.getAll("path").slice(0, MAX_NAMED_FILES))) {
          const opened = await openInFolder(folder, asked);
          if (!opened) continue;
          await opened.handle.close();
          const file = opened.relative;
          if (files.some((one) => one.path === file)) continue;
          const until = now() + ADDRESS_MS;
          const address = new URLSearchParams({
            path: file,
            until: String(until),
            sign: signed(folder, roomId, file, until),
          });
          files.push({
            asked,
            path: file,
            kind: folderFileKind(file)!,
            size: opened.stat.size,
            url: `/api/rooms/${roomId}/folder/file?${address}`,
          });
        }
        return answer(200, { files });
      }

      const file = url.searchParams.get("path") ?? "";
      const until = Number(url.searchParams.get("until"));
      if (!(until > now()) || !safeEqual(url.searchParams.get("sign") ?? "", signed(folder, roomId, file, until)))
        return answer(403, { error: "This address is no longer good.", code: "expired" });
      const opened = await openInFolder(folder, file);
      if (!opened) return answer(404, { error: "not found" });
      const { handle, stat, relative } = opened;
      try {
        const text = folderFileKind(relative) === "text";
        const etag = `"${stat.ino.toString(36)}-${stat.size.toString(36)}-${Math.floor(stat.mtimeMs).toString(36)}"`;
        const headers = {
          "content-type": folderFileMime(relative)!,
          "content-disposition": disposition(text ? "attachment" : "inline", path.posix.basename(relative)),
          "x-content-type-options": "nosniff",
          "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
          "cross-origin-resource-policy": "same-origin",
          "cache-control": "private, no-store",
        };
        if (text && req.headers[PREVIEW_HEADER]) {
          const read = Buffer.alloc(Math.min(stat.size, PREVIEW_MASK_MAX + 1));
          const { bytesRead } = await handle.read(read, 0, read.length, 0);
          const cut = bytesRead > PREVIEW_MASK_MAX;
          const body = maskedPreview(read.subarray(0, bytesRead), { cut, max: PREVIEW_MASK_MAX, mask });
          res.writeHead(200, {
            ...headers,
            "content-length": body.length,
            ...(cut ? { [PREVIEW_CUT_HEADER]: "1" } : {}),
          });
          return (res.end(req.method === "HEAD" ? undefined : body), true);
        }
        // A piece asked for from a file that changed since is of another file: all of it goes.
        const same = !req.headers["if-range"] || req.headers["if-range"] === etag;
        const range = rangeOf(same ? req.headers.range : undefined, stat.size);
        if (!range) {
          res.writeHead(416, { "content-range": `bytes */${stat.size}`, "cache-control": "no-store" });
          return (res.end(), true);
        }
        const { start, end, part } = range;
        res.writeHead(part ? 206 : 200, {
          ...headers,
          etag,
          "accept-ranges": "bytes",
          "content-length": end - start + 1,
          ...(part ? { "content-range": `bytes ${start}-${end}/${stat.size}` } : {}),
        });
        if (req.method === "HEAD" || end < start) return (res.end(), true);
        // Someone who closes a video, or moves along it, leaves the rest unread.
        await pipeline(handle.createReadStream({ start, end, autoClose: false }), res).catch(() => {});
        return true;
      } finally {
        await handle.close().catch(() => {});
      }
    },
  };
}
