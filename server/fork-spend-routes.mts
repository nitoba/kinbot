// fork: the routes behind spend and caps (issues #55 and #56). The caller has already checked the user is signed in.
//   GET  /api/spend[?fresh=1]             -> SpendView (fork-spend.mts): spend per bot, chat and routine run, and the caps
//   PUT  /api/spend/caps/:key             { limitUsd: number | null } -> 200 SpendView   sets, changes or removes a cap
//   POST /api/spend/caps/:key/continue    -> 200 SpendView   "Continue anyway"
//   POST /api/spend/caps/:key/seen        -> 200 SpendView   the person saw this period's 80% warning (Needs you's "Dismiss")
//   PUT  /api/spend/config                { stallMinutes } -> 200 SpendView   the anomaly kill switch's minutes
// `:key` is `bot:<slug>` or `routine:<task id>`, URL-encoded.
import type { IncomingMessage, ServerResponse } from "node:http";
import { parseCapKey } from "../shared/spend-cap.mts";
import type { SpendGuard } from "./fork-spend.mts";

const ROUTE = /^\/api\/spend(?:\/(config)|\/caps\/([^/]+)(?:\/(continue|seen))?)?$/;
const noStore = { "cache-control": "no-store" };

export function createSpendRoutes({
  guard,
  send,
  readBody,
  requireJson,
  checkOrigin,
  botExists,
}: {
  guard: SpendGuard;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
  botExists: (slug: string) => Promise<boolean>;
}) {
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      const match = ROUTE.exec(url.pathname);
      if (!match) return false;
      const [, config, encodedKey, action] = match;
      try {
        const allow = !config && !encodedKey ? "GET" : action ? "POST" : "PUT";
        if (req.method !== allow) {
          send(res, 405, { error: `Use ${allow}` }, { allow });
          return true;
        }
        if (allow === "GET") {
          // `?fresh=1`: a screen that shows money is open, so the ledger is brought up to date first.
          send(res, 200, await guard.view({ fresh: url.searchParams.get("fresh") === "1" }), noStore);
          return true;
        }
        if (!checkOrigin(req)) {
          send(res, 403, { error: "cross-origin request refused" });
          return true;
        }
        if (config) {
          requireJson(req);
          const { stallMinutes } = (await readBody(req, 1024)) ?? {};
          await guard.setStallMinutes(Number(stallMinutes));
        } else {
          const key = decodeURIComponent(encodedKey ?? "");
          const scope = parseCapKey(key);
          if (!scope) {
            send(res, 400, { error: "A cap is for a bot or a routine." });
            return true;
          }
          if (action === "continue") await guard.continueAnyway(key);
          else if (action === "seen") await guard.markSeen(key);
          else {
            requireJson(req);
            const { limitUsd } = (await readBody(req, 1024)) ?? {};
            if (limitUsd !== null && typeof limitUsd !== "number") {
              send(res, 400, { error: "The limit must be a number of dollars, or null to remove it." });
              return true;
            }
            if (scope.kind === "bot" && !(await botExists(scope.bot))) {
              send(res, 404, { error: "No such bot." });
              return true;
            }
            await guard.setCap(scope, limitUsd);
          }
        }
        send(res, 200, await guard.view({ fresh: true }), noStore);
      } catch (error) {
        const status = (error as { status?: number }).status ?? 500;
        send(res, status, { error: status === 500 ? "Couldn't change the cap." : (error as Error).message });
      }
      return true;
    },
  };
}
