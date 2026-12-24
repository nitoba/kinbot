// (#120) The skills store's reads and writes, on top of the catalog (skills.sh), the runner (the `skills` package in
// its own process) and the bots' folders. Everything a skill's page shows comes from a copy of the skill at one commit,
// fetched from GitHub into Kinbot's own cache (`skills-cache/trees`) and read as plain files; nothing in it runs.
import path from "node:path";
import { lstat, readdir, readFile } from "node:fs/promises";
import { plainFailure, readLock, type LockEntry } from "./skills-bots.mts";
import { inProcessPlacer, type SkillsPlacer } from "./skills-placer.mts";
import type { SkillRecords } from "./skills-records.mts";
import type { Audit, SkillsCatalog } from "./skills-catalog.mts";
import type { SkillsRunner } from "./skills-runner.mts";
import { SKILL_FOLDERS, isCommitSha, isOfficialSource, isSkillName, parseGithubSource } from "./skills-source.mts";
import { changeNotes } from "./skills-notes.mts";
import {
  describeRuns,
  diffTrees,
  folderHash,
  MAX_HEADER,
  parseFrontmatter,
  readText,
  readTree,
  type FileChange,
  type Runs,
  type Unread,
} from "./skills-tree.mts";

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
  /** "store" came from the store, "computer" was copied from the owner's own (skills-computer.mts), "hand" was put there by hand. */
  origin: "store" | "hand" | "computer";
  modified: boolean;
  repo: string | null;
  commit: string | null;
  folders: string[];
  /** The tools its header pre-approves ("unreadable header" when it doesn't parse), read from the bot's own copy. */
  allowedTools: string | null;
};

const stageKey = (repo: string) => repo.replace("/", "__");

export function createSkillsStore({
  dataRoot,
  runner,
  catalog,
  records,
  placer = inProcessPlacer,
}: {
  dataRoot: string;
  runner: SkillsRunner;
  catalog: SkillsCatalog;
  records: SkillRecords;
  placer?: SkillsPlacer;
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

  /** The lock entry the package wrote for a staged commit, as it wrote it: it goes into the bot's own lock. */
  async function stagedEntry(repo: string, skill: string, sha: string): Promise<Record<string, unknown> | null> {
    const file = path.join(trees, stageKey(repo), sha, "skills-lock.json");
    try {
      if (!(await lstat(file)).isFile()) return null;
      const entry = (JSON.parse(await readFile(file, "utf8")) as { skills?: Record<string, unknown> }).skills?.[skill];
      return entry && typeof entry === "object" && !Array.isArray(entry) ? (entry as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }

  /**
   * The copy of a skill at a commit that the store showed (its page, its permissions), checked to be what the package
   * recorded when it fetched it: an add copies exactly this folder, never a second clone the person didn't see.
   */
  async function reviewed(
    repo: string,
    skill: string,
    sha: string,
  ): Promise<{ dir: string; computedHash: string; entry: Record<string, unknown> }> {
    const dir = await stage(repo, skill, sha);
    const [lock, entry, hash] = await Promise.all([
      stagedLock(repo, skill, sha),
      stagedEntry(repo, skill, sha),
      folderHash(dir),
    ]);
    if (!lock || !entry || lock.commit !== sha || !lock.computedHash || hash !== lock.computedHash)
      throw Object.assign(
        new Error("The copy Kinbot showed you doesn't match what was fetched, so nothing was written."),
        {
          status: 409,
          code: "SKILLS_HASH_MISMATCH",
        },
      );
    return { dir, computedHash: hash, entry };
  }

  return {
    stage,
    reviewed,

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
        runs: await describeRuns(dir, tree, meta),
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

    /** What each bot has of one skill, from Kinbot's own records: not added, up to date, or on an older commit. */
    async where(repo: string, skill: string, sha: string, bots: { slug: string; cwd: string }[]) {
      return Promise.all(
        bots.map(async (bot) => {
          const entry = (await records.get(bot.slug))[skill];
          const has = Boolean(entry && entry.source.toLowerCase() === repo.toLowerCase());
          return { slug: bot.slug, has, commit: has ? entry!.commit : null, upToDate: has && entry!.commit === sha };
        }),
      );
    },

    /**
     * A bot's skills: what Kinbot recorded as added from the store (and whether a copy was edited since), and the folders it
     * finds that no record names (put there by hand, or by the bot). The bot's own `skills-lock.json` is never believed.
     */
    async installed(slug: string, cwd: string): Promise<InstalledSkill[]> {
      const recorded = await records.get(slug);
      const found = new Map<string, InstalledSkill>();
      for (const folder of SKILL_FOLDERS) {
        const base = path.join(cwd, ...folder.split("/"));
        for (const entry of await readdir(base, { withFileTypes: true }).catch(() => [])) {
          // A link is not a skill: it could point anywhere, and what it points at is not read.
          if (!entry.isDirectory() || !isSkillName(entry.name)) continue;
          const dir = path.join(base, entry.name);
          // Only the header is needed here, and it may be at most MAX_HEADER long: a bot's 200 KB SKILL.md isn't read whole.
          const text = await readText(dir, "SKILL.md", MAX_HEADER + 4096);
          if (text === null) continue;
          const record = recorded[entry.name];
          const before = found.get(entry.name);
          const { meta } = parseFrontmatter(text);
          const tools = meta.invalid ? "unreadable header" : (meta.allowedTools ?? null);
          const hash = record ? await folderHash(dir) : null;
          found.set(entry.name, {
            name: entry.name,
            description: before?.description || meta.description || "",
            origin: record ? "store" : "hand",
            modified: Boolean(before?.modified || (record && hash !== null && hash !== record.computedHash)),
            repo: record?.source ?? null,
            commit: record?.commit ?? null,
            folders: [...(before?.folders ?? []), `${folder}/${entry.name}`],
            allowedTools: before?.allowedTools ?? tools,
          });
        }
      }
      return [...found.values()].toSorted((a, b) => a.name.localeCompare(b.name));
    },

    /** Which of a bot's store skills have a newer version: the repository moved on AND the skill's folder differs. */
    async updates(slug: string): Promise<{ name: string; to: string; toShort: string }[]> {
      const found: { name: string; to: string; toShort: string }[] = [];
      for (const [name, entry] of Object.entries(await records.get(slug))) {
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
      slug: string,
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
      if (!isSkillName(name))
        throw Object.assign(new Error("That skill's name isn't one Kinbot can use."), { status: 400 });
      const entry = (await records.get(slug))[name];
      if (!entry) throw Object.assign(new Error("That skill didn't come from the store."), { status: 404 });
      const installed = path.join(cwd, ".claude", "skills", name);
      const old = await stage(entry.source, name, entry.commit);
      const target = to ? await stage(entry.source, name, to) : null;
      const after = target ?? installed;
      const files = await diffTrees(old, after);
      return {
        from: entry.commit,
        to,
        shortFrom: entry.commit.slice(0, 7),
        shortTo: to ? to.slice(0, 7) : null,
        files,
        notes: await changeNotes(old, after, files),
        audit: to ? await catalog.audit(entry.source, name) : null,
      };
    },

    /** What a skill at a commit can do beyond reading: what it runs as it is opened, its hooks, the tools its header pre-approves, and what of it wasn't read. */
    async permissionsOf(
      repo: string,
      skill: string,
      sha: string,
    ): Promise<{ inline: boolean; hooks: boolean; allowedTools: string | null; unread: Unread | null }> {
      const dir = await stage(repo, skill, sha);
      const { meta } = parseFrontmatter((await readText(dir, "SKILL.md")) ?? "");
      if (meta.invalid)
        throw Object.assign(
          new Error("This skill's header can't be read, so Kinbot can't tell what it may run. It wasn't added."),
          { status: 422, code: "cant-add" },
        );
      const { inline, hooks, allowedTools, partial, unread } = await describeRuns(dir, await readTree(dir), meta);
      return { inline: inline.length > 0, hooks, allowedTools, unread: partial ? unread : null };
    },

    async remove(slug: string, cwd: string, name: string): Promise<{ removed: boolean }> {
      if (!isSkillName(name))
        throw Object.assign(new Error("That skill's name isn't one Kinbot can use."), { status: 400 });
      const removed = await placer.remove(cwd, name);
      await records.remove(slug, name);
      return { removed };
    },
  };
}

export type SkillsStore = ReturnType<typeof createSkillsStore>;
