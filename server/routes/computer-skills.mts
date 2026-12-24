// The owner's own skills of this computer (skills-computer.mts), for the server's owner and nobody else (route-classes.mts `owner`):
//   GET  /api/computer-skills                          -> { skills }
//   POST /api/computer-skills/review  { ids, bot }     -> ComputerReview: each one set aside, and what it can run
//   POST /api/computer-skills/copy    { items, bot, confirm? } -> CopyOutcome | 409 { code: "confirm" } until `confirm`
//   GET  /api/computer-skills/compare?bot=&name=&hash= -> what the bot has under that name beside it
//   GET  /api/computer-skills/changes?bot=             -> { changes }: copies whose original is different now
//   GET  /api/computer-skills/change?bot=&name=        -> what changed in one
//   POST /api/computer-skills/keep    { bot, name }    -> { changes }
import type { IncomingMessage } from "node:http";
import type { ComputerReview } from "../../shared/skills-computer.mts";
import type { Bot } from "../main-bot.mts";
import type { ComputerSkillsStore } from "../skills-computer.mts";
import { driverOf } from "../skills-routes.mts";
import { isSkillName } from "../skills-source.mts";
import { createRouter, type RouteContext, type SendFn } from "./router.mts";

/** At most this many in one go. */
const MAX_ITEMS = 60;
const failure = (status: number, message: string, code?: string) =>
  Object.assign(new Error(message), { status, ...(code ? { code } : {}) });

const at = (bot: Bot) => ({ slug: bot.slug, cwd: bot.workspaceRoot });

export function createComputerSkillsRoutes({
  store,
  isOwner,
  getBot,
  isRemote,
  hasNeverRule,
  heardBy,
  send,
  readBody,
  requireJson,
  checkOrigin,
}: {
  store: ComputerSkillsStore;
  /** Asked besides the gate: these are never a person's to see. */
  isOwner: (req: IncomingMessage) => boolean;
  getBot: (slug: string) => Promise<Bot | null>;
  isRemote: (bot: Bot) => Promise<boolean>;
  hasNeverRule: (slug: string) => Promise<boolean>;
  /** Whether what the bot learns may be heard by somebody besides the owner (skill-offer-parts.mts). */
  heardBy: (slug: string) => Promise<boolean>;
  send: SendFn;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
}) {
  const router = createRouter();
  const isHeard = (slug: string) => heardBy(slug).catch(() => true);
  async function localBot(slug: unknown): Promise<Bot> {
    const bot = typeof slug === "string" ? await getBot(slug) : null;
    if (!bot) throw failure(404, "Bot not found");
    if (await isRemote(bot)) throw failure(409, "Skills for bots on another machine come later.", "remote");
    return bot;
  }
  const guarded =
    (write: boolean, handler: (context: RouteContext, body: any) => Promise<unknown>) =>
    async (context: RouteContext) => {
      const { req, res } = context;
      if (!isOwner(req)) return send(res, 404, { error: "not found" });
      if (write && !checkOrigin(req)) return send(res, 403, { error: "forbidden origin" });
      if (write) requireJson(req);
      const noStore = { "cache-control": "no-store" };
      try {
        return send(res, 200, await handler(context, write ? ((await readBody(req, 64 << 10)) ?? {}) : null), noStore);
      } catch (error) {
        const { status, code, message } = error as { status?: number; code?: string; message?: string };
        // The system's own words may hold a path of the owner's: they stay in the log.
        if (!status) console.warn("skills from the computer:", message);
        return send(
          res,
          status ?? 500,
          { error: status ? message : "Kinbot couldn't do that. Try again.", ...(status && code ? { code } : {}) },
          noStore,
        );
      }
    };

  router.get(
    "/api/computer-skills",
    guarded(false, async () => ({ skills: await store.list() })),
  );
  router.post(
    "/api/computer-skills/review",
    guarded(true, async (_context, body): Promise<ComputerReview> => {
      const bot = await localBot(body.bot);
      const ids: unknown = body.ids;
      if (!Array.isArray(ids) || !ids.length || ids.length > MAX_ITEMS || ids.some((id) => typeof id !== "string"))
        throw failure(400, `Pick from 1 to ${MAX_ITEMS} skills.`);
      return {
        ...(await store.review([...new Set(ids as string[])], at(bot))),
        bot: {
          slug: bot.slug,
          name: bot.name,
          codex: driverOf(bot) === "codex",
          never: await hasNeverRule(bot.slug),
          heard: await isHeard(bot.slug),
        },
      };
    }),
  );
  router.post(
    "/api/computer-skills/copy",
    guarded(true, async (_context, body) => {
      const bot = await localBot(body.bot);
      const items = Array.isArray(body.items) ? (body.items as Record<string, unknown>[]) : [];
      if (!items.length || items.length > MAX_ITEMS) throw failure(400, `Pick from 1 to ${MAX_ITEMS} skills.`);
      const wanted = items.map((item) => {
        if (typeof item?.id !== "string" || typeof item.hash !== "string" || !isSkillName(item.as))
          throw failure(400, "Send each skill as you were shown it.");
        return { id: item.id, hash: item.hash, as: item.as, name: String(item.name ?? item.as).slice(0, 80) };
      });
      // What the page asks a yes for is asked here too, so another client can't skip it.
      const powers = await Promise.all(wanted.map((item) => store.powers(item.hash)));
      const asks = powers.some(
        (runs) =>
          runs &&
          (runs.programs > 0 || runs.inline.length > 0 || runs.hooks || runs.allowedTools !== null || runs.partial),
      );
      if ((asks || driverOf(bot) === "codex") && body.confirm !== true)
        throw failure(409, "This one needs a yes first.", "confirm");
      return store.copy(wanted, at(bot));
    }),
  );
  const named = async (url: URL) => {
    const bot = await localBot(url.searchParams.get("bot"));
    const name = url.searchParams.get("name");
    if (!isSkillName(name)) throw failure(400, "That skill's name isn't one Kinbot can use.");
    return { bot, name };
  };
  router.get(
    "/api/computer-skills/compare",
    guarded(false, async ({ url }) => {
      const { bot, name } = await named(url);
      return store.compare(url.searchParams.get("hash") ?? "", bot.workspaceRoot, name);
    }),
  );
  router.get(
    "/api/computer-skills/changes",
    guarded(false, async ({ url }) => {
      const bot = await localBot(url.searchParams.get("bot"));
      return { changes: await store.changes(bot.slug) };
    }),
  );
  router.get(
    "/api/computer-skills/change",
    guarded(false, async ({ url }) => {
      const { bot, name } = await named(url);
      return { ...(await store.changed(bot.slug, name)), heard: await isHeard(bot.slug) };
    }),
  );
  router.post(
    "/api/computer-skills/keep",
    guarded(true, async (_context, body) => {
      const bot = await localBot(body.bot);
      if (!isSkillName(body.name)) throw failure(400, "That skill's name isn't one Kinbot can use.");
      await store.keep(bot.slug, body.name);
      return { changes: await store.changes(bot.slug) };
    }),
  );
  return router;
}
