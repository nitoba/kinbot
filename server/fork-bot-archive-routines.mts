// fork: a Bot's routines in its ZIP. Upstream's archive (bot-archive.mts) carries the Bot's instructions, memory and
// skills; its routines live in T3 (scheduled tasks), so they stay behind. This file turns T3's tasks into plain,
// portable ones and back, and nothing else touches T3 or the archive.
//
// What travels: title, prompt, when it runs, and where its runs post (the Bot's chat, a conversation of its own, or a new
// one each time). What never does: the model (the new Bot has its own), ids, run history, alerts, a webhook's private
// URL and signing secret (a webhook routine is left out and said so), and the memory-tidy routine (the Bot's own tidy
// setting makes it again). A routine from a ZIP runs a prompt nobody on this machine wrote, so it comes in **paused**:
// the person turns it on in Routines after reading it, the same way they read the Bot's instructions first.
import { randomUUID } from "node:crypto";
import { MEMORY_TIDY_TITLE } from "./memory-tidy.mts";
import type { Bot } from "./main-bot.mts";
import type { T3Client } from "./t3rpc.mts";

export const ROUTINES_FILE = "routines.json";
export const MAX_ARCHIVE_ROUTINES = 50;
const MAX_TITLE = 200;
const MAX_PROMPT = 20_000;
/** The shortest interval a routine made in the app can have; a shorter one in a ZIP is refused. */
export const MIN_INTERVAL_MS = 60_000;

export type ArchivedSchedule =
  | { type: "interval"; everyMs: number }
  | { type: "fixed_time"; timeOfDay: string; weekdays?: number[] }
  | { type: "once"; runAt: string };
export type ArchivedThreadMode = "continue" | "fresh_session" | "new_thread";
export type ArchivedRoutine = {
  title: string;
  prompt: string;
  schedule: ArchivedSchedule;
  threadMode: ArchivedThreadMode;
  /** The routine had a conversation of its own, not the Bot's chat: on import T3 starts one on its first run. */
  ownThread: boolean;
};

const bad = (message: string) => Object.assign(new Error(message), { status: 400 });
const object = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

/** One of the three schedules T3 can run without a webhook; null for anything else (a webhook included). */
export function archivedSchedule(value: unknown): ArchivedSchedule | null {
  const schedule = object(value);
  if (!schedule) return null;
  if (schedule.type === "interval")
    return Number.isSafeInteger(schedule.everyMs) && (schedule.everyMs as number) >= MIN_INTERVAL_MS
      ? { type: "interval", everyMs: schedule.everyMs as number }
      : null;
  if (schedule.type === "fixed_time") {
    if (typeof schedule.timeOfDay !== "string" || !/^([01]?\d|2[0-3]):[0-5]\d$/.test(schedule.timeOfDay)) return null;
    if (schedule.weekdays === undefined) return { type: "fixed_time", timeOfDay: schedule.timeOfDay };
    if (
      !Array.isArray(schedule.weekdays) ||
      schedule.weekdays.some((day) => !Number.isInteger(day) || day < 0 || day > 6)
    )
      return null;
    return {
      type: "fixed_time",
      timeOfDay: schedule.timeOfDay,
      weekdays: [...new Set(schedule.weekdays as number[])].toSorted((a, b) => a - b),
    };
  }
  if (schedule.type === "once")
    return typeof schedule.runAt === "string" &&
      /(Z|[+-]\d{2}:\d{2})$/.test(schedule.runAt) &&
      !Number.isNaN(Date.parse(schedule.runAt))
      ? { type: "once", runAt: schedule.runAt }
      : null;
  return null;
}

/**
 * The Bot's routines as T3 holds them, made portable. `skipped` says what stayed behind, in words for the report
 * (a webhook routine, one that can't be read, the ones past the limit).
 */
export function portableRoutines(
  tasks: readonly unknown[],
  bot: Pick<Bot, "projectId" | "mainThreadId">,
): { routines: ArchivedRoutine[]; skipped: string[] } {
  const routines: ArchivedRoutine[] = [];
  const skipped: string[] = [];
  for (const raw of tasks) {
    const task = object(raw);
    if (!task || !bot.projectId || task.projectId !== bot.projectId) continue;
    const title = typeof task.title === "string" ? task.title.trim().slice(0, MAX_TITLE) : "";
    if (task.title === MEMORY_TIDY_TITLE) continue;
    if (object(task.schedule)?.type === "webhook") {
      skipped.push(`Routine "${title || "untitled"}" (a webhook's private URL and signing secret stay here)`);
      continue;
    }
    const everyMs = object(task.schedule)?.type === "interval" ? object(task.schedule)?.everyMs : undefined;
    if (typeof everyMs === "number" && everyMs < MIN_INTERVAL_MS) {
      skipped.push(`Routine "${title || "untitled"}" (an interval under a minute doesn't travel)`);
      continue;
    }
    const schedule = archivedSchedule(task.schedule);
    const prompt = typeof task.prompt === "string" ? task.prompt : "";
    if (!title || !prompt.trim() || prompt.length > MAX_PROMPT || !schedule) {
      skipped.push(`Routine "${title || "untitled"}" (unsupported or too large)`);
      continue;
    }
    if (routines.length >= MAX_ARCHIVE_ROUTINES) {
      skipped.push(`Routine "${title}" (only ${MAX_ARCHIVE_ROUTINES} routines travel)`);
      continue;
    }
    const mode = task.threadMode;
    const threadMode: ArchivedThreadMode =
      mode === "new_thread" || mode === "continue" || mode === "fresh_session"
        ? mode
        : task.threadId === null
          ? "new_thread"
          : "continue";
    routines.push({
      title,
      prompt,
      schedule,
      threadMode,
      ownThread: typeof task.threadId === "string" && task.threadId !== bot.mainThreadId,
    });
  }
  return { routines, skipped };
}

/**
 * The routines `portableRoutines` takes from `tasks` for `bot`. A project Kinbot made holds only that Bot's routines. An
 * adopted Bot's project is the person's own, so the routines they made there stay behind: only the ones `ownerOf` (the
 * gateway's `routineOwner`) says are this Bot's travel, never an ambiguous one (#89).
 */
export async function exportedRoutines(
  tasks: readonly unknown[],
  bot: Pick<Bot, "slug" | "projectId" | "mainThreadId" | "adopted">,
  ownerOf: (task: {
    id?: string;
    projectId?: string | null;
    threadId?: string | null;
  }) => Promise<{ slug: string } | "ambiguous" | null>,
): Promise<{ routines: ArchivedRoutine[]; skipped: string[] }> {
  if (!bot.adopted) return portableRoutines(tasks, bot);
  const own: unknown[] = [];
  for (const raw of tasks) {
    const task = object(raw);
    if (!task || task.projectId !== bot.projectId) continue;
    const owner = await ownerOf({
      id: typeof task.id === "string" ? task.id : undefined,
      projectId: bot.projectId,
      threadId: typeof task.threadId === "string" ? task.threadId : null,
    });
    if (owner !== "ambiguous" && owner?.slug === bot.slug) own.push(raw);
  }
  return portableRoutines(own, bot);
}

/** What a ZIP's routines file says, checked field by field. A bad file is refused whole: it was not made by a Kinbot. */
export function parseArchivedRoutines(text: string): ArchivedRoutine[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw bad(`Invalid ${ROUTINES_FILE}.`);
  }
  const file = object(parsed);
  if (!file || file.version !== 1 || !Array.isArray(file.routines)) throw bad(`Unsupported ${ROUTINES_FILE}.`);
  if (file.routines.length > MAX_ARCHIVE_ROUTINES)
    throw bad(`A Bot archive carries at most ${MAX_ARCHIVE_ROUTINES} routines.`);
  return file.routines.map((raw, index) => {
    const routine = object(raw);
    const schedule = archivedSchedule(routine?.schedule);
    const title = typeof routine?.title === "string" ? routine.title.trim() : "";
    const prompt = typeof routine?.prompt === "string" ? routine.prompt : "";
    const mode = routine?.threadMode;
    if (!routine || !title || title.length > MAX_TITLE || !prompt.trim() || prompt.length > MAX_PROMPT || !schedule)
      throw bad(`Invalid routine ${index + 1} in ${ROUTINES_FILE}.`);
    if (mode !== "continue" && mode !== "fresh_session" && mode !== "new_thread")
      throw bad(`Invalid routine ${index + 1} in ${ROUTINES_FILE}.`);
    return { title, prompt, schedule, threadMode: mode, ownThread: routine.ownThread === true };
  });
}

/**
 * A routine with its secrets hidden by `redact`, or null when it no longer fits what an import accepts: hiding a 6 to 9
 * character value adds characters, so a prompt at the limit can end up over it. The export leaves such a routine out and
 * says so, rather than write a ZIP that its own import refuses whole.
 */
export function redactedRoutine(
  routine: ArchivedRoutine,
  redact: (text: string) => { text: string; redacted: boolean },
): { routine: ArchivedRoutine; redacted: boolean } | null {
  const title = redact(routine.title),
    prompt = redact(routine.prompt);
  const name = title.text.trim();
  if (!name || name.length > MAX_TITLE || !prompt.text.trim() || prompt.text.length > MAX_PROMPT) return null;
  return {
    routine: { ...routine, title: title.text, prompt: prompt.text },
    redacted: title.redacted || prompt.redacted,
  };
}

/** The file that goes in the ZIP. */
export const routinesFile = (routines: readonly ArchivedRoutine[]) => JSON.stringify({ version: 1, routines }, null, 2);

/**
 * Makes each routine on the new Bot's project, paused. A routine T3 refuses is named and the rest go on; the Bot itself
 * is never undone for a routine.
 */
export async function importRoutines({
  client,
  bot,
  routines,
  modelSelection,
  runtimeMode,
}: {
  client: Pick<T3Client, "call">;
  bot: Pick<Bot, "projectId" | "mainThreadId">;
  routines: readonly ArchivedRoutine[];
  modelSelection: unknown;
  runtimeMode: string;
}): Promise<{ imported: number; failed: string[] }> {
  const failed: string[] = [];
  let imported = 0;
  for (const routine of routines) {
    try {
      if (!bot.projectId || !modelSelection) throw new Error("the Bot has no project or model yet");
      const unbound = routine.threadMode === "new_thread" || routine.ownThread || !bot.mainThreadId;
      await client.call("scheduledTasks.upsert", {
        commandId: randomUUID(),
        title: routine.title,
        prompt: routine.prompt,
        enabled: false,
        schedule: routine.schedule,
        projectId: bot.projectId,
        threadId: unbound ? null : bot.mainThreadId,
        threadMode: routine.threadMode,
        workspaceStrategy: { type: "root" },
        modelSelection,
        runtimeMode,
        interactionMode: "default",
        createdBy: "user",
        creationSource: "web",
      });
      imported += 1;
    } catch (error) {
      failed.push(`${routine.title}: ${error instanceof Error ? error.message : "T3 refused it"}`);
    }
  }
  return { imported, failed };
}
