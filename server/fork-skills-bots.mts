// fork (#120): what the store does to a bot's own folders: reading what it has (the `skills-lock.json` the `skills` package
// keeps, and the folders themselves), checking the folders are real ones before anything is written into them, and the
// install jobs that stream their five steps. A skill goes into the bot's `.claude/skills` and `.agents/skills`, never into the
// owner's `~/.claude` or `~/.agents`.
import { randomUUID } from "node:crypto";
import { lstat, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { folderInside } from "./fork-safe-write.mts";
import { SKILL_FOLDERS } from "./fork-skills-source.mts";
import { placeSkill } from "./fork-skills-place.mts";
import type { SkillRecords } from "./fork-skills-records.mts";
import type { SkillsEvent, SkillsRunner } from "./fork-skills-runner.mts";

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

export function createSkillsJobs({
  runner,
  now = Date.now,
  /** Tells T3 to look at the bot's folder again so the next message can use the skill; failing is not failing to install. */
  tellT3 = async () => {},
  /** What Kinbot recorded for each bot (kept where a bot can't write), and where the package stages an add before the gateway copies it in. */
  records,
  stagingRoot,
}: {
  runner: SkillsRunner;
  now?: () => number;
  tellT3?: (slug: string) => Promise<void>;
  records: SkillRecords;
  stagingRoot: string;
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
    const byCwd = new Map(bots.map((bot) => [bot.slug, bot]));
    const outcome = (slug?: string) => job.bots.find((bot) => bot.slug === slug);
    const onEvent = (event: SkillsEvent) => {
      if (event.type !== "progress") return;
      if (event.step === "fetched" && event.commit) {
        mark(job, "fetched", "done");
        mark(job, "checked", "active");
      } else if (event.step === "checked") {
        mark(job, "checked", "done");
        mark(job, "copying", "active");
        const bot = outcome(event.slug);
        if (bot) bot.state = "active";
      } else if (event.step === "copied") {
        mark(job, "copying", "active");
      }
    };
    // The package installs into a folder of Kinbot's own, away from every bot; only then is the result copied into a bot.
    const staging = path.join(stagingRoot, job.id);
    try {
      for (const bot of bots) await guardBotFolders(bot.cwd, job.skill);
      const result = await runner.call<{
        results: { slug: string; ok: boolean; installed: string[]; failed: { code?: string; message: string }[] }[];
        commit: string;
      }>(
        {
          op: "install",
          repo: job.repo,
          sha: job.sha,
          skill: job.skill,
          bots: bots.map((bot) => ({ slug: bot.slug, cwd: path.join(staging, bot.slug) })),
        },
        { signal: controller.signal, onEvent, timeoutMs: 300_000 },
      );
      mark(job, "fetched", "done");
      mark(job, "checked", "done");
      mark(job, "recording", "waiting");
      for (const item of result.results) {
        const bot = outcome(item.slug);
        if (!bot) continue;
        if (!item.ok) {
          bot.state = "failed";
          bot.message = plainFailure(item.failed[0]?.message, item.failed[0]?.code);
          continue;
        }
        try {
          controller.signal.throwIfAborted();
          const mine = byCwd.get(item.slug)!;
          const placed = await placeSkill(path.join(staging, item.slug), mine.cwd, job.skill, controller.signal);
          const entry = placed.entry as { commit?: unknown; computedHash?: unknown } | null;
          if (!entry || entry.commit !== job.sha || typeof entry.computedHash !== "string") {
            bot.state = "failed";
            bot.message = "It was copied, but Kinbot couldn't record it, so it isn't counted as added.";
            continue;
          }
          // Recording: Kinbot's own record, where a bot can't write, is what says this came from the store, from where and at which commit.
          mark(job, "copying", "done");
          mark(job, "recording", "active");
          await records.set(item.slug, {
            name: job.skill,
            source: job.repo,
            commit: job.sha,
            computedHash: entry.computedHash,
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
    } finally {
      // Whatever the package left half done in staging goes, finished or cancelled.
      await rm(staging, { recursive: true, force: true }).catch(() => {});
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
  if (/COMMIT_MISMATCH/.test(text))
    return "GitHub gave a different version than the one you looked at, so nothing was written.";
  if (/LOCK/i.test(text)) return "The skill was copied, but its record couldn't be written.";
  return message?.trim() || "It couldn't be added. Nothing was written.";
}
