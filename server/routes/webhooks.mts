// Webhook routine trigger routes: POST /api/webhooks/:routineId.
import { createRouter, type SendFn } from "./router.mts";
import { safeEqual } from "../safe-equal.mts";
import type { IncomingMessage } from "node:http";

const HELD = {
  paused: "This routine is paused by a spending limit.",
  author:
    "This routine is paused: the person it runs for left the organization or may no longer have routines. The server owner can take it over in Routines.",
};

export function createWebhookRoutes({
  webhookToken,
  authed,
  runRoutine,
  mayRun,
  recordAudit,
  send,
}: {
  webhookToken?: string;
  authed: (req: IncomingMessage) => Promise<boolean>;
  runRoutine: (routineId: string) => Promise<unknown>;
  /**
   * Whether the routine may fire now. One a spend cap holds (`paused`), or whose author lost the access it runs with (`author`), never
   * runs from a webhook; any other reaches T3, which decides.
   */
  mayRun?: (routineId: string) => Promise<{ ok: true } | { ok: false; why: keyof typeof HELD }>;
  recordAudit: (entry: { action: string; target?: string; status?: "ok" | "error" | "denied" }) => void;
  send: SendFn;
}) {
  const router = createRouter();

  router.post(/^\/api\/webhooks\/([\w:%.-]{1,600})$/, async ({ req, res, match }) => {
    const routineId = decodeURIComponent(match![1]);
    const header = String(req.headers.authorization ?? "");
    const bearer = /^Bearer\s+(.+)$/i.exec(header)?.[1]?.trim() ?? "";
    const tokenOk = Boolean(webhookToken && bearer && safeEqual(bearer, webhookToken));
    if (!tokenOk && !(await authed(req))) {
      recordAudit({ action: "webhook.trigger", target: routineId, status: "denied" });
      return send(res, 401, { error: "unauthorized" });
    }
    try {
      // T3 stays the scheduler, but this route is a way in that T3's own schedule does not guard.
      const may = await mayRun?.(routineId);
      if (may && !may.ok) {
        recordAudit({ action: "webhook.trigger", target: routineId, status: "denied" });
        return send(res, 409, { error: HELD[may.why] });
      }
      await runRoutine(routineId);
      recordAudit({ action: "webhook.trigger", target: routineId, status: "ok" });
      return send(res, 202, { ok: true, routineId }, { "cache-control": "no-store" });
    } catch (error) {
      recordAudit({ action: "webhook.trigger", target: routineId, status: "error" });
      return send(res, 502, { error: error instanceof Error ? error.message : "Couldn't trigger routine" });
    }
  });

  return { handle: router.handle };
}
