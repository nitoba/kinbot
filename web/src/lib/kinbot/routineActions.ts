// What the Routines editor does to T3 (delivery 7). Each call is one of the routine actions the app already
// has (`lib/routines.ts`, the alert record in the store); this file only orders them for one Save. Nothing here
// invents a server field: a save is T3's `scheduledTasks.upsert`, Run now is `runNow`, the switch is `setEnabled`.
import { updateRoutineAlerts } from "../../store";
import { effectiveAlerts, routinePlace, type RoutineRecord } from "../routineAlerts";
import { uuid } from "../t3";
import type { Bot, ScheduledTask } from "../types";
import { forgetRoutineModel, pinRoutineModel } from "./routineModels";
import {
  changeRoutineEnabled,
  parseSchedule,
  removeRoutine,
  routineInput,
  saveRoutine,
  setRoutineModel,
  testRoutine,
} from "../routines";
import { draftErrors, sameModel, scheduleOf, triggerOf, type RoutineDraft } from "./routineDraft";
import { clearTrigger, runTriggered, saveTrigger, useRoutineTriggers } from "./routineTriggers";
import { t } from "../i18n.ts";
import { inPersonMode } from "./people/mode.ts";
import { deleteRoleRoutine, enableRoleRoutine, runRoleRoutine, saveRoleRoutine } from "./people/roleRoutines.ts";

/** What the "When it finishes" switch holds for a routine: its saved choice, else the default for where it runs. */
export function finishedAlert(
  task: Pick<ScheduledTask, "id" | "threadId" | "threadMode"> | null,
  bot: Bot,
  records: Record<string, RoutineRecord>,
) {
  const place = routinePlace(task ?? { threadId: bot.mainThreadId ?? null, threadMode: "continue" }, bot);
  return effectiveAlerts(task ? records[task.id] : undefined, place).finished;
}

/**
 * One Save: the routine itself, then the model it runs on, then the alert. A new routine starts in the bot's chat and
 * runs, since asking to create it is asking for it to run; changing the model of one that shares the chat is not done
 * here (that moves it to a conversation of its own, which the bot's Details asks about).
 * (#71) A new routine given a model other than the chat's is made paused, moved to a conversation of its own on that
 * model, and only then switched on: T3 runs a routine bound to a thread on the thread's model, so a run must never
 * start before the routine has its own. Whatever model it ends with is kept as the routine's own (the gateway's pin).
 */
export async function saveDraft({
  draft,
  task,
  bot,
  base,
  now,
}: {
  draft: RoutineDraft;
  task: ScheduledTask | null;
  bot: Bot;
  base: Pick<RoutineDraft, "model" | "notifyFinished">;
  now: number;
}): Promise<ScheduledTask & { alertUnsaved?: true }> {
  const problem = Object.values(draftErrors(draft, now))[0];
  if (problem) throw new Error(problem);
  if (inPersonMode()) return saveRoleRoutine(draft, task, now);
  const schedule = scheduleOf(draft, now);
  if (!schedule) throw new Error(t("ra.checkSchedule"));
  const input = routineInput({
    ...(task ? { task } : {}),
    bot,
    title: draft.title,
    prompt: draft.prompt,
    schedule: parseSchedule(schedule, !!task), // an existing routine keeps a stored interval under a minute
    commandId: uuid(),
  });
  const trigger = triggerOf(draft);
  const choice = trigger && { bot: bot.slug, trigger, answer: draft.answer };
  // The gateway checks what is watched, writes it down and makes the routine one it starts, all or nothing: refused, the routine
  // keeps the time it had. Only then the rest of the form.
  const bound = task && choice ? await saveTrigger(task.id, choice) : null;
  // Not Kinbot's to start any more: before T3 hears of the new time, or a silence could still start it.
  const watched = task && !trigger ? useRoutineTriggers.getState().views[task.id] : undefined;
  if (task && !trigger) await clearTrigger(task.id);
  // An omitted mode keeps the stored one in T3; saying it keeps a save from reading as a change of destination.
  const ownModel = !task && !!draft.model && !sameModel(draft.model, base.model);
  const moved = bound !== null && bound !== task?.threadId;
  let saved = await saveRoutine({
    ...input,
    ...(moved ? { threadId: bound } : {}),
    ...(task
      ? moved
        ? { threadMode: "continue" as const }
        : task.threadMode
          ? { threadMode: task.threadMode }
          : {}
      : { enabled: !ownModel }),
  }).catch(async (error: unknown) => {
    // T3 didn't take the new time: it goes on watching what it watched.
    if (task && watched)
      await saveTrigger(task.id, { bot: bot.slug, trigger: watched.trigger, answer: watched.answer }).catch(() => {});
    throw error;
  });
  if (!task && choice) {
    try {
      await saveTrigger(saved.id, choice);
    } catch (error) {
      await removeRoutine(saved).catch(() => {});
      throw error;
    }
  }
  if (task && draft.model && !sameModel(draft.model, base.model) && routinePlace(saved, bot) !== "chat") {
    saved = (await setRoutineModel(saved, bot, draft.model)) ?? saved;
  } else if (ownModel && draft.model) {
    try {
      saved = (await setRoutineModel(saved, bot, draft.model)) ?? saved;
    } catch (error) {
      // It was made paused and never ran: take it back, so the retry the form offers doesn't leave a second one behind.
      await removeRoutine(saved).catch(() => {});
      throw error;
    }
    saved = await changeRoutineEnabled(saved, true);
  } else if (!task) {
    await pinRoutineModel(saved.id, saved.modelSelection);
  }
  // A new routine has no alert record yet: it gets the form's choice, which may be a deleted routine's held "off".
  if (!task || draft.notifyFinished !== base.notifyFinished) {
    try {
      await updateRoutineAlerts(saved.id, { alerts: { finished: draft.notifyFinished } });
    } catch (error) {
      // A routine just created exists: failing here would offer a retry that creates it twice.
      if (task) throw error;
      return { ...saved, alertUnsaved: true };
    }
  }
  return saved;
}

/** Run now. A routine another program calls has no button for this; one Kinbot starts is started by Kinbot. */
export const runNow = async (task: ScheduledTask) => {
  if (inPersonMode()) return void (await runRoleRoutine(task.id));
  if (useRoutineTriggers.getState().views[task.id] && task.schedule.type === "webhook") await runTriggered(task.id);
  else await testRoutine(task);
};
/** Whether "Run now" can start it. */
export const canRun = (task: Pick<ScheduledTask, "id" | "schedule">, views: Readonly<Record<string, unknown>>) =>
  task.schedule.type !== "webhook" || task.id in views;
/** The switch: pause or resume. A paused routine keeps its schedule and runs again when resumed. */
export const setPaused = (task: ScheduledTask, paused: boolean): Promise<ScheduledTask> =>
  inPersonMode() ? enableRoleRoutine(task.id, !paused) : changeRoutineEnabled(task, !paused);
export const deleteRoutine = async (task: ScheduledTask) => {
  if (inPersonMode()) return deleteRoleRoutine(task.id);
  await removeRoutine(task);
  void forgetRoutineModel(task.id);
};
