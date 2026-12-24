// The owner's personal skills of Claude Code (~/.claude/skills) and Codex (~/.codex/skills, ~/.agents/skills), listed and copied into
// a bot (DESIGN.md, section 51). For the list only names, headers and file lists are read. A copy goes the store's way: the skill is
// set aside whole in Kinbot's own cache (`skills-cache/computer`, where no bot writes), that is what the owner looks at, and that,
// checked by its hash, is what lands in the bot (skills-place.mts). The originals are only ever read.
//
// A link is followed in one case alone: a skill's folder that is a link into one of these same folders, as the `skills` tool makes
// them. Any other link, wherever it leads, is said and nothing behind it is read.
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, opendir, readFile, realpath, rename, rm, stat, readdir } from "node:fs/promises";
import path from "node:path";
import { plainText } from "../shared/plain-text.mts";
import { skillNameOf } from "../shared/skill-offers.mts";
import type {
  ComputerProblem,
  ComputerRuns,
  ComputerSkill,
  CopyOutcome,
  OriginalChange,
  ReviewedSkill,
  SkillApp,
} from "../shared/skills-computer.mts";
import { replaceFile } from "./safe-write.mts";
import { guardBotFolders } from "./skills-bots.mts";
import type { SkillsPlacer } from "./skills-placer.mts";
import type { SkillRecords } from "./skills-records.mts";
import { isSkillName, scriptFiles, SKILL_FOLDERS } from "./skills-source.mts";
import {
  changeNotes,
  describeRuns,
  diffTrees,
  folderHash,
  hashCovers,
  MAX_HEADER,
  parseFrontmatter,
  readText,
  type FileChange,
  type TreeFile,
} from "./skills-tree.mts";

/** A skill with more files than this isn't looked through whole (skills-tree.mts reads as many). */
export const MANY_FILES = 400;
/** Past these it isn't copied at all. */
const MAX_FILES = 2_000;
const MAX_BYTES = 50 << 20;
const MAX_DEPTH = 16;
/** Names of programs sent to the page; how many there are is always the true number. */
const SHOWN = 40;
/** Folders looked at in each place. */
const MAX_SKILLS = 500;
/** How long something set aside and never copied is kept. */
const STAGE_MS = 24 * 3_600_000;
const HASH = /^[0-9a-f]{64}$/;
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;

const PLACES: { app: SkillApp; folder: string[] }[] = [
  { app: "claude", folder: [".claude", "skills"] },
  { app: "codex", folder: [".codex", "skills"] },
  { app: "codex", folder: [".agents", "skills"] },
];

const failure = (message: string, status: number, code: string) => Object.assign(new Error(message), { status, code });
const problemOf = (error: unknown): ComputerProblem => {
  const { code, problem } = (error ?? {}) as { code?: string; problem?: ComputerProblem };
  return problem ?? (code === "ENOENT" || code === "ENOTDIR" ? "gone" : code === "ELOOP" ? "link" : "unreadable");
};
const stop = (problem: ComputerProblem) => Object.assign(new Error(problem), { problem });
const within = (root: string, target: string) => {
  const relative = path.relative(root, target);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
};

/** What an agent runs by itself as it opens a text of a skill: !`command`, and a fence whose first word is "!". */
const INLINE = /!`[^`\n]+`|(?:`{3,}|~{3,})[ \t]*!/u;
const TEXT = /\.(?:md|markdown|mdx|txt)$/iu;
/** A text longer than this is looked at up to here, and said to be looked at in part. */
const LOOKED = 1 << 20;

/**
 * What a list of names doesn't show (skills-source.mts `scriptFiles` goes by folder and extension): a text that runs a command as it is
 * opened, and a program with no extension, or another one, that says so in its first bytes (`#!`).
 */
async function hiddenPrograms(dir: string, files: TreeFile[]) {
  const known = new Set(scriptFiles(files.map((file) => file.path)));
  const inline: string[] = [];
  const programs: string[] = [];
  let partial = false;
  for (const { path: file, size } of files) {
    const isText = TEXT.test(file);
    const text = await readText(dir, file, isText ? LOOKED : 2);
    if (text === null) {
      partial = true;
      continue;
    }
    if (isText) {
      if (INLINE.test(text)) inline.push(file);
      partial ||= size > LOOKED;
    }
    if (text.startsWith("#!") && !known.has(file)) programs.push(file);
  }
  return { inline, programs, partial };
}

/** Every plain file the store's hash covers, without opening one. It stops at a link, and at more than is ever copied. */
async function listFiles(dir: string): Promise<TreeFile[]> {
  const files: TreeFile[] = [];
  let bytes = 0;
  async function walk(current: string, prefix: string, depth: number) {
    if (depth > MAX_DEPTH) throw stop("huge");
    for await (const entry of await opendir(current)) {
      if (!hashCovers(entry.name, entry.isDirectory())) continue;
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(full, relative, depth + 1);
      else if (!entry.isFile()) throw stop("link");
      else {
        const { size } = await lstat(full);
        bytes += size;
        if (files.length >= MAX_FILES || bytes > MAX_BYTES) throw stop("huge");
        files.push({ path: relative, size });
      }
    }
  }
  await walk(dir, "", 0);
  return files.toSorted((a, b) => (a.path < b.path ? -1 : 1));
}

/**
 * One plain file's bytes: never through a link that took its place or a folder's on the way to it (`dir` is the skill's real folder, and
 * the file must really be where it says), and never waiting on a pipe put there meanwhile.
 */
export async function readPlain(dir: string, relative: string): Promise<Buffer> {
  const file = path.join(dir, ...relative.split("/"));
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  const handle = await open(file, flags);
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw stop("link");
    if ((await realpath(file)) !== file) throw stop("link");
    const there = await lstat(file);
    if (there.ino !== info.ino || there.dev !== info.dev) throw stop("link");
    if (info.size > MAX_BYTES) throw stop("huge");
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

type Found = ComputerSkill & {
  /** Where it is: the real folder, and how a copy's record names it. */
  dir: string;
  origin: string;
};

/** What Kinbot wrote down of a copy: where no bot can write, beside the store's own records and apart from them. */
export type CopyRecord = {
  name: string;
  /** The place and folder it came from (`claude/invoices`), never a path. */
  origin: string;
  hash: string;
  copiedAt: string;
  /** The changed original the owner chose to leave alone. */
  kept?: string;
};

function createCopyRecords(dir: string) {
  let queue: Promise<unknown> = Promise.resolve();
  const fileOf = (slug: string) => {
    if (!SLUG.test(slug)) throw failure("Not a bot.", 400, "bot");
    return path.join(dir, `${slug}.json`);
  };
  async function get(slug: string): Promise<Record<string, CopyRecord>> {
    const text = await readFile(fileOf(slug), "utf8").catch(() => "{}");
    const out: Record<string, CopyRecord> = {};
    try {
      const { skills } = JSON.parse(text) as { skills?: Record<string, CopyRecord> };
      for (const [name, one] of Object.entries(skills ?? {}))
        if (isSkillName(name) && one && HASH.test(one.hash) && /^\d\/[^/]+$/u.test(one.origin))
          out[name] = { ...one, name };
    } catch {
      // Unreadable is no record: those skills read as put there by hand.
    }
    return out;
  }
  const change = (slug: string, edit: (skills: Record<string, CopyRecord>) => void) => {
    const next = queue.then(async () => {
      const skills = await get(slug);
      edit(skills);
      await mkdir(dir, { recursive: true });
      await replaceFile(fileOf(slug), `${JSON.stringify({ version: 1, skills }, null, 2)}\n`);
    });
    queue = next.catch(() => {});
    return next;
  };
  return {
    get,
    set: (slug: string, record: CopyRecord) => change(slug, (skills) => void (skills[record.name] = record)),
    remove: (slug: string, name: string) => change(slug, (skills) => void delete skills[name]),
    forget: (slug: string) => {
      const next = queue.then(() => rm(fileOf(slug), { force: true }));
      queue = next.catch(() => {});
      return next;
    },
    async hashes(): Promise<Set<string>> {
      const names = (await readdir(dir).catch(() => [])).filter((name) => name.endsWith(".json"));
      const all = await Promise.all(names.map((name) => get(name.slice(0, -5)).catch(() => ({}))));
      return new Set(all.flatMap((skills) => Object.values(skills).map((one) => one.hash)));
    },
  };
}

/** One folder of a place: what it says of itself, and whether it can be copied. Null when it is no skill. */
async function look(place: { dir: string; index: number; app: SkillApp }, folder: string, roots: string[]) {
  const origin = `${place.index}/${folder}`;
  const full = path.join(place.dir, folder);
  const base = {
    id: createHash("sha256").update(origin).digest("hex").slice(0, 24),
    name: plainText(folder),
    description: "",
    apps: [place.app],
    files: 0,
    runs: false,
    big: false,
    origin,
    dir: full,
  };
  const bad = (problem: ComputerProblem): Found => ({ ...base, problem });
  try {
    const info = await lstat(full);
    let dir = full;
    if (info.isSymbolicLink()) {
      const target = await realpath(full).catch(() => null);
      if (!target) return bad("gone");
      if (!roots.some((root) => within(root, target))) return bad("outside");
      if (!(await stat(target)).isDirectory()) return null;
      dir = target;
    } else if (!info.isDirectory()) return null;
    const header = await lstat(path.join(dir, "SKILL.md")).catch(() => null);
    if (!header) return null;
    if (!header.isFile()) return bad("link");
    const text = await readText(dir, "SKILL.md", MAX_HEADER + 4096);
    if (text === null) return bad("unreadable");
    const { meta } = parseFrontmatter(text);
    const said = {
      ...base,
      dir,
      name: plainText(meta.name || folder).slice(0, 80),
      description: plainText(meta.description ?? "").slice(0, 400),
    };
    const files = await listFiles(dir).catch((error: unknown) => problemOf(error));
    if (typeof files === "string") return { ...said, problem: files };
    return {
      ...said,
      files: files.length,
      big: files.length > MANY_FILES,
      runs:
        INLINE.test(text) ||
        meta.hooks ||
        Boolean(meta.allowedTools) ||
        scriptFiles(files.map((file) => file.path)).length > 0,
      problem: meta.invalid ? ("header" as const) : null,
      /** What tells the same skill in both places, without reading a file: its words, and each file's name and size. */
      print: createHash("sha256")
        .update(JSON.stringify([folder, text, files]))
        .digest("hex"),
    };
  } catch (error) {
    return bad(problemOf(error));
  }
}

const botDirs = (cwd: string, name: string) =>
  SKILL_FOLDERS.map((folder) => path.join(cwd, ...folder.split("/"), name));

const there = async (cwd: string, name: string) => {
  for (const dir of botDirs(cwd, name)) if (await lstat(dir).catch(() => null)) return true;
  return false;
};
const sameThere = async (cwd: string, name: string, hash: string) =>
  (await Promise.all(botDirs(cwd, name).map((dir) => folderHash(dir)))).every((one) => one === hash);

async function freeName(cwd: string, name: string) {
  for (let n = 2; n < 50; n++) {
    const other = `${name.slice(0, 60)}-${n}`;
    if (!(await there(cwd, other))) return other;
  }
  throw stop("name");
}

export function createComputerSkills({
  home,
  dataRoot,
  placer,
  storeRecords,
  hasNeverRule,
  told = async () => {},
  now = () => Date.now(),
}: {
  /** The owner's home folder. */
  home: string;
  dataRoot: string;
  placer: SkillsPlacer;
  storeRecords: SkillRecords;
  hasNeverRule: (slug: string) => Promise<boolean>;
  /** A bot got a skill: its next conversation finds it. */
  told?: (slug: string) => Promise<void>;
  now?: () => number;
}) {
  const cache = path.join(dataRoot, "skills-cache", "computer");
  const records = createCopyRecords(path.join(dataRoot, "skills-cache", "computer-records"));
  const stagedAt = (hash: string) => path.join(cache, hash);

  const realRoots = async () =>
    (await Promise.all(PLACES.map(({ folder }) => realpath(path.join(home, ...folder)).catch(() => null)))).map(
      (dir, index) => ({ dir, index, app: PLACES[index]!.app }),
    );

  async function scan(): Promise<Found[]> {
    const places = (await realRoots()).filter((place): place is typeof place & { dir: string } => place.dir !== null);
    const roots = places.map((place) => place.dir);
    const byPrint = new Map<string, Found>();
    for (const place of places) {
      const folders: string[] = [];
      try {
        for await (const entry of await opendir(place.dir)) {
          // Hidden folders are the app's own (Codex keeps the ones it ships in `.system`).
          if (!entry.name.startsWith(".")) folders.push(entry.name);
          if (folders.length >= MAX_SKILLS) break;
        }
      } catch {
        continue;
      }
      for (const folder of folders.toSorted()) {
        const found = await look(place, folder, roots);
        if (!found) continue;
        const key = "print" in found ? (found.print as string) : found.origin;
        const before = byPrint.get(key);
        if (!before) byPrint.set(key, found);
        else if (!before.apps.includes(place.app)) before.apps.push(place.app);
      }
    }
    return [...byPrint.values()].toSorted((a, b) => a.name.localeCompare(b.name));
  }

  /** Reads the skill whole into the cache, under the hash of what was read. A link that appeared meanwhile stops it. */
  async function stage(dir: string): Promise<{ hash: string; files: TreeFile[] }> {
    const real = await realpath(dir);
    const files = await listFiles(dir);
    if (!files.some((file) => file.path === "SKILL.md")) throw stop("gone");
    await mkdir(cache, { recursive: true });
    const temp = path.join(cache, `.new-${randomUUID()}`);
    try {
      for (const file of files) {
        const target = path.join(temp, ...file.path.split("/"));
        const content = await readPlain(real, file.path);
        await mkdir(path.dirname(target), { recursive: true });
        await replaceFile(target, content);
      }
      const hash = await folderHash(temp);
      if (!hash) throw stop("unreadable");
      if ((await folderHash(stagedAt(hash))) !== hash) {
        await rm(stagedAt(hash), { recursive: true, force: true });
        await rename(temp, stagedAt(hash));
      }
      return { hash, files };
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }

  /** What was set aside, never copied and old goes; a copy's own stays, to say later what changed. */
  async function sweep() {
    const used = await records.hashes();
    for (const name of await readdir(cache).catch(() => [])) {
      if (used.has(name)) continue;
      const info = await lstat(path.join(cache, name)).catch(() => null);
      if (info && now() - info.mtimeMs > STAGE_MS) await rm(path.join(cache, name), { recursive: true, force: true });
    }
  }

  async function runsOf(hash: string, files: TreeFile[]): Promise<ComputerRuns> {
    const dir = stagedAt(hash);
    const { meta } = parseFrontmatter((await readText(dir, "SKILL.md")) ?? "");
    if (meta.invalid) throw stop("header");
    const runs = await describeRuns(dir, { files, truncated: files.length > MANY_FILES }, meta);
    const hidden = await hiddenPrograms(dir, files);
    const programs = [...runs.scripts.names, ...hidden.programs];
    return {
      scripts: programs.slice(0, SHOWN),
      programs: programs.length,
      inline: hidden.inline.slice(0, SHOWN),
      hooks: runs.hooks,
      allowedTools: runs.allowedTools,
      network: runs.network,
      partial: runs.partial || hidden.partial,
    };
  }

  /** Whether the bot has, under this name, Kinbot's own copy of that original, as it was copied. */
  async function isCopyOf(bot: { slug: string; cwd: string }, name: string, origin: string) {
    const record = (await records.get(bot.slug))[name];
    return record?.origin === origin && (await sameThere(bot.cwd, name, record.hash));
  }

  const byOrigin = async (origin: string) => {
    const [index, ...rest] = origin.split("/");
    const place = (await realRoots())[Number(index)];
    if (!place?.dir) return null;
    const roots = (await realRoots()).flatMap(({ dir }) => dir ?? []);
    const found = await look({ ...place, dir: place.dir }, rest.join("/"), roots);
    return found && (found.problem === null || found.problem === "header") ? found : null;
  };

  return {
    records,

    async list(): Promise<ComputerSkill[]> {
      return (await scan()).map(({ id, name, description, apps, files, runs, big, problem }) => ({
        id,
        name,
        description,
        apps,
        files,
        runs,
        big,
        problem,
      }));
    },

    /** Sets each one aside whole and says what it can run, and what the bot has under its name. */
    async review(ids: readonly string[], bot: { slug: string; cwd: string }) {
      await sweep();
      const all = await scan();
      const ready: ReviewedSkill[] = [];
      const failed: { id: string; name: string; problem: ComputerProblem }[] = [];
      for (const id of ids) {
        const found = all.find((one) => one.id === id);
        if (!found) {
          failed.push({ id, name: "", problem: "gone" });
          continue;
        }
        try {
          if (found.problem) throw stop(found.problem);
          const folder = found.origin.split("/")[1]!;
          const as = isSkillName(folder) ? folder : skillNameOf(folder);
          if (!isSkillName(as)) throw stop("name");
          const { hash, files } = await stage(found.dir);
          const taken = await there(bot.cwd, as);
          const origin = (await storeRecords.get(bot.slug))[as]
            ? "store"
            : (await records.get(bot.slug))[as]
              ? "computer"
              : "hand";
          ready.push({
            id,
            name: found.name,
            hash,
            as,
            files: files.slice(0, MANY_FILES),
            count: files.length,
            runs: await runsOf(hash, files),
            has: taken
              ? {
                  same: await sameThere(bot.cwd, as, hash),
                  origin,
                  update: await isCopyOf(bot, as, found.origin),
                  both: await freeName(bot.cwd, as),
                }
              : null,
          });
        } catch (error) {
          failed.push({ id, name: found.name, problem: problemOf(error) });
        }
      }
      return { ready, failed };
    },

    /**
     * Copies what was looked at into the bot. A name the bot has is only written over when what is there is Kinbot's own copy of the
     * same original, as it was copied: anything else keeps its name, and this one takes another.
     */
    async copy(
      items: readonly { id: string; hash: string; as: string; name: string }[],
      bot: { slug: string; cwd: string },
    ): Promise<CopyOutcome> {
      const outcome: CopyOutcome = { copied: [], failed: [] };
      const all = await scan();
      const never = await hasNeverRule(bot.slug);
      for (const item of items) {
        const fail = (problem: CopyOutcome["failed"][number]["problem"]) =>
          void outcome.failed.push({ hash: item.hash, name: item.name, problem });
        const dir = stagedAt(item.hash);
        const origin = all.find((one) => one.id === item.id)?.origin;
        if (!origin || (await folderHash(dir)) !== item.hash) {
          fail("gone");
          continue;
        }
        const { meta } = parseFrontmatter((await readText(dir, "SKILL.md")) ?? "");
        // As the store has it: tools a header allows would go around a Never rule (#62).
        if (meta.invalid || (never && meta.allowedTools)) {
          fail(meta.invalid ? "header" : "never");
          continue;
        }
        if ((await there(bot.cwd, item.as)) && !(await isCopyOf(bot, item.as, origin))) {
          fail("taken");
          continue;
        }
        try {
          await guardBotFolders(bot.cwd, item.as);
          // For the `skills` tool and for people; Kinbot reads its own record. No path of the owner's is in it.
          const entry = { source: "local", sourceType: "local", computedHash: item.hash };
          const placed = await placer.place(dir, bot.cwd, item.as, entry);
          for (const folder of placed.folders)
            if ((await folderHash(path.join(bot.cwd, ...folder.split("/")))) !== item.hash)
              throw new Error("not placed");
          await storeRecords.remove(bot.slug, item.as);
          await records.set(bot.slug, {
            name: item.as,
            origin,
            hash: item.hash,
            copiedAt: new Date(now()).toISOString(),
          });
          outcome.copied.push({ hash: item.hash, name: item.as });
        } catch (error) {
          console.warn(`skills from the computer: ${bot.slug}: ${(error as Error).message}`);
          fail("folder");
        }
      }
      if (outcome.copied.length) await told(bot.slug).catch(() => {});
      return outcome;
    },

    /** What one that was set aside can run, for the yes it needs; null when it isn't there any more. */
    async powers(hash: string): Promise<ComputerRuns | null> {
      if (!HASH.test(hash) || (await folderHash(stagedAt(hash))) !== hash) return null;
      return runsOf(hash, await listFiles(stagedAt(hash)));
    },

    /** The bot's own skill of that name beside the one that was set aside. */
    async compare(hash: string, cwd: string, name: string): Promise<{ files: FileChange[]; notes: string[] }> {
      if (!HASH.test(hash) || !isSkillName(name)) throw failure("Not a skill.", 400, "skill");
      const theirs = path.join(cwd, ...SKILL_FOLDERS[0].split("/"), name);
      const files = await diffTrees(theirs, stagedAt(hash));
      return { files, notes: await changeNotes(theirs, stagedAt(hash), files) };
    },

    /** The bot's copies whose original is another one now, or isn't there any more. */
    async changes(slug: string): Promise<OriginalChange[]> {
      const out: OriginalChange[] = [];
      for (const { name, origin, hash, kept, copiedAt } of Object.values(await records.get(slug))) {
        const found = await byOrigin(origin);
        const current =
          found &&
          (await listFiles(found.dir)
            .then(() => folderHash(found.dir))
            .catch(() => null));
        if (current && (current === hash || current === kept)) continue;
        if (!current && kept === "gone") continue;
        out.push({ name, copiedAt, state: current ? "changed" : "gone" });
      }
      return out;
    },

    /** What changed in the original since it was copied, and what it takes to copy it again. */
    async changed(slug: string, name: string) {
      const record = (await records.get(slug))[name];
      const found = record && (await byOrigin(record.origin));
      if (!record || !found) throw failure("The original isn't there any more.", 404, "gone");
      const { hash, files } = await stage(found.dir).catch((error: unknown) => {
        throw failure("The original can't be read.", 409, problemOf(error));
      });
      const changes = await diffTrees(stagedAt(record.hash), stagedAt(hash));
      return {
        id: found.id,
        hash,
        copiedAt: record.copiedAt,
        files: changes,
        notes: await changeNotes(stagedAt(record.hash), stagedAt(hash), changes),
        runs: await runsOf(hash, files),
      };
    },

    /** "Keep the copy": this version of the original isn't told of again. */
    async keep(slug: string, name: string) {
      const record = (await records.get(slug))[name];
      if (!record) throw failure("That skill wasn't copied from this computer.", 404, "gone");
      const found = await byOrigin(record.origin);
      const current =
        found &&
        (await listFiles(found.dir)
          .then(() => folderHash(found.dir))
          .catch(() => null));
      await records.set(slug, { ...record, kept: current ?? "gone" });
    },

    /** Whether a copy is still what was copied. */
    async modified(cwd: string, record: CopyRecord) {
      return !(await sameThere(cwd, record.name, record.hash));
    },
  };
}
export type ComputerSkillsStore = ReturnType<typeof createComputerSkills>;
