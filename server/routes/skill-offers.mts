// The skills bots offer to learn (skill-offers.mts), for the server's owner and nobody else, whatever a person's role
// (route-classes.mts `owner`):
//   GET  /api/skill-offers                  -> { offers, off }
//   PUT  /api/skill-offers/settings         { slug, on } -> { offers, off }
//   GET  /api/skill-offers/:id              -> OfferPreview ("See first")
//   POST /api/skill-offers/:id/accept       OfferAccept -> { offer } | 409 { code }
//   POST /api/skill-offers/:id/decline|reopen|undo -> { offer }
import type { IncomingMessage } from "node:http";
import type { OfferAccept } from "../../shared/skill-offers.mts";
import type { SkillOffers } from "../skill-offers.mts";
import { createRouter, type RouteContext, type SendFn } from "./router.mts";

export const SKILL_OFFER_ROUTE = /^\/api\/skill-offers\/([0-9a-f-]{36})(?:\/(accept|decline|reopen|undo))?$/u;

export function createSkillOfferRoutes({
  offers,
  isOwner,
  knowsBot,
  send,
  readBody,
  requireJson,
  checkOrigin,
}: {
  offers: SkillOffers;
  /** Asked besides the gate: an offer is never a person's to see or answer. */
  isOwner: (req: IncomingMessage) => boolean;
  knowsBot: (slug: string) => Promise<boolean>;
  send: SendFn;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
}) {
  const router = createRouter();
  const noStore = { "cache-control": "no-store" };
  const guarded =
    (write: boolean, handler: (context: RouteContext) => Promise<unknown>) => async (context: RouteContext) => {
      const { req, res } = context;
      if (!isOwner(req)) return send(res, 404, { error: "not found" });
      if (write && !checkOrigin(req)) return send(res, 403, { error: "forbidden origin" });
      if (write) requireJson(req);
      try {
        return send(res, 200, await handler(context), noStore);
      } catch (error) {
        const { status, code, message } = error as { status?: number; code?: string; message?: string };
        if (!status) throw error;
        return send(res, status, { error: message, ...(code ? { code } : {}) }, noStore);
      }
    };
  const bad = (message: string) => Object.assign(new Error(message), { status: 400 });

  router.get(
    "/api/skill-offers",
    guarded(false, () => offers.list()),
  );
  router.put(
    "/api/skill-offers/settings",
    guarded(true, async ({ req }) => {
      const { slug, on } = (await readBody(req, 1 << 10)) ?? {};
      if (typeof slug !== "string" || typeof on !== "boolean") throw bad("Send slug, and on: true or false.");
      if (!(await knowsBot(slug))) throw Object.assign(new Error("Bot not found"), { status: 404 });
      await offers.setOffers(slug, on);
      return offers.list();
    }),
  );
  router.get(
    SKILL_OFFER_ROUTE,
    guarded(false, async ({ match }) => {
      if (match![2]) throw Object.assign(new Error("not found"), { status: 404 });
      return offers.preview(match![1]!);
    }),
  );
  router.post(
    SKILL_OFFER_ROUTE,
    guarded(true, async ({ req, match }) => {
      const [, id, action] = match!;
      const body = ((await readBody(req, 32 << 10)) ?? {}) as OfferAccept;
      if (action === "accept") {
        if (typeof body.hash !== "string") throw bad("Send the hash of the offer you were shown.");
        return { offer: await offers.accept(id!, body) };
      }
      if (action === "decline" || action === "reopen" || action === "undo") return { offer: await offers[action](id!) };
      throw Object.assign(new Error("not found"), { status: 404 });
    }),
  );
  return router;
}
