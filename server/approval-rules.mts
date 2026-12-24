// a bot's "Always allow" and "Never allow" rules (issue #62) and what the gateway answered with them. The files are
// kept in the keys' folder (`~/.config/kinbot/keys/<install>/`, app-keys.mts), which the isolation wrapper hides whole and
// no bot-writable folder holds: a bot is told to edit its own folder, and `.botapp` under the bots' folder is writable from
// inside its sandbox, so a rule kept there could be removed by the bot it limits. The access levels are kept there too (access-levels.mts). The model (scopes, matching, "Never" wins) is shared/approval-rules.mts;
// answering T3's requests with them is approval-enforcer.mts.
//   GET    /api/approval-rules                 -> { rules: { [slug]: ApprovalRule[] } }
//   POST   /api/bots/:slug/approval-rules      { effect, scope }          -> 201 { rules }  (the same rule twice is one rule)
//   PATCH  /api/bots/:slug/approval-rules/:id  { effect?, scope? }        -> { rules }
//   DELETE /api/bots/:slug/approval-rules/:id                             -> { rules }
//   GET    /api/approval-decisions             -> { decisions: { [requestId]: Decision } }: what the gateway answered, for the card
// A change is told to `onChange`, so every tab and device follows at once. A change to a bot that has, or had, a Never rule is
// also `apply`'d before the answer: the bot's threads are moved to (or back from) the mode where T3 asks. If that fails the
// rule is saved but not active, and the answer says so (502 `not-applied`) instead of showing it as active.
// (#306) A person (an organization's admin or owner) only tightens: adds a "Never" rule, removes an "Always allow" one, or turns
// one into "Never". Anything that lets a bot do more by itself is the server owner's (403 `server-owner-only`, nothing saved).
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import {
  hasNever,
  MAX_RULES,
  parseEffect,
  parseRules,
  parseScope,
  sameScope,
  type ApprovalRule,
  type RuleEffect,
  type RuleScope,
} from "../shared/approval-rules.mts";
import { askedByPerson, MORE_ACCESS_REFUSED } from "./gate.mts";
import { replaceFile } from "./safe-write.mts";

const httpError = (message: string, status: number, code?: string) =>
  Object.assign(new Error(message), { status, ...(code ? { code } : {}) });

export type RulesBySlug = Readonly<Record<string, readonly ApprovalRule[]>>;

export function createApprovalRuleStore({
  file,
  now = () => new Date(),
  newId = randomUUID,
  onChange = () => {},
  beforeWrite = () => {},
}: {
  file: string;
  now?: () => Date;
  newId?: () => string;
  /** Run before every write: it throws when the folder is no longer the real, closed one (`assertAppKeys`). */
  beforeWrite?: () => void;
  /** Told the slug whose rules changed, after the change was saved. */
  onChange?: (slug: string) => void;
}) {
  let chain: Promise<unknown> = Promise.resolve();
  const exclusive = <T,>(job: () => Promise<T>): Promise<T> => {
    const next = chain.then(job);
    chain = next.catch(() => {});
    return next;
  };

  /** The file's rules. A missing file is no rules; a file that can't be read is an error, not "no rules": a "Never" that vanished by mistake would let a blocked action through. */
  async function read(): Promise<Map<string, ApprovalRule[]>> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await fs.readFile(file, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Map();
      throw new Error(`Kinbot couldn't read ${file}, so it won't guess a bot's rules. Fix or remove that file.`, {
        cause: error,
      });
    }
    const bySlug = new Map<string, ApprovalRule[]>();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return bySlug;
    for (const [slug, value] of Object.entries(parsed)) {
      const rules = parseRules(value);
      if (rules.length) bySlug.set(slug, rules);
    }
    return bySlug;
  }
  async function write(bySlug: ReadonlyMap<string, readonly ApprovalRule[]>) {
    beforeWrite();
    await fs.mkdir(path.dirname(file), { recursive: true });
    await replaceFile(file, JSON.stringify(Object.fromEntries(bySlug), null, 2) + "\n");
  }
  async function change(slug: string, edit: (rules: ApprovalRule[]) => ApprovalRule[] | null) {
    return exclusive(async () => {
      const bySlug = await read();
      const before = bySlug.get(slug) ?? [];
      const after = edit([...before]);
      if (!after) return before;
      if (after.length) bySlug.set(slug, after);
      else bySlug.delete(slug);
      await write(bySlug);
      onChange(slug);
      return after;
    });
  }

  return {
    all: (): Promise<RulesBySlug> => exclusive(async () => Object.fromEntries(await read())),
    get: (slug: string): Promise<readonly ApprovalRule[]> => exclusive(async () => (await read()).get(slug) ?? []),
    /** Adds a rule; the same effect and scope again is the rule already there. A scope can't be both allowed and blocked: "Never" takes the other's place. */
    add: (slug: string, effect: RuleEffect, scope: RuleScope) =>
      change(slug, (rules) => {
        if (rules.some((rule) => rule.effect === effect && sameScope(rule.scope, scope))) return null;
        const kept = effect === "never" ? rules.filter((rule) => !sameScope(rule.scope, scope)) : rules;
        if (effect === "allow" && rules.some((rule) => rule.effect === "never" && sameScope(rule.scope, scope)))
          throw httpError("That is blocked by a Never rule. Remove the Never rule first.", 409, "blocked-by-never");
        if (kept.length >= MAX_RULES)
          throw httpError(`A bot can have ${MAX_RULES} rules at most.`, 409, "too-many-rules");
        return [...kept, { id: newId(), effect, scope, createdAt: now().toISOString() }];
      }),
    update: (slug: string, id: string, patch: { effect?: RuleEffect; scope?: RuleScope }) =>
      change(slug, (rules) => {
        const index = rules.findIndex((rule) => rule.id === id);
        if (index === -1) throw httpError("No such rule.", 404, "no-rule");
        const next = {
          ...rules[index],
          ...(patch.effect ? { effect: patch.effect } : {}),
          ...(patch.scope ? { scope: patch.scope } : {}),
        };
        if (rules.some((rule, at) => at !== index && rule.effect === next.effect && sameScope(rule.scope, next.scope)))
          return rules.filter((_, at) => at !== index);
        rules[index] = next;
        return rules;
      }),
    remove: (slug: string, id: string) =>
      change(slug, (rules) => {
        const kept = rules.filter((rule) => rule.id !== id);
        return kept.length === rules.length ? null : kept;
      }),
    /** A deleted bot's rules go with it. */
    removeBot: (slug: string) => change(slug, () => []),
  };
}
export type ApprovalRuleStore = ReturnType<typeof createApprovalRuleStore>;

// ---- what the gateway answered ----

export type Decision = {
  /** "never": a Never rule declined it. "allow": an Always allow rule accepted it. "level": the bot's level (Full access) accepted it. */
  effect: "never" | "allow" | "level";
  scope: RuleScope | null;
  at: string;
};
const MAX_DECISIONS = 300;

/** The last answers the gateway gave, by request id, kept on disk so a card reads "Blocked by a Never rule" after a restart. */
export function createDecisionLog({
  file,
  now = () => new Date(),
  beforeWrite = () => {},
}: {
  file: string;
  now?: () => Date;
  /** Run before every write, like the rule store's. */
  beforeWrite?: () => void;
}) {
  let state: Map<string, Decision> | null = null;
  let chain: Promise<unknown> = Promise.resolve();
  const queued = <T,>(job: () => Promise<T>): Promise<T> => {
    const next = chain.then(job);
    chain = next.catch(() => {});
    return next;
  };
  async function load() {
    if (state) return state;
    try {
      const raw = JSON.parse(await fs.readFile(file, "utf8")) as Record<string, Decision>;
      state = new Map(
        Object.entries(raw).filter(
          ([, value]) => value && (value.effect === "never" || value.effect === "allow" || value.effect === "level"),
        ),
      );
    } catch {
      state = new Map();
    }
    return state;
  }
  return {
    all: () => queued(async () => Object.fromEntries(await load())),
    record: (requestId: string, effect: Decision["effect"], scope: RuleScope | null) =>
      queued(async () => {
        const decisions = await load();
        decisions.delete(requestId);
        decisions.set(requestId, { effect, scope, at: now().toISOString() });
        while (decisions.size > MAX_DECISIONS) decisions.delete(decisions.keys().next().value!);
        beforeWrite();
        await fs.mkdir(path.dirname(file), { recursive: true });
        await replaceFile(file, JSON.stringify(Object.fromEntries(decisions), null, 2) + "\n");
      }),
  };
}
export type DecisionLog = ReturnType<typeof createDecisionLog>;

// ---- routes ----

const RULES = /^\/api\/bots\/([^/]+)\/approval-rules(?:\/([^/]+))?$/;

export function createApprovalRuleRoutes({
  store,
  decisions,
  send,
  readBody,
  requireJson,
  checkOrigin,
  knowsBot = async () => true,
  isRemote = async () => false,
  apply = async () => {},
  told = () => {},
}: {
  /** (custom roles) A bot's rules were changed, for the action log. */
  told?: (req: IncomingMessage, slug: string) => void;
  store: ApprovalRuleStore;
  decisions: DecisionLog;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
  /** Whether a bot of that slug exists: a rule for a bot that isn't there is refused, not stored. */
  knowsBot?: (slug: string) => Promise<boolean>;
  /** The bot's threads live on another machine's T3, which the gateway can't answer for: a rule would be saved and never applied. */
  isRemote?: (slug: string) => Promise<boolean>;
  /** Makes the bot's threads follow its rules (the mode where T3 asks, Claude's sandbox settings). Rejects when it couldn't. */
  apply?: (slug: string) => Promise<void>;
}) {
  const noStore = { "cache-control": "no-store" };
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      if (url.pathname === "/api/approval-rules" && req.method === "GET")
        return (send(res, 200, { rules: await store.all() }, noStore), true);
      if (url.pathname === "/api/approval-decisions" && req.method === "GET")
        return (send(res, 200, { decisions: await decisions.all() }, noStore), true);
      const match = RULES.exec(url.pathname);
      if (!match) return false;
      const slug = decodeURIComponent(match[1]);
      const id = match[2] ? decodeURIComponent(match[2]) : undefined;
      if (!["POST", "PATCH", "DELETE"].includes(req.method ?? "")) return false;
      if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
      if (!(await knowsBot(slug))) return (send(res, 404, { error: "Bot not found" }), true);
      // Removing a rule is always allowed; adding or editing one that nothing here could apply is refused, like an access level.
      if (req.method !== "DELETE" && (await isRemote(slug)))
        return (
          send(
            res,
            409,
            {
              error:
                "This bot runs on another machine, and rules only reach this machine's T3 for now. Bring it back here first.",
              code: "remote-rules",
            },
            noStore,
          ),
          true
        );
      try {
        const before = await store.get(slug);
        // A change that touches a bot with a Never rule moves its threads to (or back from) the mode where T3 asks, before the
        // answer: a rule that isn't active yet is never shown as active.
        const done = async (status: number, rules: readonly ApprovalRule[]) => {
          told(req, slug);
          if (hasNever(before) || hasNever(rules)) {
            try {
              await apply(slug);
            } catch (error) {
              return (
                send(
                  res,
                  502,
                  {
                    error: `Saved, but not active yet: ${(error as Error)?.message ?? error} Kinbot keeps trying.`,
                    code: "not-applied",
                    rules,
                  },
                  noStore,
                ),
                true
              );
            }
          }
          return (send(res, status, { rules }, noStore), true);
        };
        const person = askedByPerson(req);
        const refused = () => (send(res, 403, MORE_ACCESS_REFUSED, noStore), true);
        const existing = id ? before.find((rule) => rule.id === id) : undefined;
        if (req.method === "DELETE") {
          if (!id) return false;
          if (person && existing && existing.effect !== "allow") return refused();
          return await done(200, await store.remove(slug, id));
        }
        requireJson(req);
        const body = (await readBody(req, 8 << 10)) ?? {};
        const effect = parseEffect(body.effect);
        const scope = body.scope === undefined ? undefined : parseScope(body.scope);
        // A new rule, or the rule a change makes, that isn't "Never"; or a "Never" rule moved off what it blocked.
        if (person && req.method === "POST" && effect && effect !== "never") return refused();
        if (
          person &&
          req.method === "PATCH" &&
          existing &&
          (existing.effect !== "allow" || (effect ?? existing.effect) !== "never")
        )
          return refused();
        if (req.method === "POST") {
          if (id) return false;
          if (!effect || !scope)
            return (
              send(
                res,
                400,
                { error: "A rule needs an effect (allow or never) and a scope.", code: "bad-rule" },
                noStore,
              ),
              true
            );
          return await done(201, await store.add(slug, effect, scope));
        }
        if (!id) return false;
        if ((body.effect !== undefined && !effect) || (body.scope !== undefined && !scope))
          return (send(res, 400, { error: "That isn't a valid rule.", code: "bad-rule" }, noStore), true);
        return await done(
          200,
          await store.update(slug, id, { ...(effect ? { effect } : {}), ...(scope ? { scope } : {}) }),
        );
      } catch (error) {
        const failed = error as { status?: number; code?: string; message?: string };
        if (!failed.status) throw error;
        return (send(res, failed.status, { error: failed.message, code: failed.code }, noStore), true);
      }
    },
  };
}
