// The routes of a bot's pause (section 54). Who may: the server's owner, and whoever manages the bot (the gate asks `bot.manage` for
// every path under a bot). Everybody else learns only that a bot they can reach is paused and until when.
//   GET    /api/bot-pauses                     -> { bots: BotPauseView[] } for the owner; { notices: PauseNotice[] } for a person
//   GET    /api/bots/:slug/pause               -> { pause: BotPauseView | null }
//   POST   /api/bots/:slug/pause               { until: string | null, running: "finish" | "stop" }
//   DELETE /api/bots/:slug/pause               back now
//   POST   /api/bots/:slug/pause/(retry|all|leave)
//   POST   /api/bots/:slug/pause/kept/:id      "Answer"
//   DELETE /api/bots/:slug/pause/kept/:id      "Remove"
//   POST   /api/bots/:slug/pause/missed/:id    "Run"
import type { IncomingMessage, ServerResponse } from "node:http";
import type { BotPauseView } from "../shared/bot-pause.mts";
import type { BotPause } from "./bot-pause.mts";

export const PAUSES_ROUTE = "/api/bot-pauses";
export const PAUSE_ROUTE =
  /^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/pause(?:\/(retry|all|leave)|\/(kept|missed)\/([^/]{1,900}))?$/u;

/** A pause as somebody who only manages the bot is shown it: how it stands, and nothing of what anybody wrote or named. */
const forManager = (view: BotPauseView | null): BotPauseView | null =>
  view && {
    ...view,
    finishing: view.finishing.map(() => ({ threadId: "", title: "" })),
    trouble: view.trouble && { ...view.trouble, routines: view.trouble.routines.map((one) => ({ ...one, title: "" })) },
    kept: [],
    missed: [],
    held: [],
  };

export function createBotPauseRoutes({
  pause,
  send,
  readBody,
  checkOrigin,
  botExists,
  personSees,
}: {
  pause: BotPause;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  checkOrigin: (req: IncomingMessage) => boolean;
  botExists: (slug: string) => Promise<boolean>;
  /** Null for the server's owner; for a person, the bots they may talk to or manage. */
  personSees: (req: IncomingMessage) => Promise<((slug: string) => boolean) | null>;
}) {
  return async function handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    const answer = (status: number, body: unknown) => {
      send(res, status, body, { "cache-control": "no-store" });
      return true;
    };
    try {
      if (url.pathname === PAUSES_ROUTE) {
        if (req.method !== "GET") return answer(405, { error: "Use GET" });
        const sees = await personSees(req);
        return answer(
          200,
          sees ? { notices: (await pause.notices()).filter(({ slug }) => sees(slug)) } : await pause.views(),
        );
      }
      const match = PAUSE_ROUTE.exec(url.pathname);
      if (!match) return false;
      const [, slug = "", verb, list, encoded] = match;
      if (!(await botExists(slug))) return answer(404, { error: "No such bot." });
      const { method } = req;
      // Whoever manages the bot may pause it and bring it back. What waits is the owner's to read and to answer: their own chats,
      // their phone, and rooms this person may not be in.
      const person = (await personSees(req)) !== null;
      const shown = (view: BotPauseView | null) => (person ? forManager(view) : view);
      if (person && (list || verb === "all" || verb === "leave")) return answer(404, { error: "not found" });
      if (method === "GET" && !verb && !list) return answer(200, { pause: shown(await pause.view(slug)) });
      if (method !== "POST" && !(method === "DELETE" && !verb && list !== "missed"))
        return answer(405, { error: "Use another method" });
      if (!checkOrigin(req)) return answer(403, { error: "cross-origin request refused" });
      if (list) {
        const id = decodeURIComponent(encoded!);
        const done =
          list === "missed"
            ? pause.runMissed(slug, id)
            : method === "DELETE"
              ? pause.remove(slug, id)
              : pause.answer(slug, id);
        return answer(200, { pause: await done });
      }
      if (verb)
        return answer(200, {
          pause: shown(
            await (verb === "retry" ? pause.retry(slug) : verb === "all" ? pause.doAll(slug) : pause.leave(slug)),
          ),
        });
      if (method === "DELETE") return answer(200, { pause: shown(await pause.resume(slug)) });
      const body = (await readBody(req, 1024)) ?? {};
      const until = body.until === null ? null : typeof body.until === "string" ? body.until : undefined;
      if (until === undefined || (until !== null && !Number.isFinite(Date.parse(until))))
        return answer(400, { error: "Say until when, or null." });
      if (body.running !== "finish" && body.running !== "stop")
        return answer(400, { error: 'Say what happens to its work: "finish" or "stop".' });
      return answer(200, {
        pause: shown(await pause.pause(slug, { until: until && new Date(until).toISOString(), running: body.running })),
      });
    } catch (error) {
      const { status, code } = error as { status?: number; code?: string };
      if (!status) console.error("pause:", (error as Error).message);
      return answer(status ?? 502, {
        error: status ? (error as Error).message : "Kinbot couldn't do that just now.",
        ...(typeof code === "string" ? { code } : {}),
      });
    }
  };
}
