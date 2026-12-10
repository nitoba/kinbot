// (#67) The answer behind Details › Access. Where a bot may write and what it can't read are read off `isolationPlan` (the list the
// wrapper and Claude's sandbox are built from), so the screen can't say something the sandbox doesn't do. Nothing here is a hand-written
// list of paths.
import path from "node:path";
import { HIDDEN_LABEL, type AccessFolder, type AccessView, type IsolationState } from "../shared/access-view.mts";
import type { IsolationPlan } from "./isolation.mts";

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
 * The folders a bot's session reaches while isolation is on: its own (a project's folder for a bot made from one), writable; `.botapp`
 * (the one folder in the bots' folder that isn't a bot's: what the gateway trusts and every bot shares), read-only (#169 review: a
 * bot that wrote its `adopted.json` or `settings.json` made bots, or gave every bot Full access); and T3's attachments, writable. A
 * helper bot isn't made by writing a folder: the gateway makes it (`bot_create`).
 */
export function writableFolders(
  plan: IsolationPlan,
  bot: { workspaceRoot: string; adopted?: boolean },
): AccessFolder[] {
  const folders: AccessFolder[] = [{ path: bot.workspaceRoot, mode: "write", kind: bot.adopted ? "project" : "bot" }];
  folders.push({ path: plan.appDir, mode: "read", kind: "shared" });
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
  containers = false,
}: {
  plan: IsolationPlan;
  /** `uncovered`: the provider instance it runs on, when the wrapper isn't around it (#163). */
  bot: { slug: string; workspaceRoot: string; adopted?: boolean; uncovered?: string | null };
  isolation: IsolationFacts;
  platform: string;
  vault: { logins: number; tokens: number };
  executor: boolean;
  /** (#168) The owner lets this bot use Podman and Docker. */
  containers?: boolean;
}): AccessView {
  const provider = isolationState(isolation) === "on" && bot.uncovered ? bot.uncovered : undefined;
  const state = provider ? "unavailable" : isolationState(isolation);
  const shown = (file: string) => homeRelative(file, plan.home);
  const own = state === "on";
  // Off or unavailable: the bot is the person, so it reaches what they do; its own folder is where it works, not where it stops.
  const folders = (
    own
      ? writableFolders(plan, bot)
      : [{ path: bot.workspaceRoot, mode: "write", kind: bot.adopted ? "project" : "bot" } as AccessFolder]
  ).map((folder) => ({ ...folder, path: shown(folder.path) }));
  const locked = [...new Set([...plan.readOnlyDirs, ...plan.readOnlyFiles, ...plan.toolLockedFiles])];
  // A bot made from a project works in the project's folder, not in the bots' one: the wrapper can't tell its session from yours there,
  // so it doesn't empty the bots' folder for it, and the tab doesn't say it does.
  const hidden = own
    ? plan.hiddenGroups
        .filter((group) => !(bot.adopted && group.botFolderOnly))
        .filter((group) => !(containers && group.id === "containers"))
        .map((group) => ({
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
      ...(provider ? { provider: provider === "codex" ? "Codex" : provider } : {}),
    },
    reach: own ? "own-folders" : "as-you",
    folders,
    locked: own ? { count: locked.length, paths: locked.map(shown) } : { count: 0, paths: [] },
    hidden,
    containers: own ? (containers ? "allowed" : "hidden") : null,
    // What the relay and the gateway enforce: not in a project's sessions, which are the owner's too, nor while T3 isn't known to
    // launch the sandbox (`t3-tools-rules.mts`).
    conversations: own && isolation.active === true && !bot.adopted ? "own" : "all",
    network: { mode: "open" },
    vault,
    executor,
  };
}
