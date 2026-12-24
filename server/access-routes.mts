// The routes behind a bot's access level and its chats (delivery 4). The caller has already checked the user is
// signed in.
//   PUT  /api/bots/:slug/access                        { level: "ask-first" | "auto-review" | "full-access" | null, confirmFullAccess?: true }
//   POST /api/bots/:slug/chats                         { modelSelection?, threadId? }  -> 201 { threadId }: a chat created at the bot's mode now.
//                                                      With the caller's own `threadId` a retry finishes the chat T3 already has instead of
//                                                      creating another; a failure answers { error, threadId } so a retry can name it.
//   POST /api/bots/:slug/chats/:threadId/reopen        no body: sets the bot's mode, then unarchives the chat
//   POST /api/bots/:slug/chats/:threadId/ensure        no body: sets the bot's mode on its main thread or chat, once T3 acknowledged it (200)
//                                                      the app calls this before it sends to a thread whose mode drifted
//   POST /api/access/threads/:threadId/ensure          no body: the same for a thread named by its id alone, whichever bot owns it
//                                                      -> 200 { ok, runtimeMode }, runtimeMode null when the thread is no bot's
//                                                      (the app replays a message to a chat it hasn't loaded)
// A level is saved first, then applied. Raising a bot to Full access needs `confirmFullAccess: true`, else 409
// (`code: "confirm-full-access"`): the gateway enforces the confirmation, so an old tab or another client can't skip it.
// A chat is created or reopened by the gateway, inside the bot's queue, so it is never live at a mode its level
// doesn't allow. (#306) A person of the organization, an admin or its owner too, only makes a bot ask more than the server's
// owner set, or gives it back the level the owner set (`person-marks.mts` keeps it): anything that asks less is
// 403 `asks-less`, and Full access 403 `server-owner-only`, with nothing saved.
// A bot an owner put at Full access stays there until someone lowers it.
import type { IncomingMessage, ServerResponse } from "node:http";
import { ACCESS_LEVELS, asksMore, parseAccessLevel, type AccessLevel } from "../shared/access-level.mts";
import type { PersonMarks } from "./person-marks.mts";
import type { AccessReconciler } from "./access-levels.mts";
import { askedByPerson, MORE_ACCESS_REFUSED } from "./gate.mts";

const ASKS_LESS = {
  error: "The server's owner set how much this bot asks. You can only make it ask more.",
  code: "asks-less",
};
// A 502 means the level was saved and only T3 refused part of it; a 404 or 409 saved nothing, nor did a 503 of the marks.
const kept = (error: unknown) => {
  const { status, code } = error as { status?: number; code?: string };
  return status !== 404 && status !== 409 && code !== "marks";
};
const ACCESS_ROUTE = /^\/api\/bots\/([^/]+)\/access$/;
const CHATS_ROUTE = /^\/api\/bots\/([^/]+)\/chats(?:\/([^/]+)\/(reopen|ensure))?$/;
const THREAD_ENSURE_ROUTE = /^\/api\/access\/threads\/([^/]+)\/ensure$/;

export function createAccessRoutes({
  reconciler,
  send,
  readBody,
  requireJson,
  checkOrigin,
  changed = () => {},
  told = () => {},
  defaultLevel = async () => "auto-review",
  privateThread = async () => false,
  marks,
  levelOf,
}: {
  reconciler: AccessReconciler;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
  /** Told after the level was saved, applied or not, so other devices reload the bot. */
  changed?: (slug: string) => void;
  /** (custom roles) A bot's level was saved, for the action log; null: it follows the default. */
  told?: (req: IncomingMessage, slug: string, level: AccessLevel | null) => void;
  /** The level a bot with none of its own runs at now (Settings › Permissions). */
  defaultLevel?: () => Promise<AccessLevel>;
  /**
   * (stage 3, security) Whether a thread is a person's private chat's (private-chats.mts). Such a thread is the private chats' engine's
   * alone: no route here ensures, reopens or adopts it (404), so an admin's `chat.manage` never reaches one.
   */
  privateThread?: (threadId: string) => Promise<boolean>;
  marks: Pick<PersonMarks, "ownersLevel" | "changingLevel">;
  /** The bot's own level now; null: it follows the default. */
  levelOf: (slug: string) => Promise<AccessLevel | null>;
}) {
  const noStore = { "cache-control": "no-store" };

  async function chats(
    req: IncomingMessage,
    res: ServerResponse,
    slug: string,
    threadId: string | undefined,
    action: string | undefined,
  ) {
    if (req.method !== "POST") return false;
    if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
    if (threadId !== undefined && (await privateThread(threadId)))
      return (send(res, 404, { error: "not found" }), true);
    if (threadId !== undefined) {
      if (action === "ensure") {
        const runtimeMode = await reconciler.ensureChat(slug, threadId);
        return (send(res, 200, { ok: true, runtimeMode }, noStore), true);
      }
      await reconciler.reopenChat(slug, threadId);
      return (send(res, 200, { ok: true }, noStore), true);
    }
    requireJson(req);
    const body = await readBody(req);
    const modelSelection = body && typeof body === "object" ? body.modelSelection : undefined;
    if (modelSelection != null && (typeof modelSelection !== "object" || Array.isArray(modelSelection))) {
      return (send(res, 400, { error: "modelSelection must be an object or null" }), true);
    }
    const requested = body && typeof body === "object" ? body.threadId : undefined;
    if (requested != null && typeof requested !== "string") {
      return (send(res, 400, { error: "threadId must be a string" }), true);
    }
    if (requested && (await privateThread(requested))) return (send(res, 404, { error: "not found" }), true);
    try {
      return (
        send(
          res,
          201,
          await reconciler.createChat(slug, { modelSelection, threadId: requested ?? undefined }),
          noStore,
        ),
        true
      );
    } catch (error) {
      // The chat's id goes with the error: a retry that names it recovers the same thread.
      const failed = error as { status?: number; threadId?: string; message?: string };
      if (!failed.threadId) throw error;
      return (send(res, failed.status ?? 502, { error: failed.message, threadId: failed.threadId }, noStore), true);
    }
  }

  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      const byId = THREAD_ENSURE_ROUTE.exec(url.pathname);
      if (byId && req.method === "POST") {
        if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
        if (await privateThread(decodeURIComponent(byId[1]))) return (send(res, 404, { error: "not found" }), true);
        const runtimeMode = await reconciler.ensureThread(decodeURIComponent(byId[1]));
        return (send(res, 200, { ok: true, runtimeMode }, noStore), true);
      }
      const chat = CHATS_ROUTE.exec(url.pathname);
      if (chat) return chats(req, res, decodeURIComponent(chat[1]), chat[2] && decodeURIComponent(chat[2]), chat[3]);
      const match = ACCESS_ROUTE.exec(url.pathname);
      if (!match || req.method !== "PUT") return false;
      const slug = match[1];
      if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
      requireJson(req);
      const body = await readBody(req);
      let level = body && typeof body === "object" && "level" in body ? body.level : undefined;
      if (level !== null && !parseAccessLevel(level)) {
        return (send(res, 400, { error: `level must be one of ${ACCESS_LEVELS.join(", ")}, or null` }), true);
      }
      if (askedByPerson(req) && (parseAccessLevel(level) ?? (await defaultLevel())) === "full-access")
        return (send(res, 403, MORE_ACCESS_REFUSED, noStore), true);
      const usual = await defaultLevel();
      const person = askedByPerson(req);
      const from = await levelOf(slug);
      const owners = person ? marks.ownersLevel(slug, from) : null;
      if (person) {
        const asked = parseAccessLevel(level) ?? usual;
        // The owner's own choice given back, "follow the default" included: a level of its own would outlive a stricter default.
        if (asked === (owners ?? usual)) level = owners;
        else if (level === null || !asksMore(asked, owners ?? usual)) return (send(res, 403, ASKS_LESS, noStore), true);
      }
      try {
        await marks.changingLevel(
          slug,
          { person, from, to: parseAccessLevel(level) ?? null },
          () => levelOf(slug),
          kept,
          () => reconciler.setLevel(slug, level, { confirmFullAccess: body.confirmFullAccess === true }),
        );
      } catch (error) {
        if (kept(error)) {
          changed(slug);
          told(req, slug, parseAccessLevel(level) ?? null);
        }
        throw error;
      }
      changed(slug);
      told(req, slug, parseAccessLevel(level) ?? null);
      return (send(res, 200, { ok: true, level }, noStore), true);
    },
  };
}
