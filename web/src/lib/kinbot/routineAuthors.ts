// (custom roles) Whose each routine is when it isn't the server owner's: a person of an organization who had their bot make or change
// it, and why Kinbot paused it when they may no longer run it (`GET /api/routine-authors`, server/routine-authors.mts).
import { create } from "zustand";
import type { RoutineAuthorView } from "../../../../shared/routine-authors.mts";
import { apiRequest } from "../api.ts";

export type RoutineAuthorsView = Record<string, RoutineAuthorView>;
export const useRoutineAuthors = create<{ authors: RoutineAuthorsView }>(() => ({ authors: {} }));

const receive = (body: { tasks?: unknown } | null) => {
  const tasks = body?.tasks;
  if (tasks && typeof tasks === "object") useRoutineAuthors.setState({ authors: tasks as RoutineAuthorsView });
};
/** Read again. A gateway without the route leaves every routine the owner's, as before. */
export const loadRoutineAuthors = () =>
  apiRequest<{ tasks?: unknown }>("/api/routine-authors", { cache: "no-store" }).then(receive, () => {});

/** The routine is the server owner's from now on, and runs again if Kinbot had paused it. */
export async function takeOverRoutine(taskId: string) {
  receive(
    await apiRequest(`/api/routine-authors/${encodeURIComponent(taskId)}/take-over`, { method: "POST", body: "{}" }),
  );
}
