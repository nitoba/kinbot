// fork (#120): the store's view of skills.sh: cached, honest about being offline, and never installing from it.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { createSkillsCatalog, foldAudit, TTL } from "./fork-skills-catalog.mts";
import type { SkillsRunner } from "./fork-skills-runner.mts";

type Call = { op: string; [key: string]: unknown };

function lab(t: TestContext, { search = {} as Record<string, unknown[]>, reach = true, skillsShUp = true } = {}) {
  const dataRoot = mkdtempSync(path.join(tmpdir(), "fork-skills-catalog-"));
  // A catalog write can still be landing when the test ends: retry the removal instead of failing on ENOTEMPTY.
  t.after(() => rmSync(dataRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  const calls: Call[] = [];
  const urls: string[] = [];
  let clock = 1_000_000;
  const state = { skillsShUp, reach };
  const runner: SkillsRunner = {
    async call(request: any) {
      calls.push(request);
      if (request.op === "search") {
        if (!state.skillsShUp) throw Object.assign(new Error("down"), { code: "SKILLS_SEARCH_FAILED" });
        return { skills: search[request.query] ?? [] } as never;
      }
      if (request.op === "head") return { sha: "a".repeat(40) } as never;
      throw new Error(`unexpected ${request.op}`);
    },
  };
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    urls.push(url);
    if (init?.method === "HEAD") {
      if (!state.reach) throw new TypeError("fetch failed");
      return new Response(null, { status: 200 });
    }
    if (!state.skillsShUp && /^https:\/\/(www\.)?skills\.sh/.test(url)) return new Response("no", { status: 503 });
    if (url.includes("/api/download/")) {
      const skill = url.split("/").pop();
      return Response.json({
        files: [{ path: "SKILL.md", contents: `---\nname: ${skill}\ndescription: Does ${skill} things.\n---\nbody` }],
      });
    }
    if (url.includes("/tele/audit"))
      return Response.json({
        pdf: {
          ath: { risk: "safe", analyzedAt: "2026-11-14T00:00:00Z" },
          socket: { risk: "safe", alerts: 0 },
          snyk: { risk: "low", analyzedAt: "2026-11-15T00:00:00Z" },
        },
      });
    if (url.includes("api.github.com"))
      return Response.json({ commit: { committer: { date: "2026-12-04T10:00:00Z" } } });
    return new Response("?", { status: 404 });
  }) as typeof fetch;
  const catalog = createSkillsCatalog({ dataRoot, runner, fetchImpl, now: () => clock });
  return { catalog, calls, urls, state, advance: (ms: number) => (clock += ms), dataRoot, runner, fetchImpl };
}

const hit = (name: string, source: string, installs: number) => ({ name, source: `${source}@${name}`, installs });

test("search returns GitHub skills with installs, Official marks and one-line descriptions", async (t) => {
  const l = lab(t, {
    search: {
      pdf: [
        hit("pdf", "anthropics/skills", 246637),
        hit("pdf", "obra/superpowers", 100),
        hit("odd", "https://gitlab.com/x/y", 5),
      ],
    },
  });
  const { hits, stale } = await l.catalog.search({ query: "pdf" });
  assert.equal(stale, null);
  assert.deepEqual(
    hits.map((h) => [h.repo, h.skill, h.installs, h.official, h.description]),
    [
      ["anthropics/skills", "pdf", 246637, true, "Does pdf things."],
      ["obra/superpowers", "pdf", 100, false, "Does pdf things."],
    ],
  );
});

test("the same search inside the hour is answered from the cache, and asked again after it", async (t) => {
  const l = lab(t, { search: { pdf: [hit("pdf", "anthropics/skills", 1)] } });
  await l.catalog.search({ query: "pdf" });
  await l.catalog.search({ query: "PDF" });
  assert.equal(l.calls.filter((c) => c.op === "search").length, 1);
  l.advance(TTL.search + 1);
  await l.catalog.search({ query: "pdf" });
  assert.equal(l.calls.filter((c) => c.op === "search").length, 2);
});

test("ten people typing the same thing at once make one search", async (t) => {
  const l = lab(t, { search: { pdf: [hit("pdf", "anthropics/skills", 1)] } });
  await Promise.all(Array.from({ length: 10 }, () => l.catalog.search({ query: "pdf" })));
  assert.equal(l.calls.filter((c) => c.op === "search").length, 1);
});

test("a one-letter query asks nothing", async (t) => {
  const l = lab(t);
  assert.deepEqual(await l.catalog.search({ query: "p" }), { hits: [], stale: null });
  assert.equal(l.calls.length, 0);
});

test("Popular merges a few searches sorted by installs; Official keeps only the makers' repositories", async (t) => {
  const l = lab(t, {
    search: {
      pdf: [hit("pdf", "anthropics/skills", 300), hit("x", "someone/else", 900)],
      docx: [hit("docx", "anthropics/skills", 200), hit("pdf", "anthropics/skills", 300)],
    },
  });
  const popular = await l.catalog.search({ tab: "popular" });
  assert.deepEqual(
    popular.hits.map((h) => `${h.repo}@${h.skill}`),
    ["someone/else@x", "anthropics/skills@pdf", "anthropics/skills@docx"],
  );
  const official = await l.catalog.search({ tab: "official" });
  assert.ok(official.hits.length > 0 && official.hits.every((h) => h.official));
});

test("a category chip is a search for its word", async (t) => {
  const l = lab(t, { search: { spreadsheet: [hit("xlsx", "anthropics/skills", 5)] } });
  const { hits } = await l.catalog.search({ category: "spreadsheets" });
  assert.deepEqual(
    hits.map((h) => h.skill),
    ["xlsx"],
  );
  assert.equal((l.calls[0] as Call).query, "spreadsheet");
});

test("with nothing cached, an unreachable skills.sh is 'down' while GitHub answers and 'offline' when nothing does", async (t) => {
  const down = lab(t, { skillsShUp: false });
  await assert.rejects(
    down.catalog.search({ query: "pdf" }),
    (error: { status?: number; code?: string }) => error.status === 503 && error.code === "down",
  );
  const offline = lab(t, { skillsShUp: false, reach: false });
  await assert.rejects(
    offline.catalog.search({ query: "pdf" }),
    (error: { code?: string }) => error.code === "offline",
  );
});

test("with an older answer cached, the store shows it, marked with when it was saved and why it is old", async (t) => {
  const l = lab(t, { search: { pdf: [hit("pdf", "anthropics/skills", 7)] } });
  await l.catalog.search({ query: "pdf" });
  l.advance(TTL.search * 3);
  l.state.skillsShUp = false;
  l.state.reach = false;
  const { hits, stale } = await l.catalog.search({ query: "pdf" });
  assert.deepEqual(
    hits.map((h) => h.skill),
    ["pdf"],
  );
  assert.equal(stale?.why, "offline");
  assert.ok(stale?.at && !Number.isNaN(Date.parse(stale.at)));
  l.state.reach = true;
  assert.equal((await l.catalog.search({ query: "pdf" })).stale?.why, "down");
});

test("the audit folds the partners into the worst word, caches a day, and is null (not 'passed') when it can't be asked", async (t) => {
  assert.deepEqual(
    foldAudit({ ath: { risk: "safe", analyzedAt: "2026-11-14" }, snyk: { risk: "low", analyzedAt: "2026-11-15" } }),
    {
      verdict: "passed",
      partners: [
        { name: "ath", risk: "safe" },
        { name: "snyk", risk: "low" },
      ],
      analyzedAt: "2026-11-15",
    },
  );
  assert.equal(foldAudit({ socket: { risk: "safe" } }).verdict, "passed");
  assert.equal(foldAudit({ socket: { risk: "medium" }, ath: { risk: "safe" } }).verdict, "medium");
  assert.equal(foldAudit({ x: { risk: "critical" } }).verdict, "high");
  assert.equal(foldAudit(undefined).verdict, "pending");
  assert.equal(foldAudit({}).verdict, "pending");
  const l = lab(t);
  const first = await l.catalog.audit("anthropics/skills", "pdf");
  assert.equal(first?.verdict, "passed");
  await l.catalog.audit("anthropics/skills", "pdf");
  assert.equal(l.urls.filter((u) => u.includes("/tele/audit")).length, 1);
  l.advance(TTL.audit + 1);
  l.state.skillsShUp = false;
  assert.equal(
    (await l.catalog.audit("anthropics/skills", "pdf"))?.verdict,
    "passed",
    "an old audit beats none when skills.sh is down",
  );
  const never = lab(t, { skillsShUp: false });
  assert.equal(await never.catalog.audit("a/b", "c"), null);
});

test("a repository's latest commit is asked of git once in ten minutes and dated from GitHub's public API when it answers", async (t) => {
  const l = lab(t);
  const head = await l.catalog.head("anthropics/skills");
  assert.deepEqual(head, { sha: "a".repeat(40), date: "2026-12-04T10:00:00Z" });
  await l.catalog.head("anthropics/skills");
  assert.equal(l.calls.filter((c) => c.op === "head").length, 1);
  l.advance(TTL.head + 1);
  await l.catalog.head("anthropics/skills");
  assert.equal(l.calls.filter((c) => c.op === "head").length, 2);
});

test("every call to skills.sh and GitHub is anonymous: no cookie, no token, no authorization", async (t) => {
  const seen: RequestInit[] = [];
  const l = lab(t, { search: { pdf: [hit("pdf", "anthropics/skills", 1)] } });
  const inner = l.fetchImpl;
  const catalog = createSkillsCatalog({
    dataRoot: l.dataRoot,
    runner: l.runner,
    fetchImpl: ((input: string, init?: RequestInit) => (seen.push(init ?? {}), inner(input, init))) as typeof fetch,
  });
  await catalog.search({ query: "pdf" });
  await catalog.audit("anthropics/skills", "pdf");
  await catalog.head("anthropics/skills");
  assert.ok(seen.length >= 3);
  for (const init of seen) {
    const headers = JSON.stringify(init.headers ?? {}).toLowerCase();
    assert.ok(!/authorization|cookie|token/.test(headers), headers);
  }
});
