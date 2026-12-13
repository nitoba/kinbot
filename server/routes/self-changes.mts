// (#297) A bot's changes to itself, for the chat's cards and "What I did":
//   GET  /api/bots/changes?slug=<bot>   -> { changes: ChangeView[] }, newest last, with a short diff each (secrets masked)
//   POST /api/bots/changes/undo         { slug, id } -> { change } | 409 { reason, change? } (stale, gone, undone) | 404
import type { IncomingMessage } from "node:http";
import { createRouter, type SendFn } from "./router.mts";
import type { ChangingBot, SubjectOf } from "../self-change-mcp.mts";
import type { SelfChanges } from "../self-changes.mts";

export function createSelfChangeRoutes({
  changes,
  bot: botOf,
  subjectOf,
  mask,
  onChange,
  send,
  readBody,
  requireJson,
}: {
  changes: SelfChanges;
  bot: (slug: string) => Promise<ChangingBot | null>;
  subjectOf: SubjectOf;
  /** (#180) A secret in a diff line shows as its mark, as in the Instructions tab. */
  mask: <T>(value: T) => T;
  onChange: (slug: string) => void;
  send: SendFn;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
}) {
  const router = createRouter();
  const noStore = { "cache-control": "no-store" };

  router.get("/api/bots/changes", async ({ res, url }) => {
    const bot = await botOf(url.searchParams.get("slug") ?? "");
    if (!bot) return send(res, 404, { error: "Bot not found" });
    return send(res, 200, { changes: mask(await changes.list(bot.slug)) }, noStore);
  });

  router.post("/api/bots/changes/undo", async ({ req, res }) => {
    requireJson(req);
    const body = await readBody(req, 4096);
    const bot = await botOf(String(body?.slug ?? ""));
    if (!bot) return send(res, 404, { error: "Bot not found" });
    const result = await changes.undo(bot.slug, String(body?.id ?? ""), (change) => subjectOf(bot, change));
    if (result.ok) {
      onChange(bot.slug);
      return send(res, 200, { change: mask(result.change) }, noStore);
    }
    if (result.reason === "unknown") return send(res, 404, { reason: "unknown" }, noStore);
    return send(res, 409, { reason: result.reason, change: result.change ? mask(result.change) : undefined }, noStore);
  });

  return router;
}
