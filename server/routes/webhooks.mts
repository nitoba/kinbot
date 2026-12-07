// Webhook routine trigger routes: POST /api/webhooks/:routineId.
import { createRouter, type SendFn } from "./router.mts";
import { safeEqual } from "../safe-equal.mts";
import type { IncomingMessage } from "node:http";

export function createWebhookRoutes({
  webhookToken,
  authed,
  runRoutine,
  mayRun, // fork
  recordAudit,
  send,
}: {
  webhookToken?: string;
  authed: (req: IncomingMessage) => Promise<boolean>;
  runRoutine: (routineId: string) => Promise<unknown>;
  /** fork: whether the routine may fire now. A routine that is switched off, or held by a spend cap, never runs from a webhook. */
  mayRun?: (routineId: string) => Promise<{ ok: true } | { ok: false; why: "disabled" | "paused" }>;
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
      // fork: T3 stays the scheduler, but this route is a way in that T3's own schedule does not guard.
      const may = await mayRun?.(routineId);
      if (may && !may.ok) {
        recordAudit({ action: "webhook.trigger", target: routineId, status: "denied" });
        return send(res, 409, { error: may.why === "paused" ? "This routine is paused by a spending limit." : "This routine is switched off." });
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
