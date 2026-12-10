// What an isolated bot may do with T3 Code's own tools ("t3-code"), which it reaches through the gateway (`t3-tools-proxy.mts`).
// Deny by default: a tool that isn't in `T3_TOOL_RULES` (a newer T3's) is neither listed nor run. The ones that are work only on the
// bot's own: its project, its threads and those they started, its routines. (docs/design/ISOLATION.md, "As ferramentas do T3")

type Args = Record<string, unknown>;
export type T3ToolContext = {
  /** The bot's T3 project, `null` when it has none yet. */
  projectId: string | null;
  /** The repository T3 knows the bot's project as, like `github.com/owner/name`, `null` when it knows none. */
  repository: string | null;
  /** Whether a thread is the bot's: in its project, or started by one that is. */
  ownsThread: (threadId: string) => Promise<boolean>;
  /** Where the bot may send a message: its own thread, another bot's main conversation (nothing more of it), or why not. */
  sendTo: (threadId: string) => Promise<"own" | "bot" | { refused: string }>;
  ownsRoutine: (id: string) => Promise<boolean>;
  /** The Claude instances that run in the sandbox: a helper may run on no other. */
  instances: readonly string[];
  /** The page T3 should show for the bot, as the arguments that name it, or why not (`wholePage`). */
  page: (args: Args) => { html: string } | { path: string } | { refused: string };
};
type Rule = {
  /** Why the call is refused, or nothing; it may change `args`. Runs after the checks every tool gets. */
  args?: (args: Args, context: T3ToolContext) => Promise<string | undefined> | string | undefined;
  /** Keeps only the bot's own in what T3 answered: the name of the list, and whether an item stays. */
  list?: { key: string; keep: (item: Args, context: T3ToolContext) => Promise<boolean> | boolean };
};

const NOT_YOURS =
  "This isn't one of your own conversations, projects or routines. While Kinbot isolates bots, T3's tools reach only yours.";
const HERE_ONLY = "Other machines are out of reach while Kinbot isolates bots: leave environmentId out.";
const any: Rule = {};
const named = (rule: Rule, names: string[]) => Object.fromEntries(names.map((name) => [name, rule]));
/** T3 opens a page's file and images as the owner, so it gets one the gateway made whole. */
const showsPage: Rule = {
  args: (args, { page }) => {
    const made = page(args);
    if ("refused" in made) return made.refused;
    delete args.html;
    delete args.path;
    Object.assign(args, made);
    return undefined;
  },
};
/**
 * A pull request tool: T3 runs it on the calling thread's own repository, unless the call names another. GitHub itself isn't kept from
 * a bot by this (its `gh`, its git remote and a review thread's id are its own to give): it is what the tools are for.
 */
const ownRepository: Rule = {
  args: (args, { repository }) => {
    const [host, ...rest] = (repository ?? "").toLowerCase().split("/");
    const name = rest.join("/");
    const says = (key: string, fits: (value: string) => boolean) =>
      args[key] === undefined || (typeof args[key] === "string" && name !== "" && fits(args[key].toLowerCase()));
    const inside = (value: string) => {
      const url = URL.parse(value);
      return url !== null && url.host === host && url.pathname.startsWith(`/${name}/`);
    };
    return says("repository", (value) => value === name || value === `${host}/${name}`) &&
      says("host", (value) => value === host) &&
      says("url", inside)
      ? undefined
      : "While Kinbot isolates bots, T3's pull request tools reach only your own project's repository: leave repository, host and url out.";
  },
};
const routine = (key: string): Rule => ({
  args: async (args, { ownsRoutine }) => {
    const id = args[key];
    return id === undefined || (typeof id === "string" && (await ownsRoutine(id))) ? undefined : NOT_YOURS;
  },
});
/** A list T3 is asked for the bot's project only, and that is filtered all the same. */
const inProject = (key: string): Rule => ({
  args: (args, { projectId }) => {
    if (!projectId) return NOT_YOURS;
    delete args.allProjects;
    args.projectId = projectId;
    return undefined;
  },
  list: { key, keep: (item, { projectId }) => item.projectId === projectId },
});

export const T3_TOOL_RULES: Record<string, Rule> = {
  // Helpers. T3 itself gives a task's status, and stops it, only for the thread that started it.
  delegate_task: {
    args: (args, { instances }) => {
      // T3 makes a worktree as the owner, outside the sandbox, and runs the hooks of a repository the bot may write.
      if (args.isolation !== undefined && args.isolation !== "shared") return SHARED_ONLY;
      if (args.target === undefined) return undefined; // T3 uses the thread's own Claude
      const target = args.target as Args | null;
      if (!target || typeof target !== "object" || Array.isArray(target)) return "target must be an object.";
      if (target.driverKind !== undefined && target.driverKind !== "claudeAgent") return CLAUDE_ONLY;
      if (target.providerInstanceId === undefined && instances.length === 1) target.providerInstanceId = instances[0];
      return instances.includes(target.providerInstanceId as string) ? undefined : CLAUDE_ONLY;
    },
  },
  task_status: any,
  task_cancel: any,
  orchestrator_capabilities: any,
  t3_background_wait: any,
  t3_submit_output: any,
  // Routines.
  schedule_task: routine("scheduledTaskId"),
  delete_scheduled_task: routine("scheduledTaskId"),
  run_scheduled_task_now: routine("taskId"),
  list_scheduled_tasks: inProject("tasks"),
  // Its own threads (every `threadId` is checked, `refusedReference`).
  t3_thread_list: inProject("threads"),
  t3_thread_search: inProject("matches"),
  t3_thread_read: any,
  t3_thread_wait: any,
  t3_thread_update: any,
  t3_thread_organize: any,
  t3_thread_interrupt: any,
  t3_workflow_stop: any,
  t3_queue: any,
  t3_pending_request: any,
  t3_thread_send: {
    args: async (args, { sendTo }) => {
      const to = typeof args.threadId === "string" ? await sendTo(args.threadId) : { refused: NOT_YOURS };
      if (typeof to === "object") return to.refused;
      // Another bot's conversation takes a message and nothing else: no restart of what it is doing, no clearing of its context, no
      // answer read back.
      if (to === "bot")
        for (const key of Object.keys(args))
          if (!["threadId", "message", "clientRequestId"].includes(key)) delete args[key];
      return undefined;
    },
  },
  t3_project_list: {
    list: { key: "projects", keep: (item, { projectId }) => projectId !== null && item.id === projectId },
  },
  t3_project_read: any,
  // Its threads' links, worktree and group, with the thread's own check. The issue tools (`list_issues`, `read_issue`, `create_issue`,
  // `comment_on_issue`, `set_issue_state`) are out until the owner says otherwise: they would be names in this list.
  ...named(any, [
    "link_pull_request",
    "link_pull_requests",
    "unlink_pull_request",
    "unlink_pull_requests",
    "list_thread_pull_requests",
    "watch_pull_request",
    "unwatch_pull_request",
    "link_issue",
    "unlink_issue",
    "list_thread_issues",
    "t3_worktree_status",
    "t3_worktree_list",
    "t3_thread_group",
  ]),
  // Pull requests and CI. `pull_request_merge` is out until the owner says otherwise: it would be a name in this list.
  ...named(ownRepository, [
    "pull_request_read",
    "pull_request_list",
    "pull_request_update",
    "pull_request_respond",
    "pull_request_review",
    "ci_logs",
    "ci_rerun",
    "read_pull_request_guide",
  ]),
  // What it shows and asks the person.
  html_preview: showsPage,
  html_render: showsPage,
  request_secret: any,
  send_to_user: any,
  // The preview browser: T3 looks a tab up among the calling thread's.
  ...named(any, [
    "t3_preview_list",
    "t3_preview_close",
    "preview_act",
    "preview_dialog",
    "preview_evaluate",
    "preview_navigate",
    "preview_open",
    "preview_recording_start",
    "preview_recording_stop",
    "preview_resize",
    "preview_set_appearance",
    "preview_snapshot",
    "preview_status",
    "preview_wait_for",
  ]),
};
const SHARED_ONLY =
  "While Kinbot isolates bots, a helper works in this conversation's folder: leave isolation out, or make it shared.";
const CLAUDE_ONLY =
  "While Kinbot isolates bots, a helper runs on the Claude that is in the sandbox: leave the target out.";

export const t3ToolAllowed = (name: string) => Object.hasOwn(T3_TOOL_RULES, name);

/**
 * Every machine, project and thread named anywhere in a call, checked by the argument's name, so one a newer T3 adds to a tool we
 * know is checked too. A schema the bot writes for an answer isn't looked into.
 */
async function refusedReference(
  value: unknown,
  context: T3ToolContext,
  skip: readonly string[] = [],
): Promise<string | undefined> {
  if (!value || typeof value !== "object") return undefined;
  for (const [key, held] of Object.entries(value)) {
    if (held === undefined || skip.includes(key)) continue;
    const kind = /(environment|project|thread)_?ids?$/i.exec(key)?.[1]?.toLowerCase();
    if (kind === "environment") return HERE_ONLY;
    if (kind) {
      for (const id of Array.isArray(held) ? held : [held]) {
        if (typeof id !== "string") return NOT_YOURS;
        if (kind === "project" ? id !== context.projectId : !(await context.ownsThread(id))) return NOT_YOURS;
      }
    } else if (typeof held === "object") {
      const refused = await refusedReference(held, context);
      if (refused) return refused;
    }
  }
  return undefined;
}

/** Whether a call may run: `null`, with `args` as T3 should get them, or why it may not. */
export async function checkT3Call(name: string, args: Args, context: T3ToolContext): Promise<string | null> {
  if (!t3ToolAllowed(name)) return "While Kinbot isolates bots, this T3 tool isn't available to you.";
  const refused = await refusedReference(args, context, [
    "outputSchema",
    ...(name === "t3_thread_send" ? ["threadId"] : []), // Checked by its own rule
    ...(name === "pull_request_respond" ? ["reviewThreadId"] : []), // A thread of comments on the code, not one of T3's
  ]);
  return refused ?? (await T3_TOOL_RULES[name]!.args?.(args, context)) ?? null;
}

const isRecord = (value: unknown): value is Args => !!value && typeof value === "object" && !Array.isArray(value);
const errorResult = (text: string) => ({ isError: true, content: [{ type: "text", text }] });
export const t3Refusal = errorResult;

/** Whether what T3 answers to this tool is filtered (`filterT3Result`) before the bot gets it. */
export const t3ResultFiltered = (name: string) => T3_TOOL_RULES[name]?.list !== undefined;

/** A list tool's result with only the bot's own in it, in both copies MCP sends (the data, and its text). */
export async function filterT3Result(name: string, result: unknown, context: T3ToolContext): Promise<unknown> {
  const list = T3_TOOL_RULES[name]?.list;
  if (!list) return result;
  const unknown = () =>
    errorResult("T3 Code answered in a way Kinbot doesn't know, so it can't tell what is yours in it.");
  if (!isRecord(result)) return unknown();
  let data = result.structuredContent;
  if (data === undefined)
    try {
      data = JSON.parse((result.content as { text: string }[])[0]!.text);
    } catch {}
  const items = isRecord(data) ? data[list.key] : undefined;
  if (!Array.isArray(items)) return result.isError === true ? errorResult("T3 Code couldn't list them.") : unknown();
  const kept: unknown[] = [];
  for (const item of items) if (isRecord(item) && (await list.keep(item, context))) kept.push(item);
  // Only what a list is: its items and how to ask for more. T3's total counts everyone's, and its schema asks for one.
  const own: Args = { [list.key]: kept };
  for (const key of ["projectId", "currentThreadId", "nextCursor"])
    if ((data as Args)[key] !== undefined) own[key] = (data as Args)[key];
  if (isRecord(data) && data.total !== undefined) own.total = kept.length;
  return { isError: false, structuredContent: own, content: [{ type: "text", text: JSON.stringify(own) }] };
}

/** A `tools/list` result with only the tools a bot may call. */
export function filterT3Tools(result: unknown): unknown {
  if (!isRecord(result) || !Array.isArray(result.tools)) return { tools: [] };
  return { ...result, tools: result.tools.filter((tool) => isRecord(tool) && t3ToolAllowed(String(tool.name))) };
}
