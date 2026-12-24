// The reserve model's routes (#423). The server's owner's alone (route-classes.mts).
//   GET  /api/reserve                       -> ReserveView (shared/reserve.mts)
//   PUT  /api/reserve                       { on?, at?, plans?: { <plan>: Asked | null }, bots?: { <bot>: { mode: "never" } | { mode: "own", choice: Asked } | null } }
//                                           Asked is { model, limit?, acceptsCompany? }. A plan's or bot's null goes back to nothing chosen.
//                                           409 { code, company? } when the choice can't be used or something has to be accepted first:
//                                           `other-company` until `acceptsCompany` names it, `needs-limit` until an account paid by use
//                                           has a limit a month, `no-price` when what it costs isn't known (so no limit could hold).
//   POST /api/reserve/threads/:id/ready     before the app sends a message: the conversation is moved, or brought back, first
//   POST /api/reserve/routines/:id/ready    the same before "Run now"
//   POST /api/reserve/threads/:id/back      "Go back now"
//   POST /api/reserve/threads/:id/cancel    "Cancel the message"
//   POST /api/reserve/threads/:id/resume    goes on with a kept message
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  companyOf,
  paidByUse,
  readChoice,
  RESERVE_AT,
  type BotReserve,
  type ReserveChoice,
  type ReserveProblem,
  type ReserveSettings,
} from "../shared/reserve.mts";
import type { Rate } from "../shared/spend.mts";
import type { Reserve } from "./reserve.mts";
import type { ReserveStore } from "./reserve-store.mts";

/** One conversation and what to do with it, one routine to make ready, or the choices themselves. */
const ROUTE = /^\/api\/reserve(?:\/threads\/([^/]+)\/(ready|back|cancel|resume)|\/routines\/([^/]+)\/ready)?$/;
const ID = /^[\w.:-]{1,120}$/;
const noStore = { "cache-control": "no-store" };

const WORDS: Record<ReserveProblem, string> = {
  "same-model": "That is the model itself.",
  "not-allowed": "The bot may not use that model.",
  gone: "That model isn't available.",
  "sign-in": "That account asks you to sign in again.",
  isolation: "Your bots are isolated, and that doesn't cover this account.",
  "other-company": "The conversations would also go to another company. Accept it first.",
  "needs-limit": "That account is paid by use. Set a limit a month first.",
  "no-price": "What that model costs isn't known yet, so a limit couldn't hold it.",
  "no-meter":
    "That account is paid by use and doesn't say what an answer spends while it runs, so a limit couldn't hold it.",
  "no-cost": "What that account spent this month can't be read now.",
};
const refuse = (code: ReserveProblem, company?: string) =>
  Object.assign(new Error(WORDS[code]), { status: 409, code, company });
const bad = (message: string) => Object.assign(new Error(message), { status: 400 });

const entries = (value: unknown, what: string) => {
  if (value === undefined) return [];
  if (!value || typeof value !== "object" || Array.isArray(value)) throw bad(`${what} must be an object.`);
  const list = Object.entries(value as Record<string, unknown>);
  if (list.some(([id]) => !ID.test(id))) throw bad(`${what} has an id that isn't valid.`);
  return list;
};

export function createReserveRoutes({
  reserve,
  store,
  botInstance,
  priceOf,
  send,
  readBody,
  requireJson,
  checkOrigin,
}: {
  reserve: Reserve;
  store: ReserveStore;
  /** The account a bot runs on; null when the bot doesn't exist. */
  botInstance: (slug: string) => Promise<string | null>;
  /** What a model costs, when that is known. */
  priceOf: (model: string) => Promise<Rate | null>;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
}) {
  /** A choice with everything the owner has to accept accepted, or a refusal that says what is missing. */
  async function accepted(from: string, asked: unknown): Promise<ReserveChoice> {
    const choice = readChoice(asked);
    if (!choice) throw bad("A reserve is { model, limit? }.");
    const problem = await reserve.problemOf(from, choice);
    if (problem) throw refuse(problem);
    const all = await reserve.providers();
    const [source, to] = [from, choice.model.instanceId].map((id) => all.find((entry) => entry.instanceId === id));
    const company = companyOf(to!);
    if (
      (!source || companyOf(source) !== company) &&
      (asked as { acceptsCompany?: unknown }).acceptsCompany !== company
    )
      throw refuse("other-company", company);
    if (!paidByUse(to!)) return { model: choice.model };
    if (!choice.limit) throw refuse("needs-limit", company);
    const price = await priceOf(choice.model.model);
    if (!price) throw refuse("no-price", company);
    return { model: choice.model, limit: choice.limit, price };
  }

  async function patched(patch: Record<string, unknown>): Promise<ReserveSettings> {
    const current = await store.settings();
    const next: ReserveSettings = { ...current, plans: { ...current.plans }, bots: { ...current.bots } };
    if (patch.on !== undefined) {
      if (typeof patch.on !== "boolean") throw bad("on must be true or false.");
      next.on = patch.on;
    }
    if (patch.at !== undefined) {
      const at = RESERVE_AT.find((value) => value === patch.at);
      if (!at) throw bad(`at must be one of ${RESERVE_AT.join(", ")}.`);
      next.at = at;
    }
    for (const [plan, asked] of entries(patch.plans, "plans")) {
      if (asked === null) delete next.plans[plan];
      else next.plans[plan] = await accepted(plan, asked);
    }
    for (const [slug, asked] of entries(patch.bots, "bots")) {
      if (asked === null) {
        delete next.bots[slug];
        continue;
      }
      const instance = await botInstance(slug);
      if (instance === null) throw Object.assign(new Error("There is no such bot."), { status: 404 });
      const { mode, choice } = asked as { mode?: unknown; choice?: unknown };
      let own: BotReserve;
      if (mode === "never") own = { mode };
      else if (mode === "own") own = { mode, choice: await accepted(instance, choice) };
      else throw bad("mode must be own or never.");
      next.bots[slug] = own;
    }
    return next;
  }

  let saving: Promise<unknown> = Promise.resolve();
  const save = (patch: Record<string, unknown>) => {
    const next = saving.then(async () => reserve.setSettings(await patched(patch)));
    saving = next.catch(() => {});
    return next;
  };

  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      const route = ROUTE.exec(url.pathname);
      if (!route) return false;
      const [, thread, verb, routine] = route;
      const action = thread ?? routine;
      try {
        if (!action && req.method === "GET") return (send(res, 200, await reserve.view(), noStore), true);
        if (req.method !== (action ? "POST" : "PUT")) {
          const allow = action ? "POST" : "GET, PUT";
          return (send(res, 405, { error: `Use ${allow}` }, { allow }), true);
        }
        if (!checkOrigin(req)) return (send(res, 403, { error: "cross-origin request refused" }), true);
        if (routine) {
          await reserve.beforeRoutine(decodeURIComponent(routine));
          return (send(res, 200, { ok: true }, noStore), true);
        }
        if (thread) {
          const id = decodeURIComponent(thread);
          if (verb === "ready") {
            await reserve.beforeAnswer(id);
            await reserve.beforeWork(id);
          } else if (verb === "back") await reserve.goBack(id);
          else if (verb === "cancel") await reserve.cancel(id);
          else await reserve.resume(id);
          return (send(res, 200, { ok: true }, noStore), true);
        }
        requireJson(req);
        const body = await readBody(req, 32 * 1024);
        if (!body || typeof body !== "object" || Array.isArray(body)) throw bad("Send an object.");
        await save(body);
        send(res, 200, await reserve.view(), noStore);
      } catch (error) {
        const {
          status = 500,
          code,
          company,
          message,
        } = error as Error & { status?: number; code?: string; company?: string };
        if (status === 500) console.error("[reserve]", message);
        send(res, status, {
          error: status === 500 ? "Couldn't do that." : message,
          ...(status < 500 && code ? { code } : {}),
          ...(company ? { company } : {}),
        });
      }
      return true;
    },
  };
}
