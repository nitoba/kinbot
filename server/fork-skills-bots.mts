// fork (#120): what the store does to a bot's own folders: reading what it has (the `skills-lock.json` the `skills` package
// keeps, and the folders themselves), checking the folders are real ones before anything is written into them, and the
// install jobs that stream their five steps. A skill goes into the bot's `.claude/skills` and `.agents/skills`, never into the
// owner's `~/.claude` or `~/.agents`.
import { randomUUID } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import { folderInside } from "./fork-safe-write.mts";
import { SKILL_FOLDERS } from "./fork-skills-source.mts";
import { inProcessPlacer, type SkillsPlacer } from "./fork-skills-placer.mts";
import type { SkillRecords } from "./fork-skills-records.mts";
import { folderHash, readTree } from "./fork-skills-tree.mts";

/** `owner/repo` from what a lock calls the source: that already, or a git URL's last two parts (`https://github.com/o/r.git`). */
export function repoOfSource(source: string): string {
  const parts = source
    .replace(/\.git$/, "")
    .split("/")
    .filter(Boolean);
  return parts.length > 2 ? parts.slice(-2).join("/") : source;
}

export type LockEntry = {
  source: string;
  commit: string | null;
  computedHash: string | null;
  skillPath: string | null;
};

/** The bot's `skills-lock.json`, entries by skill name; an unreadable or missing file is no entries. */
export async function readLock(cwd: string): Promise<Record<string, LockEntry>> {
  const file = path.join(cwd, "skills-lock.json");
  try {
    if (!(await lstat(file)).isFile()) return {};
    const parsed = JSON.parse(await readFile(file, "utf8")) as { skills?: Record<string, Record<string, unknown>> };
    const out: Record<string, LockEntry> = {};
    for (const [name, entry] of Object.entries(parsed.skills ?? {})) {
      if (!entry || typeof entry !== "object") continue;
      out[name] = {
        source: typeof entry.source === "string" ? repoOfSource(entry.source) : "",
        commit: typeof entry.commit === "string" ? entry.commit : null,
        computedHash: typeof entry.computedHash === "string" ? entry.computedHash : null,
        skillPath: typeof entry.skillPath === "string" ? entry.skillPath : null,
      };
    }
    return out;
  } catch {
    return {};
  }
}

const refuse = (message: string) => Object.assign(new Error(message), { status: 409, code: "unsafe-folder" });

/**
 * A bot can put a link where a folder should be, and the gateway writes as the user. So before the `skills` package writes
 * into a bot, its skills folders (where they exist) are checked to be real folders, the lock and the skill's own folders
 * are not links, and a link anywhere on the way refuses the whole add. Nothing is made here.
 */
export async function guardBotFolders(cwd: string, skill: string): Promise<void> {
  for (const folder of SKILL_FOLDERS) await folderInside(cwd, path.join(cwd, ...folder.split("/")));
  const lock = await lstat(path.join(cwd, "skills-lock.json")).catch(() => null);
  if (lock && !lock.isFile()) throw refuse("This bot's skills-lock.json isn't a plain file, so nothing was written.");
  for (const folder of SKILL_FOLDERS) {
    const existing = await lstat(path.join(cwd, ...folder.split("/"), skill)).catch(() => null);
    if (existing && !existing.isDirectory())
      throw refuse("A link is where this skill's folder should be, so nothing was written.");
  }
}

export type StepName = "fetched" | "checked" | "copying" | "recording" | "telling";
export type StepState = "waiting" | "active" | "done" | "failed";
export const STEPS: StepName[] = ["fetched", "checked", "copying", "recording", "telling"];

export type BotOutcome = {
  slug: string;
  state: "waiting" | "active" | "added" | "failed" | "skipped";
  /** Plain words, only when it didn't work or was skipped. */
  message: string | null;
  folders: string[];
};

export type Job = {
  id: string;
  repo: string;
  skill: string;
  sha: string;
  status: "running" | "done" | "failed" | "cancelled";
  steps: Record<StepName, StepState>;
  bots: BotOutcome[];
  startedAt: number;
  error: string | null;
  files: number | null;
};

const SAFE = /^[a-z0-9][a-z0-9._-]*$/;

/** The step the work is on now, 1 to 5, for "3 of 5". */
export const stepAt = (job: Pick<Job, "steps">) =>
  Math.min(5, STEPS.findIndex((name) => job.steps[name] !== "done") + 1 || 5);

/** `work`, or a rejection as soon as the job is cancelled (the fetch it waits on is shared, and finishes on its own). */
const unlessCancelled = <T,>(work: Promise<T>, signal: AbortSignal): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(Object.assign(new Error("Cancelled."), { code: "CANCELLED" }));
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
  });

export function createSkillsJobs({
  review,
  placer = inProcessPlacer,
  now = Date.now,
  /** Tells T3 to look at the bot's folder again so the next message can use the skill; failing is not failing to install. */
  tellT3 = async () => {},
  /** What Kinbot recorded for each bot (kept where a bot can't write). */
  records,
}: {
  /** The copy of the skill the store showed at that commit, checked against its hash (`SkillsStore.reviewed`). */
  review: (
    repo: string,
    skill: string,
    sha: string,
  ) => Promise<{ dir: string; computedHash: string; entry: Record<string, unknown> }>;
  /** Copies into a bot and removes from it, inside the bot's sandbox when bots are isolated (`fork-skills-placer.mts`). */
  placer?: SkillsPlacer;
  now?: () => number;
  tellT3?: (slug: string) => Promise<void>;
  records: SkillRecords;
}) {
  const jobs = new Map<string, { job: Job; controller: AbortController }>();

  function trim() {
    for (const [id, { job }] of jobs)
      if (job.status !== "running" && now() - job.startedAt > 30 * 60_000) jobs.delete(id);
  }

  function start({
    repo,
    skill,
    sha,
    bots,
    skipped = [],
  }: {
    repo: string;
    skill: string;
    sha: string;
    bots: { slug: string; cwd: string }[];
    skipped?: { slug: string; message: string }[];
  }): Job {
    trim();
    if (!SAFE.test(skill))
      throw Object.assign(new Error("That skill's name isn't one Kinbot can use."), { status: 400 });
    const job: Job = {
      id: randomUUID(),
      repo,
      skill,
      sha,
      status: "running",
      steps: { fetched: "active", checked: "waiting", copying: "waiting", recording: "waiting", telling: "waiting" },
      bots: [
        ...bots.map((bot): BotOutcome => ({ slug: bot.slug, state: "waiting", message: null, folders: [] })),
        ...skipped.map((bot): BotOutcome => ({ slug: bot.slug, state: "skipped", message: bot.message, folders: [] })),
      ],
      startedAt: now(),
      error: null,
      files: null,
    };
    const controller = new AbortController();
    jobs.set(job.id, { job, controller });
    void run(job, bots, controller);
    return job;
  }

  const mark = (job: Job, name: StepName, state: StepState) => {
    job.steps[name] = state;
  };

  async function run(job: Job, bots: { slug: string; cwd: string }[], controller: AbortController) {
    const outcome = (slug?: string) => job.bots.find((bot) => bot.slug === slug);
    try {
      for (const bot of bots) await guardBotFolders(bot.cwd, job.skill);
      // Fetched and checked: the copy the person was shown (its page, its permissions), its hash what the package recorded.
      // There is no second clone: what lands in the bot is exactly what was reviewed.
      const reviewed = await unlessCancelled(review(job.repo, job.skill, job.sha), controller.signal);
      job.files = (await readTree(reviewed.dir)).files.length;
      mark(job, "fetched", "done");
      mark(job, "checked", "done");
      mark(job, "copying", "active");
      for (const { slug, cwd } of bots) {
        const bot = outcome(slug);
        if (!bot) continue;
        bot.state = "active";
        try {
          controller.signal.throwIfAborted();
          const placed = await placer.place(reviewed.dir, cwd, job.skill, reviewed.entry, controller.signal);
          // Checked before it is recorded: each folder the copy says it wrote holds the reviewed skill, byte for byte.
          for (const folder of placed.folders)
            if ((await folderHash(path.join(cwd, ...folder.split("/")))) !== reviewed.computedHash)
              throw Object.assign(new Error("The skill didn't land in this bot's folder, so it wasn't recorded."), {
                code: "not-placed",
              });
          // Recording: Kinbot's own record, where a bot can't write, is what says this came from the store, from where and at which commit.
          mark(job, "recording", "active");
          await records.set(slug, {
            name: job.skill,
            source: job.repo,
            commit: job.sha,
            computedHash: reviewed.computedHash,
            installedAt: new Date(now()).toISOString(),
          });
          bot.state = "added";
          bot.folders = placed.folders;
        } catch (error) {
          if (controller.signal.aborted) throw error;
          bot.state = "failed";
          bot.message = plainFailure((error as Error).message, (error as { code?: string }).code);
        }
      }
      mark(job, "copying", "done");
      mark(job, "recording", "active");
      mark(job, "recording", "done");
      mark(job, "telling", "active");
      await Promise.allSettled(job.bots.filter((bot) => bot.state === "added").map((bot) => tellT3(bot.slug)));
      mark(job, "telling", "done");
      job.status = job.bots.some((bot) => bot.state === "added") ? "done" : "failed";
      if (job.status === "failed") job.error = job.bots.find((bot) => bot.message)?.message ?? "Nothing was added.";
    } catch (error) {
      const { code, message } = error as { code?: string; message?: string };
      const active = STEPS.find((name) => job.steps[name] === "active") ?? "fetched";
      mark(job, active, "failed");
      for (const bot of job.bots) if (bot.state === "waiting" || bot.state === "active") bot.state = "failed";
      if (code === "CANCELLED" || controller.signal.aborted) {
        job.status = "cancelled";
        job.error = "Cancelled. Nothing was added.";
        for (const bot of job.bots) if (bot.state === "failed") bot.message = "Cancelled.";
      } else {
        job.status = "failed";
        job.error = plainFailure(message, code);
        for (const bot of job.bots) if (bot.state === "failed") bot.message = job.error;
      }
    }
  }

  return {
    start,
    get: (id: string) => jobs.get(id)?.job ?? null,
    cancel(id: string): boolean {
      const entry = jobs.get(id);
      if (!entry || entry.job.status !== "running") return false;
      entry.controller.abort(Object.assign(new Error("Cancelled."), { name: "AbortError" }));
      return true;
    },
  };
}

/** The reasons a skill can fail to land, in words a person can act on; what the package said stays out of sight. */
export function plainFailure(message: string | undefined, code?: string): string {
  const text = `${code ?? ""} ${message ?? ""}`;
  // A link in the bot's own folders (the gateway's check, before the package writes) is not a link inside the skill.
  if (/unsafe-folder|EUNSAFEPATH|isn't a plain file|link is where|is a link or not a folder/i.test(text))
    return "A link is in the way in this bot's folder, so nothing was written.";
  if (/SYMLINK|symlink|link/i.test(text))
    return "The skill has a link to a file outside itself, so it wasn't copied. Nothing was written.";
  if (/DUPLICATE/i.test(text))
    return "Two folders in this repository claim the same skill name, so Kinbot didn't guess. Nothing was written.";
  if (/NO_MATCHING|NO_VALID/i.test(text)) return "That skill isn't in this repository (any more). Nothing was written.";
  if (/GIT_AUTH|CLONE_FAILED|SOURCE_FETCH|SAML/i.test(text))
    return "GitHub didn't give the skill: the repository may be private, gone, or the connection dropped. Nothing was written.";
  if (/TIMEOUT/i.test(text)) return "GitHub took too long to answer. Nothing was written. Try again.";
  if (/HASH_MISMATCH/.test(text))
    return "The copy Kinbot showed you changed since, so nothing was written. Open the skill again.";
  if (/COMMIT_MISMATCH/.test(text))
    return "GitHub gave a different version than the one you looked at, so nothing was written.";
  if (/LOCK/i.test(text)) return "The skill was copied, but its record couldn't be written.";
  return message?.trim() || "It couldn't be added. Nothing was written.";
}
