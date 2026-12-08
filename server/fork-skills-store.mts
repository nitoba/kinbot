// fork (#120): the skills store's reads and writes, on top of the catalog (skills.sh), the runner (the `skills` package in
// its own process) and the bots' folders. Everything a skill's page shows comes from a copy of the skill at one commit,
// fetched from GitHub into Kinbot's own cache (`skills-cache/trees`) and read as plain files; nothing in it runs.
import path from "node:path";
import { readdir } from "node:fs/promises";
import { guardBotFolders, plainFailure, readLock, type LockEntry } from "./fork-skills-bots.mts";
import type { Audit, SkillsCatalog } from "./fork-skills-catalog.mts";
import type { SkillsRunner } from "./fork-skills-runner.mts";
import { SKILL_FOLDERS, isCommitSha, isOfficialSource, parseGithubSource } from "./fork-skills-source.mts";
import {
  changeNotes,
  describeRuns,
  diffTrees,
  folderHash,
  parseFrontmatter,
  readText,
  readTree,
  type FileChange,
  type Runs,
} from "./fork-skills-tree.mts";

export type Detail = {
  repo: string;
  skill: string;
  sha: string;
  shortSha: string;
  committedAt: string | null;
  description: string;
  official: boolean;
  installs: number | null;
  license: string | null;
  readme: string;
  files: { path: string; size: number }[];
  filesTruncated: boolean;
  runs: Runs;
  audit: Audit | null;
};

export type InstalledSkill = {
  name: string;
  description: string;
  /** "store" came from the store (it is in the lock), "hand" was put there by hand, "changed" is a store skill edited since. */
  origin: "store" | "hand";
  modified: boolean;
  repo: string | null;
  commit: string | null;
  folders: string[];
};

const stageKey = (repo: string) => repo.replace("/", "__");

/** Whether any copy of a store skill in the bot's folders is no longer what the lock says was added. */
async function editedHere(cwd: string, name: string, entry: LockEntry | undefined): Promise<boolean> {
  if (!entry?.computedHash) return false;
  for (const folder of SKILL_FOLDERS) {
    const hash = await folderHash(path.join(cwd, ...folder.split("/"), name));
    if (hash !== null && hash !== entry.computedHash) return true;
  }
  return false;
}

export function createSkillsStore({
  dataRoot,
  runner,
  catalog,
}: {
  dataRoot: string;
  runner: SkillsRunner;
  catalog: SkillsCatalog;
}) {
  const trees = path.join(dataRoot, "skills-cache", "trees");
  const staging = new Map<string, Promise<string>>();

  /** The folder holding one skill at one commit (fetched once, kept), as `<stage>/.agents/skills/<skill>`. */
  function stage(repo: string, skill: string, sha: string): Promise<string> {
    const base = path.join(trees, stageKey(repo), sha);
    const dir = path.join(base, ".agents", "skills", skill);
    const key = `${repo}@${sha}@${skill}`;
    const running = staging.get(key);
    if (running) return running;
    const work = (async () => {
      if ((await readText(dir, "SKILL.md", 10)) !== null) return dir;
      try {
        const staged = await runner.call<{ results: { ok: boolean; failed: { code: string; message: string }[] }[] }>(
          { op: "stage", repo, sha, skill, stageDir: base },
          { timeoutMs: 180_000 },
        );
        const failed = staged.results.find((result) => !result.ok);
        if (failed)
          throw Object.assign(new Error(failed.failed[0]?.message ?? "It couldn't be copied."), {
            code: failed.failed[0]?.code,
          });
      } catch (error) {
        // The same checks an add makes (links, duplicate names, the skill being there): a skill that fails them can't be added, and says why.
        const { code, message } = error as { code?: string; message?: string };
        const transient = /GIT_|SOURCE_FETCH|TIMEOUT|WORKER/.test(code ?? "");
        throw Object.assign(
          new Error(plainFailure(message, code)),
          transient ? { status: 502, code: "unreachable" } : { status: 422, code: "cant-add" },
        );
      }
      return dir;
    })().finally(() => staging.delete(key));
    staging.set(key, work);
    return work;
  }

  /** What the lock of a staged commit says about a skill, for its hash. */
  async function stagedLock(repo: string, skill: string, sha: string): Promise<LockEntry | null> {
    const base = path.join(trees, stageKey(repo), sha);
    return (await readLock(base))[skill] ?? null;
  }

  return {
    stage,

    async detail(input: { repo: unknown; skill: unknown; sha?: unknown }): Promise<Detail> {
      const parsed = parseGithubSource(input.repo);
      const skill = String(input.skill ?? "");
      if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(skill))
        throw Object.assign(new Error("That skill's name isn't one Kinbot can use."), { status: 400 });
      const head = input.sha === undefined || input.sha === "" ? await catalog.head(parsed.repoId) : null;
      const sha = head?.sha ?? String(input.sha);
      if (!isCommitSha(sha))
        throw Object.assign(new Error("A skill is only opened at a full commit."), { status: 400 });
      const dir = await stage(parsed.repoId, skill, sha);
      const [tree, text, audit, known, committedAt] = await Promise.all([
        readTree(dir),
        readText(dir, "SKILL.md"),
        catalog.audit(parsed.repoId, skill),
        catalog.known(parsed.repoId, skill),
        head ? head.date : catalog.commitDate(parsed.repoId, sha),
      ]);
      const { meta, body } = parseFrontmatter(text ?? "");
      return {
        repo: parsed.repoId,
        skill,
        sha,
        shortSha: sha.slice(0, 7),
        committedAt,
        description: meta.description ?? known.description ?? "",
        official: isOfficialSource(parsed.repoId),
        installs: known.installs,
        license:
          meta.license ??
          (tree.files.some((file) => /^licen[sc]e(\.\w+)?$/i.test(file.path)) ? "See the LICENSE file" : null),
        readme: body.trim().slice(0, 40_000),
        files: tree.files,
        filesTruncated: tree.truncated,
        runs: await describeRuns(dir, tree.files, meta),
        audit,
      };
    },

    /** The skills a repository holds (for "Add from a GitHub link" without a skill named), at its latest commit. */
    async repoSkills(
      input: unknown,
    ): Promise<{ repo: string; sha: string; skill: string | null; skills: { name: string; description: string }[] }> {
      const parsed = parseGithubSource(input);
      const head = await catalog.head(parsed.repoId);
      const { skills } = await runner.call<{ skills: { name: string; description: string }[] }>(
        { op: "repo", repo: parsed.repoId, sha: head.sha },
        { timeoutMs: 120_000 },
      );
      return { repo: parsed.repoId, sha: head.sha, skill: parsed.skill, skills };
    },

    /** What each bot has of one skill, from the bots' locks: not added, up to date, or on an older commit. */
    async where(repo: string, skill: string, sha: string, bots: { slug: string; cwd: string }[]) {
      return Promise.all(
        bots.map(async (bot) => {
          const entry = (await readLock(bot.cwd))[skill];
          const has = Boolean(entry && entry.source.toLowerCase() === repo.toLowerCase());
          return { slug: bot.slug, has, commit: has ? entry!.commit : null, upToDate: has && entry!.commit === sha };
        }),
      );
    },

    /** A bot's skills: the ones from the store (its lock), the ones put there by hand, and whether a store one was edited. */
    async installed(cwd: string): Promise<InstalledSkill[]> {
      const { bots } = await runner.call<{
        bots: Record<
          string,
          {
            name: string;
            description: string;
            status: string;
            source: string | null;
            lock: { commit?: string } | null;
            paths: string[];
          }[]
        >;
      }>({ op: "list", cwds: [cwd] }, { timeoutMs: 30_000 });
      const lock = await readLock(cwd);
      const seen = new Set<string>();
      const out: InstalledSkill[] = await Promise.all(
        (bots[cwd] ?? []).map(async (skill) => {
          seen.add(skill.name);
          const tracked = skill.name in lock || skill.status === "tracked" || skill.status === "modified";
          return {
            name: skill.name,
            description: skill.description,
            origin: tracked ? "store" : "hand",
            modified: skill.status === "modified" || (await editedHere(cwd, skill.name, lock[skill.name])),
            repo: tracked ? lock[skill.name]?.source || skill.source : null,
            commit: lock[skill.name]?.commit ?? skill.lock?.commit ?? null,
            folders: skill.paths.map((folder) => path.relative(cwd, folder).split(path.sep).join("/")),
          };
        }),
      );
      // A hand-added skill in `.agents/skills` that the package didn't list (it lists what its agents read).
      for (const folder of [".agents/skills", ".claude/skills"]) {
        for (const entry of await readdir(path.join(cwd, ...folder.split("/")), { withFileTypes: true }).catch(
          () => [],
        )) {
          if (!entry.isDirectory() || seen.has(entry.name)) continue;
          const text = await readText(path.join(cwd, ...folder.split("/"), entry.name), "SKILL.md", 20_000);
          if (text === null) continue;
          seen.add(entry.name);
          out.push({
            name: entry.name,
            description: parseFrontmatter(text).meta.description ?? "",
            origin: entry.name in lock ? "store" : "hand",
            modified: false,
            repo: lock[entry.name]?.source ?? null,
            commit: lock[entry.name]?.commit ?? null,
            folders: [`${folder}/${entry.name}`],
          });
        }
      }
      return out.toSorted((a, b) => a.name.localeCompare(b.name));
    },

    /** Which of a bot's store skills have a newer version: the repository moved on AND the skill's folder differs. */
    async updates(cwd: string): Promise<{ name: string; to: string; toShort: string }[]> {
      const lock = await readLock(cwd);
      const found: { name: string; to: string; toShort: string }[] = [];
      for (const [name, entry] of Object.entries(lock)) {
        if (!entry.commit || !entry.source || !/^[^/]+\/[^/]+$/.test(entry.source)) continue;
        try {
          const head = await catalog.head(entry.source);
          if (head.sha === entry.commit) continue;
          await stage(entry.source, name, head.sha);
          const staged = await stagedLock(entry.source, name, head.sha);
          if (staged?.computedHash && staged.computedHash === entry.computedHash) continue;
          found.push({ name, to: head.sha, toShort: head.sha.slice(0, 7) });
        } catch {
          // Can't tell right now (offline, repository gone): no badge, and the skill keeps working.
        }
      }
      return found;
    },

    /**
     * What an update would change, or what a bot changed in a store skill ("Changed here"): the files that differ between
     * the commit it came from (or the new one) and what is in the bot's folder now.
     */
    async diff(
      cwd: string,
      name: string,
      to: string | null,
    ): Promise<{
      from: string | null;
      to: string | null;
      shortFrom: string | null;
      shortTo: string | null;
      files: FileChange[];
      notes: string[];
      audit: Audit | null;
    }> {
      const entry = (await readLock(cwd))[name];
      if (!entry?.commit) throw Object.assign(new Error("That skill didn't come from the store."), { status: 404 });
      const installed = path.join(cwd, ".claude", "skills", name);
      const old = await stage(entry.source, name, entry.commit);
      const target = to ? await stage(entry.source, name, to) : null;
      const before = old;
      const after = target ?? installed;
      const files = await diffTrees(before, after);
      return {
        from: entry.commit,
        to,
        shortFrom: entry.commit.slice(0, 7),
        shortTo: to ? to.slice(0, 7) : null,
        files,
        notes: await changeNotes(before, after, files),
        audit: to ? await catalog.audit(entry.source, name) : null,
      };
    },

    async remove(cwd: string, name: string): Promise<{ removed: boolean }> {
      if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(name))
        throw Object.assign(new Error("That skill's name isn't one Kinbot can use."), { status: 400 });
      await guardBotFolders(cwd, name);
      const result = await runner.call<{ removed: string[]; failed: { message: string }[] }>(
        { op: "remove", cwd, names: [name] },
        { timeoutMs: 30_000 },
      );
      if (result.failed.length) throw Object.assign(new Error(result.failed[0].message), { status: 500 });
      return { removed: result.removed.includes(name) };
    },
  };
}

export type SkillsStore = ReturnType<typeof createSkillsStore>;
