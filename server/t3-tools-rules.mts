// What an isolated bot may do with T3 Code's own tools ("t3-code"), which it reaches through the gateway (`t3-tools-proxy.mts`).
// Deny by default: a tool that isn't in `T3_TOOL_RULES` (a newer T3's) is neither listed nor run. The ones that are work only on the
// bot's own: its project, its threads and those they started, its routines. (docs/design/ISOLATION.md, "As ferramentas do T3")

import { quiet, quietAt } from "../shared/prompt-words.mts";
import { NOT_FOUND, type GuestReader } from "./guest-reads.mts";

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
  /** In a person's turn, what that person may read (`forPerson`). */
  person?: GuestReader;
  /** The page T3 should show for the bot, as the arguments that name it, or why not (`wholePage`). */
  page: (args: Args) => { html: string } | { path: string } | { refused: string };
};
type Rule = {
  /** Why the call is refused, or nothing; it may change `args`. Runs after the checks every tool gets. */
  args?: (args: Args, context: T3ToolContext) => Promise<string | undefined> | string | undefined;
  /** Keeps only the bot's own in what T3 answered: the name of the list, and whether an item stays. */
  list?: {
    key: string;
    keep: (item: Args, context: T3ToolContext) => Promise<boolean> | boolean;
    /** Which of `nextCursors`, the next page of each source the list was made from, stay. */
    more?: (key: string, context: T3ToolContext) => boolean;
  };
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
/** The repository T3 knows the bot's project as, split, and whether a web address is inside it. `null` when it knows none. */
function ownRepositoryOf(repository: string | null) {
  const [host = "", ...rest] = (repository ?? "").toLowerCase().split("/");
  const name = rest.join("/");
  if (host === "" || name === "") return null;
  const inside = (value: unknown) => {
    const url = typeof value === "string" ? URL.parse(value.toLowerCase()) : null;
    return url !== null && url.host === host && url.pathname.startsWith(`/${name}/`);
  };
  return { host, name, inside };
}
/**
 * A pull request tool: T3 runs it on the calling thread's own repository, unless the call names another. GitHub itself isn't kept from
 * a bot by this (its `gh`, its git remote and a review thread's id are its own to give): it is what the tools are for. Linking or
 * watching one is checked the same way: T3 would read another repository's pull request for the bot, and wake it on its comments.
 */
const ownRepository: Rule = {
  args: (args, { repository }) => {
    const own = ownRepositoryOf(repository);
    const says = (key: string, fits: (value: string) => boolean) =>
      args[key] === undefined || (typeof args[key] === "string" && own !== null && fits(args[key].toLowerCase()));
    const urls = args.urls === undefined ? [] : Array.isArray(args.urls) ? args.urls : [null];
    return says("repository", (value) => value === own?.name || value === `${own?.host}/${own?.name}`) &&
      says("host", (value) => value === own?.host) &&
      says("url", (value) => own!.inside(value)) &&
      urls.every((url) => own?.inside(url))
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

const ISSUES_OWN =
  "While Kinbot isolates bots, T3's issue tools reach only your own project's repository: pass the issue's number as key, or a url in it.";
/**
 * An issue tool. T3 finds an issue by `url` on any project of the owner's that is on its host, and by `key` in whichever of the
 * project's trackers the key's prefix names (a project may hold a Jira or Linear one, and the repository its fork came from). So only a
 * url inside the bot's own repository passes, and a key, a number, becomes that url.
 */
const ownIssue: Rule = {
  args: (args, { repository }) => {
    if (args.url === undefined && args.key === undefined) return undefined; // T3 asks for one
    const own = ownRepositoryOf(repository);
    if (!own) return ISSUES_OWN;
    if (args.url === undefined) {
      const number = typeof args.key === "string" ? /^#?(\d+)$/.exec(args.key.trim())?.[1] : undefined;
      if (number === undefined) return ISSUES_OWN;
      args.url = `https://${own.host}/${own.name}/issues/${number}`;
    } else if (!own.inside(args.url)) return ISSUES_OWN;
    delete args.key;
    return undefined;
  },
};
/** A new issue goes to the bot's own repository, named: T3 would put one with no `scope` in the project's first tracker. */
const newIssue: Rule = {
  args: (args, { repository }) => {
    const own = ownRepositoryOf(repository);
    const scope = typeof args.scope === "string" ? args.scope.toLowerCase() : args.scope;
    if (!own || (scope !== undefined && scope !== own.name && scope !== `${own.host}/${own.name}`)) return ISSUES_OWN;
    args.scope = own.name;
    return undefined;
  },
};
/** Issues are listed for the bot's project only, and only those in its own repository come back. */
const issueList: Rule = {
  args: (args, context) =>
    ownRepositoryOf(context.repository) ? inProject("issues").args!(args, context) : ISSUES_OWN,
  list: {
    key: "issues",
    keep: (item, { repository }) => !!ownRepositoryOf(repository)?.inside(item.url),
    // T3 keys a tracker's next page by `<host> <scope>`.
    more: (key, { repository }) => {
      const own = ownRepositoryOf(repository);
      return own !== null && key === `${own.host} ${own.name}`;
    },
  },
};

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
  // Its threads' links, worktree and group, with the thread's own check; what a link names is checked as the pull request and issue
  // tools check it.
  ...named(any, [
    "unlink_pull_requests",
    "list_thread_pull_requests",
    "list_thread_issues",
    "t3_worktree_status",
    "t3_worktree_list",
    "t3_thread_group",
  ]),
  // Pull requests and CI. `pull_request_merge` stays out: the owner decided (2026-12-10) a bot doesn't merge.
  ...named(ownRepository, [
    "link_pull_request",
    "link_pull_requests",
    "unlink_pull_request",
    "watch_pull_request",
    "unwatch_pull_request",
    "pull_request_read",
    "pull_request_list",
    "pull_request_update",
    "pull_request_respond",
    "pull_request_review",
    "ci_logs",
    "ci_rerun",
    "read_pull_request_guide",
  ]),
  // Issues, in its own repository only: the owner decided (2026-12-10) a bot may use them.
  list_issues: issueList,
  create_issue: newIssue,
  ...named(ownIssue, ["read_issue", "comment_on_issue", "set_issue_state", "link_issue", "unlink_issue"]),
  // What it shows and asks the person.
  html_preview: showsPage,
  html_render: showsPage,
  request_secret: any,
  send_to_user: any,
  // The preview browser: T3 looks a tab up among the calling thread's. Its other profiles are the owner's, with the owner's sign-ins.
  preview_open: {
    args: (args) =>
      args.profileId === undefined
        ? undefined
        : "While Kinbot isolates bots, the preview browser opens only in its default profile: leave profileId out.",
  },
  ...named(any, [
    "t3_preview_list",
    "t3_preview_close",
    "preview_act",
    "preview_dialog",
    "preview_evaluate",
    "preview_navigate",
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

/** What of a call T3 puts in a prompt: a helper's, another conversation's, a routine's. */
const PROMPTS: Record<string, readonly string[]> = {
  delegate_task: ["task", "title"],
  t3_thread_send: ["message"],
  t3_queue: ["text"],
  schedule_task: ["prompt", "title"],
};
/**
 * Makes those only words (prompt-words.mts): the bot writes them, and may repeat what a person or a page told it. Working for the server
 * owner alone (`people` false), a helper and another conversation still take a command or a skill it sends them, and a routine it makes
 * says what it was given.
 */
export function quietPrompts(name: string, args: Args, people: boolean): void {
  if (!people && name === "schedule_task") return;
  for (const key of Object.hasOwn(PROMPTS, name) ? PROMPTS[name]! : [])
    if (typeof args[key] === "string") args[key] = people ? quiet(args[key]) : quietAt(args[key]);
}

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

/**
 * The tools that only read a conversation, or are held to a role of their own (`guest-turn-tools.mts`): in a person's turn they reach
 * every one that person may read. The others change something, and stay in the call's own conversation and its helpers.
 */
const READS_CONVERSATIONS = new Set([
  "t3_thread_read",
  "t3_thread_wait",
  "t3_thread_send",
  "t3_worktree_list",
  "list_thread_pull_requests",
  "list_thread_issues",
]);

/** The same bot's context in a person's turn: only the conversations and routines that person may see, for this tool. */
export function forPerson(
  name: string,
  context: T3ToolContext,
  person: GuestReader,
  boundTo: (routineId: string) => Promise<string | null | undefined>,
): T3ToolContext {
  const reaches = async (id: string) => {
    const reach = await person.conversation(id);
    // A room with no message left has no last answer to wait for either: T3's would be one from before its start over.
    if (name === "t3_thread_wait" && person.since(id) === Infinity) return false;
    return reach === "own" || (reach === "other" && READS_CONVERSATIONS.has(name));
  };
  return {
    ...context,
    person,
    ownsThread: async (id) => (await context.ownsThread(id)) && (await reaches(id)),
    sendTo: async (id) => ((await reaches(id)) ? context.sendTo(id) : { refused: NOT_FOUND }),
    ownsRoutine: async (id) => {
      if (!(await context.ownsRoutine(id))) return false;
      const threadId = await boundTo(id);
      return threadId !== undefined && person.routine({ id, threadId });
    },
  };
}

/** Whether a person may know of an item of a list: a conversation of `threads` and `matches`, or a routine of `tasks`. */
async function personSees(key: string, item: Args, person: GuestReader): Promise<boolean> {
  if (key === "threads" || key === "matches") {
    if (typeof item.threadId !== "string" || (await person.conversation(item.threadId)) === null) return false;
    return key === "threads" || isSince(item.messageCreatedAt, person.since(item.threadId));
  }
  if (key !== "tasks") return true;
  const { scheduledTaskId: id, boundThreadId: threadId } = item;
  return typeof id === "string" && (threadId === null || typeof threadId === "string")
    ? person.routine({ id, threadId })
    : false;
}
/** T3's most for each list: in a person's turn it is asked once for all it gives, as a next page would say how much is hidden. */
const PERSON_LIMIT: Record<string, number> = { t3_thread_list: 100, t3_thread_search: 50 };
const PERSON_LIST_NOTE = "Only what the person you are working for may read. It may not be all of it.";

/**
 * Another conversation a person may read, as much of it as a room shows them: its messages. A bot's thread holds more (what its tools
 * were asked and answered, its reasoning), and `itemId` could name any of it.
 */
const MESSAGES = new Set(["user_message", "assistant_message"]);
const THREAD_FIELDS = ["threadId", "title", "link", "status", "createdAt", "updatedAt"];
const ONLY_MESSAGES = "You can read only the messages of another conversation here: leave view out.";
const isSince = (at: unknown, since: number | null) => since === null || Date.parse(String(at ?? "")) >= since;
/** What T3 gave of a conversation, without what is from before `since`. */
function onlySince(result: unknown, since: number): unknown {
  if (!isRecord(result)) return unknownAnswer();
  if (result.isError === true) return errorResult("T3 Code couldn't read it.");
  const data = dataOf(result);
  if (!isRecord(data) || !Array.isArray(data.items)) return unknownAnswer();
  const read: Args = { ...data, items: data.items.filter((item) => isRecord(item) && isSince(item.updatedAt, since)) };
  if (Array.isArray(data.recentRuns))
    read.recentRuns = data.recentRuns.filter((run) => isRecord(run) && isSince(run.requestedAt, since));
  return { isError: false, structuredContent: read, content: [{ type: "text", text: JSON.stringify(read) }] };
}
const unknownAnswer = () =>
  errorResult("T3 Code answered in a way Kinbot doesn't know, so it can't tell what is yours in it.");
function dataOf(result: Args): unknown {
  if (result.structuredContent !== undefined) return result.structuredContent;
  try {
    return JSON.parse((result.content as { text: string }[])[0]!.text);
  } catch {
    return undefined;
  }
}
function messagesOnly(result: unknown): unknown {
  if (!isRecord(result)) return unknownAnswer();
  if (result.isError === true) return errorResult("T3 Code couldn't read it.");
  const data = dataOf(result);
  if (!isRecord(data) || !Array.isArray(data.items) || !isRecord(data.thread)) return unknownAnswer();
  const thread = data.thread;
  const read: Args = {
    thread: Object.fromEntries(THREAD_FIELDS.filter((key) => key in thread).map((key) => [key, thread[key]])),
    items: data.items.filter((item) => isRecord(item) && MESSAGES.has(String(item.type))),
  };
  for (const key of ["nextPosition", "hasMore", "earlierPosition", "note"])
    if (data[key] !== undefined) read[key] = data[key];
  return { isError: false, structuredContent: read, content: [{ type: "text", text: JSON.stringify(read) }] };
}

/** Whether a call may run: `null`, with `args` as T3 should get them, or why it may not. */
export async function checkT3Call(name: string, args: Args, context: T3ToolContext): Promise<string | null> {
  if (!t3ToolAllowed(name)) return "While Kinbot isolates bots, this T3 tool isn't available to you.";
  const refused = await refusedReference(args, context, [
    "outputSchema",
    ...(name === "t3_thread_send" ? ["threadId"] : []), // Checked by its own rule
    ...(name === "pull_request_respond" ? ["reviewThreadId"] : []), // A thread of comments on the code, not one of T3's
  ]);
  const why = refused ?? (await T3_TOOL_RULES[name]!.args?.(args, context)) ?? null;
  if (why !== null || !context.person) return why;
  if (PERSON_LIMIT[name]) {
    delete args.cursor;
    args.limit = PERSON_LIMIT[name];
  }
  if (await readsOther(name, args, context)) {
    if (args.view !== undefined && args.view !== "messages") return ONLY_MESSAGES;
    args.view = "messages";
  }
  return null;
}
const readsOther = async (name: string, args: Args, { person }: T3ToolContext) =>
  name === "t3_thread_read" && person !== undefined && (await person.conversation(String(args.threadId))) !== "own";

const isRecord = (value: unknown): value is Args => !!value && typeof value === "object" && !Array.isArray(value);
const errorResult = (text: string) => ({ isError: true, content: [{ type: "text", text }] });
export const t3Refusal = errorResult;

/** How what T3 answers to this call is filtered before the bot gets it; undefined when it passes as it is. */
export async function t3ResultFilter(
  name: string,
  args: Args,
  context: T3ToolContext,
): Promise<((result: unknown) => unknown) | undefined> {
  if (T3_TOOL_RULES[name]?.list) return (result) => filterT3Result(name, result, context);
  if (name !== "t3_thread_read" || !context.person) return undefined;
  const other = await readsOther(name, args, context);
  const since = context.person.since(String(args.threadId));
  if (since === null) return other ? messagesOnly : undefined;
  return (result) => (other ? messagesOnly(onlySince(result, since)) : onlySince(result, since));
}

/** A list tool's result with only the bot's own in it, in both copies MCP sends (the data, and its text). */
export async function filterT3Result(name: string, result: unknown, context: T3ToolContext): Promise<unknown> {
  const list = T3_TOOL_RULES[name]?.list;
  if (!list) return result;
  if (!isRecord(result)) return unknownAnswer();
  const data = dataOf(result);
  const items = isRecord(data) ? data[list.key] : undefined;
  if (!Array.isArray(items))
    return result.isError === true ? errorResult("T3 Code couldn't list them.") : unknownAnswer();
  const { person } = context;
  const kept: unknown[] = [];
  for (const item of items)
    if (isRecord(item) && (await list.keep(item, context)) && (!person || (await personSees(list.key, item, person))))
      kept.push(item);
  // Only what a list is: its items and how to ask for more. T3's total counts everyone's, and its schema asks for one.
  const own: Args = { [list.key]: kept };
  for (const key of ["projectId", "currentThreadId", ...(person ? [] : ["nextCursor"])])
    if ((data as Args)[key] !== undefined) own[key] = (data as Args)[key];
  if (isRecord(data) && data.total !== undefined) own.total = kept.length;
  if (person && PERSON_LIMIT[name]) own.note = PERSON_LIST_NOTE;
  const more = (data as Args).nextCursors;
  if (list.more && isRecord(more))
    own.nextCursors = Object.fromEntries(Object.entries(more).filter(([key]) => list.more!(key, context)));
  return { isError: false, structuredContent: own, content: [{ type: "text", text: JSON.stringify(own) }] };
}

/** A `tools/list` result with only the tools a bot may call. */
export function filterT3Tools(result: unknown): unknown {
  if (!isRecord(result) || !Array.isArray(result.tools)) return { tools: [] };
  return { ...result, tools: result.tools.filter((tool) => isRecord(tool) && t3ToolAllowed(String(tool.name))) };
}
