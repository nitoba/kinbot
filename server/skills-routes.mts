// (#120) The routes behind the skills store. The caller has already checked the user is signed in.
//   GET    /api/skills/search?q=&tab=popular|official&category=     -> { hits, stale }   (cached; 503 { code: "offline" | "down" } with nothing cached)
//   GET    /api/skills/detail?repo=&skill=[&sha=]                   -> one skill at one commit: files, what it can run, the audit
//   GET    /api/skills/repo?link=                                    -> the skills in a GitHub link ("Add from a GitHub link")
//   GET    /api/skills/where?repo=&skill=&sha=                       -> per bot: has it, up to date, remote, driver
//   POST   /api/skills/install  { repo, skill, sha, bots: [slug], confirm? } -> 202 { job }   (409 { code: "confirm", reasons } until `confirm`)
//   GET    /api/skills/jobs/:id                                      -> the job: five steps, and each bot's outcome
//   POST   /api/skills/jobs/:id/cancel
//   GET    /api/bots/:slug/skills                                    -> what the bot has: from the store, by hand
//   GET    /api/bots/:slug/skills/updates                            -> which store skills have a newer version
//   GET    /api/bots/:slug/skills/:name/diff[?to=<sha>]              -> what an update (or an edit made here) changes
//   DELETE /api/bots/:slug/skills/:name
// A bot on another machine answers `409 { code: "remote" }`: its folder isn't here, so the store says so instead of failing.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Bot } from "./main-bot.mts";
import { stepAt, type createSkillsJobs, type Job } from "./skills-bots.mts";
import type { SkillsCatalog } from "./skills-catalog.mts";
import { isCommitSha, isSkillName, parseGithubSource } from "./skills-source.mts";
import type { ComputerSkillsStore } from "./skills-computer.mts";
import type { SkillsStore } from "./skills-store.mts";
import type { Unread } from "./skills-tree.mts";

const SKILLS_ROUTE = /^\/api\/skills\/(search|detail|repo|where|install|jobs\/[^/]+(?:\/cancel)?)$/;
const BOT_ROUTE = /^\/api\/bots\/([^/]+)\/skills(?:\/(updates)|\/([^/]+)(?:\/(diff))?)?$/;

const noStore = { "cache-control": "no-store" };
const fail = (status: number, message: string, extra: Record<string, unknown> = {}) =>
  Object.assign(new Error(message), { status, ...extra });

/** Which agent runs a bot, for the stronger note about Codex (it runs outside Kinbot's sandbox). */
export const driverOf = (bot: Bot): "codex" | "claude" | "other" => {
  const id = String((bot.model as { instanceId?: unknown } | undefined)?.instanceId ?? "");
  return /codex/i.test(id) ? "codex" : /claude/i.test(id) || id === "" ? "claude" : "other";
};

const view = (job: Job) => ({ ...job, at: stepAt(job) });

export function createSkillsRoutes({
  store,
  catalog,
  jobs,
  getBot,
  listBots,
  isRemote,
  hasNeverRule = async () => false,
  send,
  readBody,
  requireJson,
  checkOrigin,
  changed = () => {},
  computer,
}: {
  /** (section 51) What was copied from the owner's own skills, to say so in the list, and to forget when it is taken out. */
  computer?: Pick<ComputerSkillsStore, "records" | "modified">;
  store: SkillsStore;
  catalog: SkillsCatalog;
  jobs: ReturnType<typeof createSkillsJobs>;
  getBot: (slug: string) => Promise<Bot | null>;
  listBots: () => Promise<Bot[]>;
  isRemote: (bot: Bot) => Promise<boolean>;
  /** Whether a bot has a "Never" rule (#62): a skill that pre-approves tools would go around it. */
  hasNeverRule?: (slug: string) => Promise<boolean>;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
  /** Told after a skill was added or removed, so other devices reload the bot's list. */
  changed?: (slug: string) => void;
}) {
  async function localBot(slug: string): Promise<Bot> {
    const bot = await getBot(slug);
    if (!bot) throw fail(404, "Bot not found");
    if (await isRemote(bot)) throw fail(409, "Skills for bots on another machine come later.", { code: "remote" });
    return bot;
  }

  async function search(url: URL) {
    const tab = url.searchParams.get("tab") === "official" ? "official" : "popular";
    return catalog.search({
      query: url.searchParams.get("q") ?? "",
      tab,
      category: url.searchParams.get("category") ?? "",
    });
  }

  async function install(req: IncomingMessage) {
    requireJson(req);
    const body = await readBody(req);
    const repo = parseGithubSource(body?.repo).repoId;
    if (!isSkillName(body?.skill)) throw fail(400, "That skill's name isn't one Kinbot can use.");
    if (!isCommitSha(body?.sha)) throw fail(400, "A skill is only added at a full commit.");
    const slugs: unknown = body?.bots;
    if (
      !Array.isArray(slugs) ||
      slugs.length === 0 ||
      slugs.length > 40 ||
      slugs.some((slug) => typeof slug !== "string")
    )
      throw fail(400, "Pick at least one bot.");
    const chosen: Bot[] = [];
    const skipped: { slug: string; message: string }[] = [];
    for (const slug of new Set(slugs as string[])) {
      const bot = await getBot(slug);
      if (!bot) throw fail(404, `Bot not found: ${slug}`);
      if (await isRemote(bot)) skipped.push({ slug, message: "Skills for bots on another machine come later." });
      else chosen.push(bot);
    }
    if (chosen.length === 0) throw fail(409, "Skills for bots on another machine come later.", { code: "remote" });
    // Only a commit the store itself showed (the repository's own default branch at some point) is added: never a commit of a fork.
    if (!(await catalog.wasOffered(repo, body.sha)))
      throw fail(409, "That version isn't one Kinbot has shown you. Open the skill's page again.", {
        code: "stale-commit",
      });
    // What the skill can do beyond reading: commands it runs as it is opened, hooks, and tools its header pre-approves. Pre-approved tools go around a Never rule (#62/#110).
    const power = await store.permissionsOf(repo, body.skill, body.sha);
    if (power.allowedTools) {
      for (const bot of chosen)
        if (await hasNeverRule(bot.slug))
          throw fail(
            409,
            `${bot.name} has a "Never" rule, and this skill pre-approves tools (${power.allowedTools}), which would go around it. It wasn't added.`,
            { code: "never-rules" },
          );
    }
    // The same confirmations the app asks for, enforced here too so another client can't skip them.
    const reasons: {
      kind: "codex" | "risk" | "permissions" | "unread";
      slug?: string;
      verdict?: string;
      inline?: boolean;
      hooks?: boolean;
      allowedTools?: string | null;
      unread?: Unread;
    }[] = [];
    for (const bot of chosen) if (driverOf(bot) === "codex") reasons.push({ kind: "codex", slug: bot.slug });
    const audit = await catalog.audit(repo, body.skill);
    if (audit && (audit.verdict === "medium" || audit.verdict === "high"))
      reasons.push({ kind: "risk", verdict: audit.verdict });
    if (power.inline || power.hooks || power.allowedTools)
      reasons.push({ kind: "permissions", inline: power.inline, hooks: power.hooks, allowedTools: power.allowedTools });
    // Whatever it does may be in what wasn't read: a command after the 400th file, or past the first megabyte of a text.
    if (power.unread) reasons.push({ kind: "unread", unread: power.unread });
    if (reasons.length && body?.confirm !== true)
      throw fail(409, "This one needs a yes first.", { code: "confirm", reasons });
    const job = jobs.start({
      repo,
      skill: body.skill,
      sha: body.sha,
      bots: chosen.map((bot) => ({ slug: bot.slug, cwd: bot.workspaceRoot })),
      skipped,
    });
    return view(job);
  }

  async function handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    const skills = SKILLS_ROUTE.exec(url.pathname);
    const bot = skills ? null : BOT_ROUTE.exec(url.pathname);
    if (!skills && !bot) return false;
    const method = req.method ?? "GET";
    try {
      if (method !== "GET" && !checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
      if (skills) {
        const name = skills[1];
        if (name === "search" && method === "GET") return (send(res, 200, await search(url), noStore), true);
        if (name === "detail" && method === "GET") {
          const asked = url.searchParams.get("sha");
          const repoId = parseGithubSource(url.searchParams.get("repo")).repoId;
          if (asked && !(await catalog.wasOffered(repoId, asked)))
            throw fail(409, "That version isn't one Kinbot has shown you. Open the skill's page again.", {
              code: "stale-commit",
            });
          return (
            send(
              res,
              200,
              await store.detail({
                repo: url.searchParams.get("repo"),
                skill: url.searchParams.get("skill"),
                sha: url.searchParams.get("sha") ?? undefined,
              }),
              noStore,
            ),
            true
          );
        }
        if (name === "repo" && method === "GET")
          return (send(res, 200, await store.repoSkills(url.searchParams.get("link")), noStore), true);
        if (name === "where" && method === "GET") {
          const repo = parseGithubSource(url.searchParams.get("repo")).repoId;
          const skill = url.searchParams.get("skill");
          const sha = url.searchParams.get("sha") ?? "";
          if (!isSkillName(skill)) throw fail(400, "That skill's name isn't one Kinbot can use.");
          const all = await listBots();
          const local: Bot[] = [];
          const remote = new Set<string>();
          for (const candidate of all) {
            if (await isRemote(candidate)) remote.add(candidate.slug);
            else local.push(candidate);
          }
          const found = await store.where(
            repo,
            skill,
            sha,
            local.map((candidate) => ({ slug: candidate.slug, cwd: candidate.workspaceRoot })),
          );
          const bots = all.map((candidate) => ({
            slug: candidate.slug,
            remote: remote.has(candidate.slug),
            driver: driverOf(candidate),
            ...(found.find((item) => item.slug === candidate.slug) ?? { has: false, commit: null, upToDate: false }),
          }));
          return (send(res, 200, { bots }, noStore), true);
        }
        if (name === "install" && method === "POST")
          return (send(res, 202, { job: await install(req) }, noStore), true);
        if (name.startsWith("jobs/")) {
          const [, id, action] = name.split("/");
          if (action === "cancel" && method === "POST")
            return (send(res, 200, { cancelled: jobs.cancel(id) }, noStore), true);
          if (!action && method === "GET") {
            const job = jobs.get(id);
            return job
              ? (send(res, 200, { job: view(job) }, noStore), true)
              : (send(res, 404, { error: "No such job" }), true);
          }
        }
        return false;
      }
      const [, rawSlug, updates, rawName, diff] = bot!;
      const slug = decodeURIComponent(rawSlug);
      const target = await localBot(slug);
      if (method === "GET" && !rawName && !updates) {
        // A "Never" rule made after a skill that pre-approves tools was added doesn't take it out: the list says which go around it.
        const never = await hasNeverRule(slug);
        const copies = (await computer?.records.get(slug)) ?? {};
        const list = await Promise.all(
          (await store.installed(slug, target.workspaceRoot)).map(async (skill) => {
            const copy = skill.origin === "hand" ? copies[skill.name] : undefined;
            return {
              ...skill,
              ...(copy
                ? { origin: "computer" as const, modified: await computer!.modified(target.workspaceRoot, copy) }
                : {}),
              bypassesNever: never && skill.allowedTools !== null,
            };
          }),
        );
        return (send(res, 200, { skills: list }, noStore), true);
      }
      if (method === "GET" && updates) return (send(res, 200, { updates: await store.updates(slug) }, noStore), true);
      if (!rawName) return false;
      const name = decodeURIComponent(rawName);
      // After decoding: `..%2F` and the like are no skill's name.
      if (!isSkillName(name)) throw fail(400, "That skill's name isn't one Kinbot can use.");
      if (method === "GET" && diff) {
        const to = url.searchParams.get("to");
        if (to && !isCommitSha(to)) throw fail(400, "A skill is only compared at a full commit.");
        return (send(res, 200, await store.diff(slug, target.workspaceRoot, name, to || null), noStore), true);
      }
      if (method === "DELETE" && !diff) {
        const result = await store.remove(slug, target.workspaceRoot, name);
        await computer?.records.remove(slug, name);
        changed(slug);
        return (send(res, 200, result, noStore), true);
      }
      return false;
    } catch (error) {
      const { status, code, reasons, message } = error as {
        status?: number;
        code?: string;
        reasons?: unknown;
        message?: string;
      };
      if (!status) console.warn("skills store:", message);
      send(
        res,
        status ?? 502,
        {
          error: status ? message : "The skills store couldn't do that. Try again.",
          ...(code ? { code } : {}),
          ...(reasons ? { reasons } : {}),
        },
        noStore,
      );
      return true;
    }
  }

  return { handle };
}
