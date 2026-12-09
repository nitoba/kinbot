// fork (#67): `GET /api/bots/:slug/access` (Details › Access) and `GET /api/isolation/criteria` (Settings › Isolation, "when it turns on
// by default"). Read-only: nothing here changes what a bot can reach.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AccessAnswer } from "../shared/fork-access-view.mts";
import { evaluateCriteria, type CriteriaAnswer, type CriteriaFacts } from "../shared/fork-isolation-default.mts";
import { buildAccessView, type IsolationFacts } from "./fork-access-view.mts";
import type { IsolationPlan } from "./fork-isolation.mts";

type Send = (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string | string[]>) => void;

export function createAccessViewRoutes({
  send,
  plan,
  isolation,
  platform = process.platform,
  getBot,
  isRemote,
  vault,
  executorFor,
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
  vault: () => Promise<{ logins: number; tokens: number }>;
  executorFor: (slug: string) => boolean;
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
              bot,
              isolation: await isolation(),
              platform,
              vault: await vault(),
              executor: executorFor(bot.slug),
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
