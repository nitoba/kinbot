// The Routines page of somebody whose role manages routines: the gateway's list (`/api/organizations/<org>/routines`,
// server/role-routines.mts) in the shape the owner's page draws, and what each button asks. Nothing here talks to T3; the ids of a
// project and of a conversation are stand-ins, only to say which bot a routine is of and that it answers in a room.
import { useEffect, useMemo } from "react";
import { create } from "zustand";
import type { RoleBot, RoleRoutine, RoleRoutinesView, RoleRunAnswers } from "../../../../../shared/role-routines.mts";
import type { Bot, ScheduledTask } from "../../types.ts";
import { displayTimezone } from "../../routines.ts";
import { parseHealth } from "../routineHealth.ts";
import { useRoutineHealth } from "../routineHealthStore.ts";
import { routineViews, routineZone, zoneNote } from "../routines.ts";
import { scheduleOf, type RoutineDraft } from "../routineDraft.ts";
import { useMembership } from "./personStore.ts";
import { orgInView, roleRequest } from "./roleRequest.ts";

type Store = {
  /** The organization `view` is of: another's is never shown while this one's is on its way. */
  org: string | null;
  view: RoleRoutinesView | null;
  failed: boolean;
};
export const useRoleRoutineStore = create<Store>(() => ({ org: null, view: null, failed: false }));

const projectOf = (slug: string) => `role:${slug}`;
/** A bot as the page draws it: its face and name, and nothing of where it works. */
export const botOfRole = (bot: RoleBot): Bot => ({
  slug: bot.slug,
  name: bot.name,
  label: "",
  shape: bot.shape ?? "sphere",
  color: bot.color ?? "teal",
  ...(bot.material ? { material: bot.material as Bot["material"] } : {}),
  avatarImage: bot.avatarImage,
  workspaceRoot: "",
  section: null,
  pinned: false,
  hidden: false,
  primary: false,
  notifications: true,
  projectId: projectOf(bot.slug),
  mainThreadId: null,
  createdAt: "",
});
export const taskOfRole = (one: RoleRoutine): ScheduledTask => ({
  id: one.id,
  title: one.title,
  prompt: one.prompt,
  enabled: one.enabled,
  schedule: one.schedule,
  projectId: projectOf(one.bot),
  threadId: one.room ? `room:${one.room.id}` : null,
  threadMode: one.room ? "continue" : "new_thread",
  nextRunAt: one.nextRunAt,
  lastRunAt: one.lastRunAt,
  lastRunStatus: one.lastRunStatus,
  runCount: one.runCount,
});

let reading: Promise<void> | null = null;
export function loadRoleRoutines(): Promise<void> {
  reading ??= (async () => {
    const org = orgInView();
    try {
      const view = await roleRequest<RoleRoutinesView>("/routines");
      if (orgInView() !== org) return; // another organization was opened meanwhile
      useRoutineHealth.setState({ tasks: parseHealth(view.health), loaded: true });
      useRoleRoutineStore.setState({ org, view, failed: false });
    } catch {
      if (orgInView() === org) useRoleRoutineStore.setState((was) => ({ ...was, failed: true }));
    }
  })().finally(() => {
    reading = null;
  });
  return reading;
}

const at = (id: string, action = "") => `/routines/${id}${action}`;
const send = (method: string, body: unknown = {}): RequestInit => ({ method, body: JSON.stringify(body) });
/** What the gateway saved goes in the list at once; the rest is read again. */
function received(routine: RoleRoutine): ScheduledTask {
  useRoleRoutineStore.setState((was) =>
    was.view
      ? {
          view: {
            ...was.view,
            routines: was.view.routines.some((one) => one.id === routine.id)
              ? was.view.routines.map((one) => (one.id === routine.id ? routine : one))
              : [...was.view.routines, routine],
          },
        }
      : was,
  );
  void loadRoleRoutines();
  return taskOfRole(routine);
}
type Saved = { routine: RoleRoutine };

/** One Save. Of a routine there is, only what changed: its words sent back unchanged would make it this person's. */
export async function saveRoleRoutine(draft: RoutineDraft, task: ScheduledTask | null, now: number) {
  const schedule = scheduleOf(draft, now);
  if (!task)
    return received(
      (
        await roleRequest<Saved>(
          "/routines",
          send("POST", { bot: draft.botSlug, title: draft.title, prompt: draft.prompt, schedule }),
        )
      ).routine,
    );
  const patch = {
    ...(draft.title.trim() === task.title ? {} : { title: draft.title }),
    ...(draft.prompt.trim() === task.prompt ? {} : { prompt: draft.prompt }),
    ...(JSON.stringify(schedule) === JSON.stringify(task.schedule) ? {} : { schedule }),
  };
  return received((await roleRequest<Saved>(at(task.id), send("PATCH", patch))).routine);
}
export const enableRoleRoutine = async (id: string, enabled: boolean) =>
  received((await roleRequest<Saved>(at(id), send("PATCH", { enabled }))).routine);
export const runRoleRoutine = async (id: string) =>
  received((await roleRequest<Saved>(at(id, "/run"), send("POST"))).routine);
export async function deleteRoleRoutine(id: string) {
  await roleRequest(at(id), { method: "DELETE" });
  useRoleRoutineStore.setState((was) =>
    was.view ? { view: { ...was.view, routines: was.view.routines.filter((one) => one.id !== id) } } : was,
  );
}
export const roleRoutineHistory = (id: string, signal: AbortSignal) =>
  roleRequest<Record<string, unknown> & { answers?: RoleRunAnswers }>(at(id, "/history"), { signal });

/** One routine as the gateway said it, for what the owner's page has no word for. */
export const useRoleRoutine = (id: string | undefined): RoleRoutine | null =>
  useRoleRoutineStore((state) => state.view?.routines.find((one) => one.id === id) ?? null);

const POLL_MS = 15_000;
/** The page's data, kept fresh while it is open. */
export function useRoleRoutines(now: number) {
  const { org, view: read, failed } = useRoleRoutineStore();
  const here = orgInView();
  const view = org === here ? read : null;
  // A change of the role is a change of the list.
  const permissions = JSON.stringify(useMembership()?.permissions);
  useEffect(() => {
    if (!here || !permissions) return;
    void loadRoleRoutines();
    const refresh = () => document.visibilityState === "visible" && void loadRoleRoutines();
    const timer = setInterval(refresh, POLL_MS);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [here, permissions]);
  const own = displayTimezone("");
  const zone = routineZone(view?.zone, own);
  const note = zoneNote(zone, own, now);
  const bots = useMemo(() => (view?.bots ?? []).map(botOfRole), [view]);
  const views = useMemo(() => {
    if (!view) return [];
    const faces = new Map([...view.faces, ...view.bots].map((bot) => [bot.slug, botOfRole(bot)]));
    return routineViews({
      tasks: view.routines.map(taskOfRole),
      bots: [...faces.values()],
      records: {},
      rows: [],
      runThreads: {},
      now,
      zone,
      authors: Object.fromEntries(view.routines.flatMap((one) => (one.author ? [[one.id, one.author]] : []))),
    }).views;
  }, [view, now, zone]);
  return { views, bots, zone, zoneNote: note, hidden: view?.hidden ?? 0, loaded: view !== null, failed };
}
