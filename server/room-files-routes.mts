// The routes of a room's files (organizations stage 2.7). The gate has already let the request in for a role that may (a Member puts a
// file in, anyone who opened the room reads one: `room.post`, `room.read`); this keeps to the room's own files, whatever key is named.
//   POST /api/rooms/:id/files?name=<file name>   the file is the body; answers 201 `{ file }` (`RoomFileView`), to be named in a message
//   GET  /api/rooms/:id/files/:key                one file of the room, by the key a turn or a reply gave it
import type { IncomingMessage, ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";
import { FileRefusal, PERSON_FILE_MAX_BYTES, type RoomFiles } from "./room-files.mts";
import type { Viewer } from "./room-requests.mts";
import type { Room } from "./rooms.mts";

const ROUTE = /^\/api\/rooms\/([A-Za-z0-9_-]{1,64})\/files(?:\/([0-9a-f]{32}))?$/;
/** A person may send this many files a minute: a script can't fill a room's folder before the room's own limits answer. */
const PER_MINUTE = 30;
/** Files one person sends at once, and every person together: each is held in memory (20 MB at most) until T3 has it. */
const PERSON_AT_ONCE = 2;
const ALL_AT_ONCE = 8;

/** The body of a request, up to `max` bytes; more is a refusal and the connection is let go. */
async function readLimited(req: IncomingMessage, max: number): Promise<Buffer> {
  const declared = Number(req.headers["content-length"]);
  if (Number.isFinite(declared) && declared > max) throw new FileRefusal("too-large", "That file is too large.", 413);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > max) {
      req.destroy();
      throw new FileRefusal("too-large", "That file is too large.", 413);
    }
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

/** `attachment; filename="…"; filename*=UTF-8''…` for a name that is only a name. */
const disposition = (kind: "inline" | "attachment", name: string) =>
  `${kind}; filename="${name.replace(/[^\x20-\x7e]|["\\]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`;

export function createRoomFilesRoutes({
  rooms,
  files,
  viewerOf,
  send,
  checkOrigin,
  now = () => Date.now(),
  log = () => {},
}: {
  rooms: { get(id: string): Promise<Room | null | undefined> };
  files: RoomFiles;
  viewerOf: (req: IncomingMessage) => Promise<Viewer | null>;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
  now?: () => number;
  log?: (line: string) => void;
}) {
  const recent = new Map<string, number[]>();
  const tooMany = (personId: string) => {
    const since = now() - 60_000;
    const list = (recent.get(personId) ?? []).filter((at) => at > since);
    if (list.length >= PER_MINUTE) return true;
    recent.set(personId, [...list, now()]);
    if (recent.size > 500) for (const [key, value] of recent) if (!value.some((at) => at > since)) recent.delete(key);
    return false;
  };

  const sending = new Map<string, number>();
  let sendingAll = 0;

  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      const match = ROUTE.exec(url.pathname);
      if (!match) return false;
      const [, roomId, key] = match as unknown as [string, string, string | undefined];
      const method = req.method ?? "GET";
      const none = () => (send(res, 404, { error: "not found" }, { "cache-control": "no-store" }), true);
      try {
        const viewer = await viewerOf(req);
        if (!viewer) return (send(res, 401, { error: "sign in" }), true);
        const room = await rooms.get(roomId);
        if (!room) return none();

        if (method === "POST" && !key) {
          if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
          const personId = viewer.personId;
          if ((sending.get(personId) ?? 0) >= PERSON_AT_ONCE || sendingAll >= ALL_AT_ONCE)
            return (send(res, 429, { error: "Files are still being sent. Wait a moment.", code: "busy" }), true);
          if (tooMany(personId))
            return (send(res, 429, { error: "Too many files. Wait a moment.", code: "too-many" }), true);
          sending.set(personId, (sending.get(personId) ?? 0) + 1);
          sendingAll += 1;
          try {
            const bytes = await readLimited(req, PERSON_FILE_MAX_BYTES);
            const type = req.headers["content-type"];
            const file = await files.upload(room, personId, {
              name: (url.searchParams.get("name") ?? "").slice(0, 200),
              contentType: typeof type === "string" ? type : undefined,
              bytes,
            });
            return (send(res, 201, { file }, { "cache-control": "no-store" }), true);
          } finally {
            sendingAll -= 1;
            const left = (sending.get(personId) ?? 1) - 1;
            if (left > 0) sending.set(personId, left);
            else sending.delete(personId);
          }
        }

        if ((method === "GET" || method === "HEAD") && key) {
          const served = await files.serve(room, viewer, key);
          if (!served) return none();
          res.writeHead(200, {
            "content-type": served.mime,
            ...(served.size !== null ? { "content-length": String(served.size) } : {}),
            "content-disposition": disposition(served.inline ? "inline" : "attachment", served.name),
            "x-content-type-options": "nosniff",
            "content-security-policy": "default-src 'none'; sandbox",
            "cross-origin-resource-policy": "same-origin",
            "cache-control": "private, no-store",
          });
          if (method === "HEAD") {
            served.body.destroy();
            return (res.end(), true);
          }
          await pipeline(served.body, res).catch(() => {});
          return true;
        }
        return (send(res, 405, { error: "method not allowed" }), true);
      } catch (error) {
        if (error instanceof FileRefusal && error.code === "t3-failed")
          log(`[room-files] T3 took no file: ${(error.cause as Error | undefined)?.message ?? "no reason"}`); // the person is only told to try again
        if (error instanceof FileRefusal)
          return (
            send(res, error.status, { error: error.message, code: error.code }, { "cache-control": "no-store" }),
            true
          );
        log(`[room-files] ${method} ${url.pathname.replace(/\/[0-9a-f]{32}$/, "/:key")}: ${(error as Error).message}`);
        return (send(res, 500, { error: "files failed" }), true);
      }
    },
  };
}
