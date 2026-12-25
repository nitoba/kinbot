// The routes of what the bots of a room wait on, and of each person's Home (organizations stage 2.8 and 2.9). Who asks comes from the
// gateway (`viewerOf`, from the session the gate resolved); the rules are room-requests.mts's. A person reaches these only through
// the gate: the room must be one they may open, and answering asks a member's role at least (the rule per kind is checked again here).
//   GET  /api/rooms/:id/requests                          -> { requests: RoomRequestView[] }
//   POST /api/rooms/:id/requests/:requestId/approve       { threadId } -> accept an approval (admins and owners)
//   POST /api/rooms/:id/requests/:requestId/deny          { threadId } -> decline an approval (admins and owners)
//   POST /api/rooms/:id/requests/:requestId/answer        { threadId, answers } or { threadId, dismiss: true } -> answer a question (members and above)
//   GET  /api/home                                        -> { needs, rooms }: this person's Needs you and unread
//   POST /api/home/seen                                   { roomId } -> the person looked at the room just now
//                                                         { roomId, unread: true } -> its last news is to read again, for them
import type { IncomingMessage, ServerResponse } from "node:http";
import type { PersonSeen } from "./person-seen.mts";
import { cleanAnswers, type AnswerInput, type Viewer } from "./room-requests.mts";
import type { NeedView } from "../shared/room-people.mts";
import type { createRoomRequests } from "./room-requests.mts";

const ROOM_REQUESTS = /^\/api\/rooms\/([A-Za-z0-9_-]{1,64})\/requests(?:\/([\w.:-]{1,200})\/(approve|deny|answer))?$/;
const NO_STORE = { "cache-control": "no-store" };

export function createRequestRoutes({
  requests,
  seen,
  viewerOf,
  send,
  readBody,
  requireJson,
  checkOrigin,
  extraNeeds = async () => [],
}: {
  requests: ReturnType<typeof createRoomRequests>;
  /** (stage 3) More for Home's Needs you: what waits in other people's private chats and falls to this viewer (approvals only). */
  extraNeeds?: (viewer: Viewer) => Promise<NeedView[]>;
  seen: PersonSeen;
  /** Who is asking, from the session; null when nobody a room's people can be told of (a bot, nobody). */
  viewerOf: (req: IncomingMessage) => Promise<Viewer | null>;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
}) {
  const nothing = (res: ServerResponse) => send(res, 404, { error: "not found" });
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      const path = url.pathname;
      const room = ROOM_REQUESTS.exec(path);
      if (!room && path !== "/api/home" && path !== "/api/home/seen") return false;
      const method = req.method ?? "GET";
      const viewer = await viewerOf(req);
      if (!viewer) return (nothing(res), true);
      if (method !== "GET") {
        if (method !== "POST") return (send(res, 405, { error: "method not allowed" }), true);
        if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
        requireJson(req);
      }

      if (path === "/api/home") {
        if (method !== "GET") return (send(res, 405, { error: "method not allowed" }), true);
        const home = await requests.home(viewer);
        const more = await extraNeeds(viewer).catch(() => []);
        return (
          send(
            res,
            200,
            more.length
              ? { ...home, needs: [...home.needs, ...more].toSorted((a, b) => (b.at ?? "").localeCompare(a.at ?? "")) }
              : home,
            NO_STORE,
          ),
          true
        );
      }
      if (path === "/api/home/seen") {
        if (method !== "POST") return (send(res, 405, { error: "method not allowed" }), true);
        const { roomId, unread } = (await readBody(req, 4 << 10)) ?? {};
        if (typeof roomId !== "string" || !(await requests.canOpen(viewer, roomId))) return (nothing(res), true);
        // Marked unread: from its last news on, by the gateway's clock and for this person alone. A room with none has nothing to read.
        const from = unread === true ? await requests.unreadFrom(viewer, roomId) : undefined;
        if (from === null)
          return (send(res, 409, { error: "There is nothing to read in that room.", code: "nothing" }, NO_STORE), true);
        return (send(res, 200, { seenAt: await seen.mark(viewer.personId, roomId, from) }, NO_STORE), true);
      }

      const [, roomId = "", requestId, action] = room!;
      if (!requestId) {
        if (method !== "GET") return (send(res, 405, { error: "method not allowed" }), true);
        const list = await requests.list(viewer, roomId);
        return (list ? send(res, 200, { requests: list }, NO_STORE) : nothing(res), true);
      }
      if (method !== "POST") return (send(res, 405, { error: "method not allowed" }), true);
      let input: AnswerInput | null = null;
      const body = await readBody(req, 256 << 10);
      // The thread the request is waiting in: an id alone is a thread's own, and two threads may share it.
      const threadId =
        typeof body?.threadId === "string" && /^[\w.:-]{1,200}$/.test(body.threadId) ? body.threadId : null;
      if (!threadId)
        return (send(res, 400, { error: "Say which thread: threadId.", code: "bad-answer" }, NO_STORE), true);
      if (action === "approve") input = { decision: "accept" };
      else if (action === "deny") input = { decision: "decline" };
      else {
        const answers = cleanAnswers(body?.answers);
        if (body?.dismiss === true) input = { dismiss: true };
        else if (answers) input = { answers };
      }
      // Only what a bot's request can take: a decision of "always allow" or "for the session" is never read from the body.
      if (!input) return (send(res, 400, { error: "Send answers, or dismiss.", code: "bad-answer" }, NO_STORE), true);
      const outcome = await requests.answer(viewer, roomId, { threadId, requestId }, input);
      return (send(res, outcome.status, outcome.body, NO_STORE), true);
    },
  };
}
