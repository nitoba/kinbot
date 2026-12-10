// (#67) Details › Access. The answer from `GET /api/bots/:slug/access` (server/access-view.mts) and the words the tab builds
// from it. The gateway decides what a bot reaches; nothing here lists a path.
import type { AccessLevel } from "../../../../shared/access-level.mts";
import { describeScope, type RuleScope } from "../../../../shared/approval-rules.mts";
import { HIDDEN_LABEL, type AccessFolder, type HiddenGroupId } from "../../../../shared/access-view.mts";
import type { Machine } from "../types";
import type { McpList } from "../mcp";

export type { AccessAnswer, AccessFolder, AccessView } from "../../../../shared/access-view.mts";

/** A folder that appeared since the last read slides in highlighted; the highlight fades in this long. */
export const NEW_FOLDER_MS = 600;
/** ...and keeps the word "new" a while longer. */
export const NEW_TAG_MS = 4_000;
/** How often an open tab asks again: a change made on another device slides in. */
export const ACCESS_POLL_MS = 15_000;

/** The short name of each group, for the one line that says what is hidden. */
const SHORT: Record<HiddenGroupId, string> = {
  "kinbot-keys": "your keys",
  "kinbot-data": "Kinbot's database and logs",
  "t3-data": "T3's data",
  "other-bots": "other bots",
  browsers: "browser cookies",
  credentials: "GPG keys and AWS sign-in",
  history: "Claude and Codex history",
  "owner-memory": "your notes",
  session: "session sockets",
};

/** "your keys, T3's data, other bots and 4 more": the groups, in the plan's order. */
export function hiddenSummary(groups: readonly { id: HiddenGroupId }[], shown = 3): string {
  if (!groups.length) return "Nothing is hidden";
  const names = groups.slice(0, shown).map((group) => SHORT[group.id]);
  const rest = groups.length - names.length;
  return `Hidden: ${rest > 0 ? `${names.join(", ")} and ${rest} more` : names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0]}`;
}

export const folderTag = (folder: AccessFolder) => (folder.mode === "write" ? "read & write" : "read only");

/** The paths in `next` that `previous` did not have (never on the first read, when `previous` is null). */
export function newFolders(previous: readonly AccessFolder[] | null, next: readonly AccessFolder[]): string[] {
  if (!previous) return [];
  const had = new Set(previous.map((folder) => folder.path));
  return next.filter((folder) => !had.has(folder.path)).map((folder) => folder.path);
}

/** Where the bot lives, when that isn't this computer: its machine, else null. */
export function remoteMachine(
  bot: { activeEnvironmentId?: string; environmentId?: string },
  machines: readonly Machine[] | null,
): Machine | null {
  if (!machines) return null;
  const activeId = bot.activeEnvironmentId ?? bot.environmentId ?? "local";
  const current = machines.find(
    (machine) => machine.environmentId === activeId || (activeId === "local" && machine.local),
  );
  return current && !current.local ? current : null;
}

/** The names of the MCP servers a bot's sessions start: the global ones that are on, and its own, over them. */
export function enabledMcpServers(list: McpList | null, projectId: string | null): string[] {
  if (!list?.supported) return [];
  const own = (projectId && list.projects[projectId]) || {};
  return [...new Set([...Object.keys(list.servers), ...Object.keys(own)])]
    .filter((name) => (own[name] ?? list.servers[name])?.enabled === true)
    .toSorted();
}

/** One line for what each level does, in the words of the Access tab. */
export const LEVEL_SHORT: Record<AccessLevel, string> = {
  "ask-first": "asks before commands and changes",
  "auto-review": "asks before risky things",
  "full-access": "never asks, except for Never rules",
};

/** A rule's scope as the tab says it: the command, the tool, the app, or what the whole kind covers. */
export function shortScope(scope: RuleScope): string {
  switch (scope.type) {
    case "command":
      return scope.prefix;
    case "tool":
      return scope.name;
    case "app":
      return `${scope.name} app`;
    case "kind":
      return describeScope(scope);
  }
}

export { HIDDEN_LABEL };
