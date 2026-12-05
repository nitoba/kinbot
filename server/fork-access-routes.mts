// fork: the routes behind a bot's access level (delivery 4). The caller has already checked the user is signed in.
//   PUT  /api/bots/:slug/access        { level: "ask-first" | "auto-review" | "full-access" | null, confirmFullAccess?: true }
//   POST /api/bots/:slug/access/apply  no body: applies the saved level again to the bot's threads (idempotent)
// A level is saved first, then applied. Raising a bot to Full access needs `confirmFullAccess: true`, else 409: the
// gateway enforces the confirmation, so an old tab or another client can't skip it.
import type { IncomingMessage, ServerResponse } from "node:http";
import { ACCESS_LEVELS, parseAccessLevel } from "../shared/access-level.mts";
import type { AccessReconciler } from "./fork-access.mts";

const ACCESS_ROUTE = /^\/api\/bots\/([^/]+)\/access(\/apply)?$/;

export function createAccessRoutes({
  reconciler,
  send,
  readBody,
  requireJson,
  checkOrigin,
  changed = () => {},
}: {
  reconciler: AccessReconciler;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
  /** Told after the level was saved, applied or not, so other devices reload the bot. */
  changed?: (slug: string) => void;
}) {
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      const match = ACCESS_ROUTE.exec(url.pathname);
      if (!match) return false;
      const slug = match[1];
      const apply = match[2] !== undefined;
      if (req.method !== (apply ? "POST" : "PUT")) return false;
      if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
      const noStore = { "cache-control": "no-store" };
      if (apply) {
        await reconciler.applyCurrent(slug);
        return (send(res, 200, { ok: true }, noStore), true);
      }
      requireJson(req);
      const body = await readBody(req);
      const level = body && typeof body === "object" && "level" in body ? body.level : undefined;
      if (level !== null && !parseAccessLevel(level)) {
        return (send(res, 400, { error: `level must be one of ${ACCESS_LEVELS.join(", ")}, or null` }), true);
      }
      try {
        await reconciler.setLevel(slug, level, { confirmFullAccess: body.confirmFullAccess === true });
      } catch (error) {
        // A 502 means the level was saved and only T3 refused part of it; a 404 or 409 saved nothing.
        const status = (error as { status?: number }).status;
        if (status !== 404 && status !== 409) changed(slug);
        throw error;
      }
      changed(slug);
      return (send(res, 200, { ok: true, level }, noStore), true);
    },
  };
}
