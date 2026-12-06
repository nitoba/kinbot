// fork: "Make a bot from a project" (delivery 8, frame "07 · Modal · Adopt project"): what the project step says about
// each project's threads and what the main conversation can be. The threads a bot could keep are Threebot's
// (`mainThreadChoices`); here they are counted, named and turned into the choice the person makes.
import { mainThreadChoices } from "../adopt";
import type { AdoptableProject, ThreadShell } from "../types";

/** What the person picks for the bot's main conversation: its newest thread, a fresh one, or a thread of their own. */
export type MainChoice = { kind: "latest" } | { kind: "new" } | { kind: "thread"; id: string };

/** How many threads a project has: all of its unarchived ones, as T3 lists them. */
export function projectThreadCount(threads: ThreadShell[], projectId: string): number {
  return threads.filter((thread) => thread.projectId === projectId && !thread.archivedAt).length;
}

export function threadCountLabel(count: number): string {
  return count === 0 ? "no threads" : count === 1 ? "1 thread" : `${count} threads`;
}

/** The threads the project could give the bot as its main conversation, newest first. */
export function keepable(threads: ThreadShell[], project: AdoptableProject): ThreadShell[] {
  return mainThreadChoices(threads, project.id, project.workspaceRoot);
}

/** A project with a thread to keep opens on keeping it; one without starts fresh. */
export function defaultChoice(keep: ThreadShell[]): MainChoice {
  return keep.length > 0 ? { kind: "latest" } : { kind: "new" };
}

/**
 * The thread id the gateway is told: null starts a new conversation. A thread the person chose to keep that is gone
 * since is undefined: it must not quietly become a new conversation, so the dialog asks for another choice.
 */
export function choiceThreadId(choice: MainChoice, keep: ThreadShell[]): string | null | undefined {
  if (choice.kind === "new") return null;
  if (choice.kind === "latest") return keep[0]?.id;
  return keep.find((thread) => thread.id === choice.id)?.id;
}

export const GONE_THREAD = "The thread you chose to keep is gone. Pick the main conversation again.";

/** The line under "Keep the latest thread": which one that is, and how many there are to choose from. */
export function latestDetail(keep: ThreadShell[], total: number): string {
  const latest = keep[0];
  if (!latest) return "";
  const title = `“${latest.title || "Untitled thread"}”`;
  return total > 1 ? `${title} · the latest of ${total} threads` : title;
}

/** The home folder shown as ~, when the path is under it. */
export function shortPath(path: string, home?: string): string {
  const base = home?.replace(/\/+$/, "");
  return base && path.startsWith(`${base}/`) ? `~${path.slice(base.length)}` : path;
}
