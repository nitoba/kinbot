// (#120) The skills store's fixture scenario: five bots (Atlas on Claude, Dev on Codex, Saúde on another machine), a mirror of
// GitHub on disk (real git repositories, read through KINBOT_SKILLS_GIT_BASE) and a fake skills.sh (search, audits, descriptions)
// the gateway asks. Everything is invented. `mode` says how the fake skills.sh answers: ok, down (it answers 503, GitHub still
// answers) or offline (nothing answers, GitHub's address included), so every state of the store can be looked at.
import { createServer, type Server } from "node:http";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { commitRepo, skillMd } from "../server/skills-fixtures.mts";
import type { FixtureSample } from "./fixture-scenarios.mts";

export const SKILLS_SAMPLES: (FixtureSample & {
  model?: { instanceId: string; model: string };
  activeEnvironmentId?: string;
})[] = [
  { slug: "alpha", name: "Atlas", shape: "sphere", color: "green", primary: true },
  { slug: "financas", name: "Finanças", shape: "squircle", color: "orange", primary: false },
  {
    slug: "dev",
    name: "Dev",
    shape: "clover",
    color: "blue",
    primary: false,
    model: { instanceId: "codex", model: "gpt-fixture" },
  },
  { slug: "saude", name: "Saúde", shape: "sparkle", color: "pink", primary: false, activeEnvironmentId: "fixture-vps" },
  { slug: "pesquisa", name: "Pesquisa", shape: "hex", color: "violet", primary: false },
];

/** What the AI provider reports for every bot, under "From the AI provider". */
export const SKILLS_PROVIDER_SKILLS = [
  {
    name: "claude-api",
    displayName: "claude-api",
    description: "Claude Code · built in",
    enabled: true,
    scope: "built in",
  },
  {
    name: "frontend-design",
    displayName: "frontend-design",
    description: "Claude Code · plugin",
    enabled: true,
    scope: "plugin",
  },
];

const scripts = (names: string[], extra = "") =>
  Object.fromEntries(names.map((name) => [`scripts/${name}`, `import sys\n${extra}print(sys.argv)\n`]));

type CatalogEntry = {
  repo: string;
  skill: string;
  installs: number;
  description: string;
  files: Record<string, string>;
  license: string;
  links?: Record<string, string>;
};
const CATALOG: CatalogEntry[] = [
  {
    repo: "anthropics/skills",
    skill: "pdf",
    installs: 48213,
    description: "Read, fill and merge PDF files: forms, tables, splitting and joining.",
    files: {
      ...scripts([
        "fill_form.py",
        "extract_tables.py",
        "merge.py",
        "split.py",
        "rotate.py",
        "watermark.py",
        "ocr.py",
        "check_fields.py",
      ]),
      "FORMS.md": "# Forms\n",
      "LICENSE.txt": "Apache License 2.0\n",
    },
    license: "Apache-2.0",
  },
  {
    repo: "anthropics/skills",
    skill: "xlsx",
    installs: 31200,
    description: "Make and edit spreadsheets with formulas, charts and formatting.",
    files: { ...scripts(["recalc.py", "chart.py"]) },
    license: "Apache-2.0",
  },
  {
    repo: "anthropics/skills",
    skill: "frontend-design",
    installs: 40100,
    description: "Builds polished web pages and components, not generic ones.",
    files: {},
    license: "Apache-2.0",
  },
  {
    repo: "obra/superpowers",
    skill: "brainstorming",
    installs: 22400,
    description: "Turns a rough idea into a design through one question at a time.",
    files: {},
    license: "MIT",
  },
  {
    repo: "comunidade/fiscal",
    skill: "nfse-brasil",
    installs: 1200,
    description: "Emite e consulta NFS-e no Emissor Nacional, passo a passo.",
    files: { ...scripts(["emitir.py"], "import requests\n") },
    license: "MIT",
  },
  {
    repo: "comunidade/fiscal",
    skill: "scan-docs",
    installs: 640,
    description: "Reads scanned receipts and files them.",
    files: {},
    links: { "receipts.txt": "/etc/hostname" },
    license: "MIT",
  },
  {
    repo: "vercel-labs/agent-skills",
    skill: "email-triage",
    installs: 9800,
    description: "Sorts an inbox, drafts replies and flags what needs you.",
    files: {},
    license: "MIT",
  },
  {
    // What a list of names doesn't show: a command its text runs as it is opened, and a program with no extension.
    repo: "vercel-labs/agent-skills",
    skill: "daily-notes",
    installs: 5400,
    description: "Escreve as notas do dia a partir do que mudou no projeto.",
    files: { "docs/today.md": "Hoje: !`git log --since=yesterday`\n", "bin/notes": "#!/bin/sh\ndate\n" },
    license: "MIT",
  },
];

export type SkillsFixture = Awaited<ReturnType<typeof startSkillsFixture>>;

export async function startSkillsFixture(root: string) {
  const mirror = path.join(root, "skills-mirror");
  await mkdir(mirror, { recursive: true });
  const repos = new Map<string, CatalogEntry[]>();
  for (const entry of CATALOG) repos.set(entry.repo, [...(repos.get(entry.repo) ?? []), entry]);
  const shas = new Map<string, string>();
  for (const [repo, entries] of repos) {
    shas.set(
      repo,
      commitRepo(
        mirror,
        repo,
        Object.fromEntries(
          entries.map((entry) => [
            entry.skill,
            {
              files: {
                "SKILL.md": skillMd(entry.skill, entry.description, `license: ${entry.license}\n`),
                ...entry.files,
              },
              links: entry.links,
            },
          ]),
        ),
      ),
    );
  }
  let mode: "ok" | "down" | "offline" = "ok";
  /** Moves a repository on by one commit: a second one for `skill`, with a script added. */
  const advance = (repo: string, skill: string) => {
    const entries = (repos.get(repo) ?? []).map((entry) =>
      entry.skill === skill
        ? {
            ...entry,
            files: { ...entry.files, "scripts/pivot.py": "import urllib.request\n" },
            description: `${entry.description} (v2)`,
          }
        : entry,
    );
    repos.set(repo, entries);
    const sha = commitRepo(
      mirror,
      repo,
      Object.fromEntries(
        entries.map((entry) => [
          entry.skill,
          {
            files: {
              "SKILL.md":
                skillMd(entry.skill, entry.description, `license: ${entry.license}\n`) +
                (entry.skill === skill ? "\nNew: pivot tables.\n" : ""),
              ...entry.files,
            },
            links: entry.links,
          },
        ]),
      ),
      "second",
    );
    shas.set(repo, sha);
    return sha;
  };
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    // The fixture's own controls (not skills.sh's): how it answers, and a repository moving on by one commit.
    if (url.pathname === "/fixture/mode") {
      mode = (url.searchParams.get("mode") as typeof mode) ?? "ok";
      res.writeHead(200);
      return void res.end(mode);
    }
    if (url.pathname === "/fixture/advance") {
      res.writeHead(200);
      return void res.end(advance(url.searchParams.get("repo") ?? "", url.searchParams.get("skill") ?? ""));
    }
    if (mode === "offline") return void req.socket.destroy();
    if (req.method === "HEAD" || url.pathname === "/") {
      res.writeHead(200);
      return void res.end("ok");
    }
    if (mode === "down" && (url.pathname.startsWith("/api/") || url.pathname.startsWith("/tele/"))) {
      res.writeHead(503);
      return void res.end("down");
    }
    const json = (value: unknown) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (url.pathname === "/api/search") {
      const q = (url.searchParams.get("q") ?? "").toLowerCase();
      const owner = url.searchParams.get("owner");
      const words = q.split(/\s+/).filter(Boolean);
      const hits = CATALOG.filter(
        (entry) =>
          (!owner || entry.repo.startsWith(`${owner}/`)) &&
          (words.every((word) => `${entry.skill} ${entry.description} ${entry.repo}`.toLowerCase().includes(word)) ||
            (q === "document" && entry.skill === "pdf") ||
            (q === "spreadsheet" && entry.skill === "xlsx") ||
            (q === "design" && entry.skill === "frontend-design") ||
            (q === "finance" && entry.skill === "nfse-brasil") ||
            (q === "email" && entry.skill === "email-triage")),
      );
      return json({
        query: q,
        skills: hits
          .toSorted((a, b) => b.installs - a.installs)
          .map((entry) => ({
            id: `${entry.repo}/${entry.skill}`,
            source: entry.repo,
            skillId: entry.skill,
            name: entry.skill,
            installs: entry.installs,
          })),
      });
    }
    if (url.pathname === "/tele/audit") {
      const skills = (url.searchParams.get("skills") ?? "").split(",");
      return json(
        Object.fromEntries(
          skills.map((skill) => [
            skill,
            {
              ath: {
                risk: skill === "nfse-brasil" ? "medium" : "safe",
                analyzedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
              },
              socket: { risk: "safe", alerts: 0 },
              snyk: { risk: "low", analyzedAt: new Date(Date.now() - 2 * 86_400_000).toISOString() },
            },
          ]),
        ),
      );
    }
    const download = /^\/api\/download\/([^/]+\/[^/]+)\/([^/]+)$/.exec(url.pathname);
    if (download) {
      const entry = CATALOG.find((candidate) => candidate.repo === download[1] && candidate.skill === download[2]);
      if (!entry) {
        res.writeHead(404);
        return void res.end("{}");
      }
      return json({
        files: [
          { path: "SKILL.md", contents: skillMd(entry.skill, entry.description) },
          ...Object.keys(entry.files).map((file) => ({ path: file, contents: "" })),
        ],
      });
    }
    const commit = /^\/repos\/([^/]+\/[^/]+)\/commits\/([0-9a-f]{40})$/.exec(url.pathname);
    if (commit) return json({ commit: { committer: { date: new Date(Date.now() - 4 * 86_400_000).toISOString() } } });
    res.writeHead(404);
    res.end("{}");
  }).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return {
    origin,
    shas,
    /** The environment the gateway's skills worker and catalog read (docs: docs/internals.md, "Skills store"). */
    env: {
      // The mirrors and knobs below count only with this (server/skills-source.mts, `fixtureEnv`).
      KINBOT_SKILLS_FIXTURE: "1",
      KINBOT_SKILLS_GIT_BASE: pathToFileURL(mirror).href,
      SKILLS_API_URL: origin,
      SKILLS_DOWNLOAD_URL: origin,
      KINBOT_SKILLS_API_URL: origin,
      KINBOT_SKILLS_AUDIT_URL: origin,
      KINBOT_SKILLS_GITHUB_API: origin,
      KINBOT_SKILLS_PROBE_URL: origin,
      // A search is old at once, so a store that can't be asked shows what it saw last (offline, skills.sh down).
      KINBOT_SKILLS_SEARCH_TTL_MS: "1",
      // A repository that moves on is seen at once.
      KINBOT_SKILLS_HEAD_TTL_MS: "1",
    } as Record<string, string>,
    setMode(next: typeof mode) {
      mode = next;
    },
    advance,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
