// fork: the route that changes a bot's access level (delivery 4).
//   PUT /api/bots/:slug/access   { level: "ask-first" | "auto-review" | "full-access" | null }
// The caller has already checked the user is signed in. The level is saved first, then applied to the bot's threads.
import type { IncomingMessage, ServerResponse } from "node:http";
import { ACCESS_LEVELS, parseAccessLevel } from "../shared/access-level.mts";
import type { AccessReconciler } from "./fork-access.mts";

const ACCESS_ROUTE = /^\/api\/bots\/([^/]+)\/access$/;

export function createAccessRoutes({
  reconciler,
  botExists,
  send,
  readBody,
  requireJson,
  checkOrigin,
  changed = () => {},
}: {
  reconciler: AccessReconciler;
  botExists: (slug: string) => Promise<boolean>;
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
      if (!match || req.method !== "PUT") return false;
      const slug = match[1];
      requireJson(req);
      if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
      const body = await readBody(req);
      const level = body && typeof body === "object" && "level" in body ? body.level : undefined;
      if (level !== null && !parseAccessLevel(level)) {
        return (send(res, 400, { error: `level must be one of ${ACCESS_LEVELS.join(", ")}, or null` }), true);
      }
      if (!(await botExists(slug))) return (send(res, 404, { error: "Bot not found" }), true);
      try {
        await reconciler.setLevel(slug, level);
      } finally {
        changed(slug);
      }
      return (send(res, 200, { ok: true, level }, { "cache-control": "no-store" }), true);
    },
  };
}
