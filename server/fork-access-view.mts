// fork (#67): the answer behind Details › Access. Where a bot may write and what it can't read are read off `isolationPlan` (the list the
// wrapper and Claude's sandbox are built from), so the screen can't say something the sandbox doesn't do. Nothing here is a hand-written
// list of paths.
import path from "node:path";
import { HIDDEN_LABEL, type AccessFolder, type AccessView, type IsolationState } from "../shared/fork-access-view.mts";
import type { IsolationPlan } from "./fork-isolation.mts";

export type IsolationFacts = {
  supported: boolean;
  reason?: string;
  enabled: boolean;
  active: boolean | null;
  error: string | null;
};

/** `/home/me/x` as `~/x`: the person's own folder names, never a path that holds their user name. */
export function homeRelative(file: string, home: string): string {
  if (file === home) return "~";
  return file.startsWith(home + path.sep) ? `~${file.slice(home.length)}` : file;
}

export function isolationState(facts: IsolationFacts): IsolationState {
  if (!facts.supported) return "unavailable";
  return facts.enabled ? "on" : "off";
}

/**
 * The folders a bot's session may write while isolation is on: its own (a project's folder for a bot made from one), the bots' folder
 * (Claude's sandbox lets Bash write there, `allowWrite`: it is how bots make helpers, and a known gap, ISOLATION.md "Próximas fatias" 6),
 * and T3's attachments folder.
 */
export function writableFolders(
  plan: IsolationPlan,
  bot: { workspaceRoot: string; adopted?: boolean },
): AccessFolder[] {
  const folders: AccessFolder[] = [{ path: bot.workspaceRoot, mode: "write", kind: bot.adopted ? "project" : "bot" }];
  if (path.resolve(plan.botsRoot) !== path.resolve(bot.workspaceRoot))
    folders.push({ path: plan.botsRoot, mode: "write", kind: "bots" });
  for (const dir of plan.writableDirs) folders.push({ path: dir, mode: "write", kind: "attachments" });
  return folders;
}

export function buildAccessView({
  plan,
  bot,
  isolation,
  platform,
  vault,
  executor,
}: {
  plan: IsolationPlan;
  bot: { slug: string; workspaceRoot: string; adopted?: boolean };
  isolation: IsolationFacts;
  platform: string;
  vault: { logins: number; tokens: number };
  executor: boolean;
}): AccessView {
  const state = isolationState(isolation);
  const shown = (file: string) => homeRelative(file, plan.home);
  const own = state === "on";
  // Off or unavailable: the bot is the person, so it reaches what they do; its own folder is where it works, not where it stops.
  const folders = (
    own
      ? writableFolders(plan, bot)
      : [{ path: bot.workspaceRoot, mode: "write", kind: bot.adopted ? "project" : "bot" } as AccessFolder]
  ).map((folder) => ({ ...folder, path: shown(folder.path) }));
  const locked = [...new Set([...plan.readOnlyDirs, ...plan.readOnlyFiles, ...plan.toolLockedFiles])];
  const hidden = own
    ? plan.hiddenGroups.map((group) => ({
        id: group.id,
        label: HIDDEN_LABEL[group.id],
        count: group.paths.length,
        paths: group.paths.map(shown),
      }))
    : [];
  return {
    remote: false,
    slug: bot.slug,
    platform,
    isolation: {
      state,
      active: own ? isolation.active : null,
      reason: state === "unavailable" ? (isolation.reason ?? null) : null,
      error: isolation.error,
    },
    reach: own ? "own-folders" : "as-you",
    folders,
    locked: own ? { count: locked.length, paths: locked.map(shown) } : { count: 0, paths: [] },
    hidden,
    network: { mode: "open" },
    vault,
    executor,
  };
}
