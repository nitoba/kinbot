// (#67) `GET /api/bots/:slug/access` (Details › Access) and `GET /api/isolation/criteria` (Settings › Isolation, "when it turns on
// by default"). Read-only: nothing here changes what a bot can reach.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AccessAnswer } from "../shared/access-view.mts";
import { evaluateCriteria, type CriteriaAnswer, type CriteriaFacts } from "../shared/isolation-default.mts";
import { buildAccessView, type IsolationFacts } from "./access-view.mts";
import type { IsolationPlan } from "./isolation.mts";

type Send = (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string | string[]>) => void;

export function createAccessViewRoutes({
  send,
  plan,
  isolation,
  platform = process.platform,
  getBot,
  isRemote,
  uncovered,
  vault,
  executorFor,
  containersFor,
  hardenedFor,
  since,
  masking,
  now = Date.now,
}: {
  send: Send;
  plan: () => IsolationPlan;
  isolation: () => Promise<IsolationFacts>;
  platform?: string;
  getBot: (slug: string) => Promise<{ slug: string; workspaceRoot: string; adopted?: boolean } | null>;
  isRemote: (bot: { slug: string }) => Promise<boolean>;
  /** The provider instance the bot runs on, when the wrapper isn't around it; null when it is (or it isn't known). */
  uncovered?: (bot: { slug: string }) => Promise<string | null>;
  /** What the bot may use of the Vault (#306). */
  vault: (slug: string) => Promise<{ logins: number; tokens: number }>;
  executorFor: (slug: string) => boolean;
  /** (#168) Whether the owner lets this bot use Podman and Docker. */
  containersFor?: (slug: string) => Promise<boolean>;
  /** (#167) Whether Claude's own sandbox is on in the bot's settings (`hardeningActive`). */
  hardenedFor?: (bot: { slug: string; workspaceRoot: string }) => Promise<boolean>;
  since: () => string | null;
  masking: () => { running: boolean; known: number };
  now?: () => number;
}) {
  const noStore = { "cache-control": "no-store" };
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      const access = /^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/access$/u.exec(url.pathname);
      if (access) {
        if (req.method !== "GET") return (send(res, 405, { error: "Method not allowed" }), true);
        const bot = await getBot(access[1]!);
        if (!bot) return (send(res, 404, { error: "Bot not found" }), true);
        const answer: AccessAnswer = (await isRemote(bot))
          ? { remote: true, slug: bot.slug }
          : buildAccessView({
              plan: plan(),
              bot: { ...bot, uncovered: (await uncovered?.(bot)) ?? null },
              isolation: await isolation(),
              platform,
              vault: await vault(bot.slug),
              executor: executorFor(bot.slug),
              containers: (await containersFor?.(bot.slug)) ?? false,
              hardened: (await hardenedFor?.(bot)) ?? true,
            });
        return (send(res, 200, answer, noStore), true);
      }
      if (url.pathname === "/api/isolation/criteria") {
        if (req.method !== "GET") return (send(res, 405, { error: "Method not allowed" }), true);
        const facts = await isolation();
        const input: CriteriaFacts = {
          platform,
          supported: facts.supported,
          enabled: facts.enabled,
          active: facts.active,
          error: facts.error,
          since: since(),
          now: now(),
          masking: masking(),
        };
        const answer: CriteriaAnswer = evaluateCriteria(input);
        return (send(res, 200, answer, noStore), true);
      }
      return false;
    },
  };
}
