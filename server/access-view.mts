// (#67) The answer behind Details › Access. Where a bot may write and what it can't read are read off `isolationPlan` (the list the
// wrapper and Claude's sandbox are built from), so the screen can't say something the sandbox doesn't do. Nothing here is a hand-written
// list of paths.
import { existsSync } from "node:fs";
import path from "node:path";
import { HIDDEN_LABEL, type AccessFolder, type AccessView, type IsolationState } from "../shared/access-view.mts";
import type { IsolationPlan } from "./isolation.mts";
import { macHiddenExtras } from "./isolation-macos.mts";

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
 * The folders a bot's session reaches while isolation is on: its own (a project's folder for a bot made from one), writable; of
 * `.botapp` (what the gateway trusts and every bot shares) the memory the bots share, read-only (#178; in a project's session too, #306);
 * and T3's attachments, read-only and only its own thread's (writable, and everyone's, in a project's session). A
 * helper bot isn't made by writing a folder: the gateway makes it (`bot_create`).
 */
export function writableFolders(
  plan: IsolationPlan,
  bot: { workspaceRoot: string; adopted?: boolean },
): AccessFolder[] {
  const folders: AccessFolder[] = [{ path: bot.workspaceRoot, mode: "write", kind: bot.adopted ? "project" : "bot" }];
  // (#306) None with two organizations or more: each one's shared memory reaches its bots in the `<memory>` block.
  if (plan.botAppFiles[0]) folders.push({ path: plan.botAppFiles[0], mode: "read", kind: "shared" });
  // A project's session is the owner's too: it keeps all of T3's attachments.
  for (const dir of plan.writableDirs)
    folders.push({ path: dir, mode: bot.adopted ? "write" : "read", kind: "attachments" });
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
  hardened = true,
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
  /** (#167) Claude's own sandbox is on in the bot's settings (`hardeningActive`). */
  hardened?: boolean;
}): AccessView {
  const provider = isolationState(isolation) === "on" && bot.uncovered ? bot.uncovered : undefined;
  const state = provider ? "unavailable" : isolationState(isolation);
  const shown = (file: string) => homeRelative(file, plan.home);
  const own = state === "on";
  // (#78) On a Mac nothing is put back in place of T3's data: a bot's session reads no attachments, and a project's writes none.
  const mac = platform === "darwin";
  const onMac = (folder: AccessFolder): AccessFolder[] =>
    !mac || folder.kind !== "attachments" ? [folder] : bot.adopted ? [{ ...folder, mode: "read" }] : [];
  // Off or unavailable: the bot is the person, so it reaches what they do; its own folder is where it works, not where it stops.
  const folders = (
    own
      ? writableFolders(plan, bot).flatMap(onMac)
      : [{ path: bot.workspaceRoot, mode: "write", kind: bot.adopted ? "project" : "bot" } as AccessFolder]
  ).map((folder) => ({ ...folder, path: shown(folder.path) }));
  const extras = mac ? macHiddenExtras(plan.home) : { browsers: [], credentials: [] };
  // (#159, #167) With the PATH folders, `~/.ssh`, the start-up files and the other places a bot's session holds read-only: the ones
  // that exist are what a session locks.
  const locked = [
    ...new Set([
      ...plan.readOnlyDirs,
      ...plan.readOnlyFiles,
      ...plan.toolLockedFiles,
      ...[...plan.botLockedDirs, ...plan.botLockedFiles].filter((file) => existsSync(file)),
      ...plan.botPathDirs.filter((dir) => dir.startsWith(plan.home + path.sep) && existsSync(dir)),
    ]),
  ];
  // A bot made from a project works in the project's folder, not in the bots' one: the wrapper can't tell its session from yours there,
  // so it doesn't empty the bots' folder for it, and the tab doesn't say it does.
  const hidden = own
    ? plan.hiddenGroups
        .filter((group) => !(bot.adopted && group.botFolderOnly))
        // (#168) A bot allowed Podman and Docker keeps the desktop's sockets too: it can leave the sandbox anyway.
        .filter((group) => !(containers && (group.id === "containers" || group.id === "desktop")))
        .map((group) => {
          const paths = [
            ...group.paths,
            ...(group.id === "browsers" || group.id === "credentials" ? extras[group.id] : []),
          ];
          return { id: group.id, label: HIDDEN_LABEL[group.id], count: paths.length, paths: paths.map(shown) };
        })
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
    hardening: own ? (hardened ? "on" : "missing") : null,
    containers: own ? (containers ? "allowed" : "hidden") : null,
    // What the relay and the gateway enforce (`t3-tools-rules.mts`), or in a project's sessions, which are the owner's too, the guard
    // alone (`isolation-guard.mts`, in the hardening): only while T3 is known to launch the sandbox.
    conversations: !own || isolation.active !== true ? "all" : !bot.adopted ? "own" : hardened ? "thread" : "all",
    network: { mode: "open" },
    vault,
    executor,
  };
}
