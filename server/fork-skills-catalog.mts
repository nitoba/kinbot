// fork (#120): what the store knows about skills.sh, kept on disk so it works without it: the search results (about an hour),
// each skill's audit (a day) and one-line description (a week), and each repository's latest commit (ten minutes).
// skills.sh's own terms encourage caching; the store never sweeps the index, it only asks what a person looked at.
// The API behind `/api/search` and `/tele/audit` is the one the `skills` CLI uses, not the documented one (that needs a
// Vercel OIDC token), so every call here can fail and the store says so in words (see `reach`).
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { replaceFile } from "./fork-safe-write.mts";
import {
  OFFICIAL_SOURCES,
  fixtureEnv,
  isOfficialSource,
  parseGithubSource,
  scriptFiles,
} from "./fork-skills-source.mts";
import { parseFrontmatter } from "./fork-skills-tree.mts";
import type { SkillsRunner } from "./fork-skills-runner.mts";

const HOUR = 3_600_000;
export const TTL = {
  search: Number(fixtureEnv(process.env, "KINBOT_SKILLS_SEARCH_TTL_MS")) || HOUR,
  audit: 24 * HOUR,
  description: 7 * 24 * HOUR,
  head: Number(fixtureEnv(process.env, "KINBOT_SKILLS_HEAD_TTL_MS")) || 10 * 60_000,
};

export type Hit = {
  repo: string;
  skill: string;
  installs: number;
  official: boolean;
  /** One line from the skill's SKILL.md, when it is known yet. */
  description: string | null;
  /** How many files of it a bot could run, when known: "Runs scripts" on a card. */
  scripts: number | null;
};

export type Audit = {
  /** The worst of what the partners said; "pending" when none has looked yet. */
  verdict: "passed" | "medium" | "high" | "pending";
  partners: { name: string; risk: string }[];
  analyzedAt: string | null;
};

export type SearchOutcome = {
  hits: Hit[];
  /** Set when the answer is an older one, because skills.sh could not be reached. */
  stale: { at: string; why: "offline" | "down" } | null;
};

type Cache = {
  search: Record<string, { at: number; hits: Omit<Hit, "description" | "scripts">[] }>;
  descriptions: Record<string, { at: number; text: string; scripts?: number }>;
  audits: Record<string, { at: number; audit: Audit }>;
  heads: Record<string, { at: number; sha: string; date: string | null }>;
  /** The commits `head` has answered for each repository: a skill is added only at one of these (never a commit of a fork). */
  offered: Record<string, { sha: string; at: number }[]>;
};

const empty = (): Cache => ({ search: {}, descriptions: {}, audits: {}, heads: {}, offered: {} });

/** What the Popular tab is built from: a handful of searches, merged and sorted by installs. */
export const POPULAR_QUERIES = [
  "pdf",
  "docx",
  "xlsx",
  "frontend",
  "design",
  "email",
  "document",
  "writing",
  "review",
  "research",
];
export const CATEGORY_QUERIES: Record<string, string> = {
  documents: "document",
  spreadsheets: "spreadsheet",
  email: "email",
  web: "web",
  code: "code",
  design: "design",
  finance: "finance",
};

const searchKey = (query: string, owner?: string) => `q:${owner ?? ""}:${query.toLowerCase()}`;
const RISK_ORDER = ["safe", "low", "medium", "high", "critical"];

/** Folds the partners' answers into one word: the worst risk any of them gave. */
export function foldAudit(raw: unknown): Audit {
  const partners: Audit["partners"] = [];
  let analyzedAt: string | null = null;
  let worst = -1;
  if (raw && typeof raw === "object") {
    for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
      const entry = value as { risk?: unknown; analyzedAt?: unknown } | null;
      if (!entry || typeof entry.risk !== "string") continue;
      partners.push({ name, risk: entry.risk });
      worst = Math.max(worst, RISK_ORDER.indexOf(entry.risk.toLowerCase()));
      if (typeof entry.analyzedAt === "string" && (!analyzedAt || entry.analyzedAt > analyzedAt))
        analyzedAt = entry.analyzedAt;
    }
  }
  // "low" is a pass on skills.sh (Snyk says "Low Risk" for most skills); only medium and above is a warning.
  const verdict = partners.length === 0 ? "pending" : worst <= 1 ? "passed" : worst === 2 ? "medium" : "high";
  return { verdict, partners, analyzedAt };
}

export function createSkillsCatalog({
  dataRoot,
  runner,
  fetchImpl = fetch,
  now = Date.now,
  apiBase = fixtureEnv(process.env, "KINBOT_SKILLS_API_URL") || "https://skills.sh",
  auditBase = fixtureEnv(process.env, "KINBOT_SKILLS_AUDIT_URL") || "https://www.skills.sh",
  githubApi = fixtureEnv(process.env, "KINBOT_SKILLS_GITHUB_API") || "https://api.github.com",
  probeUrl = fixtureEnv(process.env, "KINBOT_SKILLS_PROBE_URL") || "https://github.com",
}: {
  dataRoot: string;
  runner: SkillsRunner;
  fetchImpl?: typeof fetch;
  now?: () => number;
  apiBase?: string;
  auditBase?: string;
  githubApi?: string;
  probeUrl?: string;
}) {
  const file = path.join(dataRoot, "skills-cache", "catalog.json");
  let cache: Cache | null = null;
  let writing: Promise<unknown> = Promise.resolve();
  const inflight = new Map<string, Promise<unknown>>();

  let loading: Promise<Cache> | null = null;
  function load(): Promise<Cache> {
    return (loading ??= (async () => {
      try {
        const parsed = JSON.parse(await readFile(file, "utf8"));
        cache = { ...empty(), ...(parsed && typeof parsed === "object" ? parsed : {}) };
      } catch {
        cache = empty();
      }
      return cache!;
    })());
  }
  function persist() {
    writing = writing
      .then(async () => {
        await mkdir(path.dirname(file), { recursive: true });
        await replaceFile(file, `${JSON.stringify(cache)}\n`);
      })
      .catch(() => {});
  }
  /** One request at a time per key: ten people typing "pdf" is one search. */
  function once<T>(key: string, make: () => Promise<T>): Promise<T> {
    const running = inflight.get(key) as Promise<T> | undefined;
    if (running) return running;
    const promise = make().finally(() => inflight.delete(key));
    inflight.set(key, promise);
    return promise;
  }

  async function getJson(url: string, timeoutMs = 8000): Promise<unknown> {
    const response = await fetchImpl(url, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { accept: "application/json", "user-agent": "kinbot-skills-store" },
    });
    if (!response.ok)
      throw Object.assign(new Error(`skills.sh answered ${response.status}`), { status: response.status });
    return response.json();
  }

  /** Tells "no internet" from "skills.sh is the one not answering": can GitHub, which installs come from, be reached? */
  async function reach(): Promise<"offline" | "down"> {
    try {
      await fetchImpl(probeUrl, { method: "HEAD", signal: AbortSignal.timeout(3500) });
      return "down";
    } catch {
      return "offline";
    }
  }

  async function searchRaw(query: string, owner?: string): Promise<Omit<Hit, "description" | "scripts">[]> {
    const state = await load();
    const key = searchKey(query, owner);
    const cached = state.search[key];
    if (cached && now() - cached.at < TTL.search) return cached.hits;
    return once(key, async () => {
      const found = (
        await runner.call<{ skills: { name: string; source: string; installs: number }[] }>(
          { op: "search", query, limit: 24, owner },
          { timeoutMs: 20_000 },
        )
      ).skills;
      const hits: Omit<Hit, "description" | "scripts">[] = [];
      for (const hit of found) {
        const [repoId] = hit.source.split("@");
        try {
          const parsed = parseGithubSource(repoId);
          hits.push({
            repo: parsed.repoId,
            skill: hit.name,
            installs: hit.installs,
            official: isOfficialSource(parsed.repoId),
          });
        } catch {
          // A source that isn't a GitHub repository can't be pinned, so the store doesn't list it.
        }
      }
      state.search[key] = { at: now(), hits };
      persist();
      return hits;
    });
  }

  function cachedEntry(state: Cache, repo: string, skill: string, allowOld = false) {
    const entry = state.descriptions[`${repo}@${skill}`];
    return entry && (allowOld || now() - entry.at < TTL.description) ? entry : null;
  }
  const cachedDescription = (state: Cache, repo: string, skill: string) =>
    cachedEntry(state, repo, skill)?.text ?? null;

  /**
   * A card's one line. The skills.sh snapshot is used only to read this line, never to install: the content a bot gets is
   * GitHub's, at a commit. A skill whose line isn't known yet shows none; the next search has it.
   */
  async function describe(
    hits: Omit<Hit, "description" | "scripts">[],
    { budgetMs = 2500, old = false } = {},
  ): Promise<Hit[]> {
    const state = await load();
    const missing = old
      ? []
      : hits.filter((hit) => cachedDescription(state, hit.repo, hit.skill) === null).slice(0, 12);
    const downloads = fixtureEnv(process.env, "SKILLS_DOWNLOAD_URL") || apiBase;
    const work = missing.map(async (hit) => {
      try {
        const body = (await getJson(`${downloads}/api/download/${hit.repo}/${hit.skill}`, 6000)) as {
          files?: { path?: string; contents?: string }[];
        };
        const md = body.files?.find((entry) => entry.path === "SKILL.md" || entry.path?.endsWith("/SKILL.md"));
        const text = md?.contents ? parseFrontmatter(md.contents).meta.description : undefined;
        if (text) {
          const paths = (body.files ?? []).flatMap((entry) => (typeof entry.path === "string" ? [entry.path] : []));
          state.descriptions[`${hit.repo}@${hit.skill}`] = {
            at: now(),
            text: text.length > 260 ? `${text.slice(0, 257).trimEnd()}…` : text,
            scripts: scriptFiles(paths).length,
          };
          persist();
        }
      } catch {
        // No line this time.
      }
    });
    await Promise.race([Promise.allSettled(work), new Promise((resolve) => setTimeout(resolve, budgetMs).unref())]);
    return hits.map((hit) => ({
      ...hit,
      description: cachedEntry(state, hit.repo, hit.skill, old)?.text ?? null,
      scripts: cachedEntry(state, hit.repo, hit.skill, old)?.scripts ?? null,
    }));
  }

  async function lists(tab: "popular" | "official", query: string): Promise<Omit<Hit, "description" | "scripts">[]> {
    if (query) {
      const hits = await searchRaw(query);
      return tab === "official" ? hits.filter((hit) => hit.official) : hits;
    }
    const merged = new Map<string, Omit<Hit, "description" | "scripts">>();
    const jobs =
      tab === "official"
        ? OFFICIAL_SOURCES.flatMap((repo) =>
            POPULAR_QUERIES.slice(0, 4).map((q) => () => searchRaw(q, repo.split("/")[0])),
          )
        : POPULAR_QUERIES.map((q) => () => searchRaw(q));
    const settled = await Promise.allSettled(jobs.map((job) => job()));
    for (const result of settled) {
      if (result.status !== "fulfilled") continue;
      for (const hit of result.value)
        if (tab === "popular" || hit.official) merged.set(`${hit.repo}@${hit.skill}`, hit);
    }
    if (merged.size === 0 && settled.some((result) => result.status === "rejected"))
      throw (settled.find((result) => result.status === "rejected") as PromiseRejectedResult).reason;
    return [...merged.values()].toSorted((a, b) => b.installs - a.installs);
  }

  /** When a commit was made, from GitHub's public API (no token, 60 calls an hour): best effort, null on any trouble. */
  async function commitDate(repo: string, sha: string): Promise<string | null> {
    const state = await load();
    const known = Object.values(state.heads).find((entry) => entry.sha === sha && entry.date);
    if (known) return known.date;
    try {
      const body = (await getJson(`${githubApi}/repos/${repo}/commits/${sha}`, 4000)) as {
        commit?: { committer?: { date?: string } };
      };
      return body.commit?.committer?.date ?? null;
    } catch {
      return null;
    }
  }

  /** The commit a repository's default branch is at, and when it was made when GitHub says so. */
  async function head(repo: string): Promise<{ sha: string; date: string | null }> {
    const state = await load();
    const cached = state.heads[repo];
    if (cached && now() - cached.at < TTL.head) return { sha: cached.sha, date: cached.date };
    return once(`h:${repo}`, async () => {
      const { sha } = await runner.call<{ sha: string }>({ op: "head", repo }, { timeoutMs: 40_000 });
      const date = await commitDate(repo, sha);
      state.heads[repo] = { at: now(), sha, date };
      const seen = (state.offered[repo] ??= []).filter((entry) => entry.sha !== sha);
      state.offered[repo] = [{ sha, at: now() }, ...seen].slice(0, 20);
      persist();
      return { sha, date };
    });
  }

  return {
    /** Search or browse. Falls back to the last answer, marked stale, when skills.sh can't be reached. */
    async search({
      query = "",
      tab = "popular",
      category = "",
    }: {
      query?: string;
      tab?: "popular" | "official";
      category?: string;
    }): Promise<SearchOutcome> {
      const state = await load();
      const text = (query.trim() || CATEGORY_QUERIES[category] || "").slice(0, 80);
      if (text && text.length < 2) return { hits: [], stale: null };
      try {
        return { hits: await describe(await lists(tab, text)), stale: null };
      } catch {
        const keys = text
          ? [searchKey(text)]
          : Object.keys(state.search).filter((key) => key.startsWith("q::") || tab === "official");
        const olds = keys.map((key) => state.search[key]).filter(Boolean);
        if (olds.length === 0)
          throw Object.assign(new Error("skills.sh isn't answering."), { status: 503, code: await reach() });
        const why = await reach();
        const merged = new Map<string, Omit<Hit, "description" | "scripts">>();
        for (const entry of olds)
          for (const hit of entry.hits)
            if (tab === "popular" || hit.official) merged.set(`${hit.repo}@${hit.skill}`, hit);
        const at = new Date(Math.max(...olds.map((entry) => entry.at))).toISOString();
        return {
          hits: (
            await describe(
              [...merged.values()].toSorted((a, b) => b.installs - a.installs),
              { old: true },
            )
          ).slice(0, 24),
          stale: { at, why },
        };
      }
    },

    /** One skill's description and installs as the store last saw them, for a page opened without a card. */
    async known(repo: string, skill: string): Promise<{ installs: number | null; description: string | null }> {
      const state = await load();
      for (const entry of Object.values(state.search)) {
        const hit = entry.hits.find((candidate) => candidate.repo === repo && candidate.skill === skill);
        if (hit) return { installs: hit.installs, description: cachedDescription(state, repo, skill) };
      }
      return { installs: null, description: cachedDescription(state, repo, skill) };
    },

    /** The partners' audits for one skill; `null` when skills.sh can't be asked (shown as "not checked"). */
    async audit(repo: string, skill: string): Promise<Audit | null> {
      const state = await load();
      const key = `${repo}@${skill}`;
      const cached = state.audits[key];
      if (cached && now() - cached.at < TTL.audit) return cached.audit;
      try {
        const body = await once(`a:${key}`, () =>
          getJson(`${auditBase}/tele/audit?source=${encodeURIComponent(repo)}&skills=${encodeURIComponent(skill)}`),
        );
        const audit = foldAudit((body as Record<string, unknown>)?.[skill]);
        state.audits[key] = { at: now(), audit };
        persist();
        return audit;
      } catch {
        return cached?.audit ?? null;
      }
    },

    head,
    commitDate,
    /** Whether `head` has told this repository's own default branch was at `sha`: the only commits the store adds. */
    async wasOffered(repo: string, sha: string): Promise<boolean> {
      const state = await load();
      return (state.offered[repo] ?? []).some((entry) => entry.sha === sha);
    },
  };
}

export type SkillsCatalog = ReturnType<typeof createSkillsCatalog>;
