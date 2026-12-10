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
  type RoutineTask,
} from "../routines";
import { draftErrors, sameModel, scheduleOf, type RoutineDraft } from "./routineDraft";
import { t } from "../i18n.ts";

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
}): Promise<RoutineTask & { alertUnsaved?: true }> {
  const problem = Object.values(draftErrors(draft, now))[0];
  if (problem) throw new Error(problem);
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
  // An omitted mode keeps the stored one in T3; saying it keeps a save from reading as a change of destination.
  const ownModel = !task && !!draft.model && !sameModel(draft.model, base.model);
  let saved = await saveRoutine({
    ...input,
    ...(task ? (task.threadMode ? { threadMode: task.threadMode } : {}) : { enabled: !ownModel }),
  });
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

/** Run now. A webhook routine runs when its sender calls it, so it has no button for this. */
export const runNow = (task: ScheduledTask) => testRoutine(task);
/** The switch: pause or resume. A paused routine keeps its schedule and runs again when resumed. */
export const setPaused = (task: ScheduledTask, paused: boolean) => changeRoutineEnabled(task, !paused);
export const deleteRoutine = async (task: ScheduledTask) => {
  await removeRoutine(task);
  void forgetRoutineModel(task.id);
};
