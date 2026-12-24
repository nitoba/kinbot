// The PreToolUse hook Claude runs before a bot calls any of T3's tools, while "Isolate bots from Kinbot's secrets" is on
// (docs/design/ISOLATION.md). Deny by default: a tool that isn't listed here, a newer T3's included, is refused. The gateway copies
// this file next to the wrapper (`$KINBOT_HOME/bin`, read-only for bots) and the hook runs it with Kinbot's own runtime. It reads the
// hook's JSON on stdin and exits 2 with a reason to refuse the call; the command around it turns any other failure into 2 too.
// In the bots' folder it also runs before a call to any MCP server that doesn't go through the gateway (`--outside <the bot's .mcp.json>`):
// the owner's own servers in `~/.claude.json`, their claude.ai account's connectors. It asks the gateway whether the bot works for a
// person of an organization right then; an answer that doesn't come is a no.
// With `--memory <the bot's .mcp.json>` it is a SessionStart hook instead: in a conversation of the owner's, the part of the bot's memory
// that only those hear (`own-memory.mts`), which the gateway gives for the conversation's own key.
// No imports beyond Node's: it runs from that copy.
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The name Claude gives each of T3's tools. */
const PREFIX = "mcp__t3-code__";
/** The hook's matcher: every one of T3's tools goes through the guard. */
export const T3_TOOL_MATCHER = "^mcp__t3-code__";

/** The servers whose every call the gateway checks itself: Claude starts them from its address only. */
const GATEWAY_SERVERS = ["bot", "executor", "t3-code"];
/** The matcher of the calls to every other MCP server, and of what reads any server's resources. */
export const OUTSIDE_TOOL_MATCHER = `^mcp__(?!(?:${GATEWAY_SERVERS.join("|")})__)|McpResource`;
/** The gateway's answer to that question, on the bots' own tool server. */
export const OUTSIDE_METHOD = "kinbot/outside_server";
/** The gateway's answer to `--memory`, on the same server. */
export const OWN_MEMORY_METHOD = "kinbot/own_memory";
const context = (text: string) =>
  JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: text } });
/**
 * What the bot reads instead when that part of its memory doesn't come. It says nothing of there being parts: with no answer, nobody can
 * tell this conversation from a room of the owner's that others may join later.
 */
export const OWN_MEMORY_MISSING = context(
  "Kinbot couldn't read all of your memory just now, so you started without some of it. Nothing was lost. " +
    "Say so in one short sentence at the start of your next answer: you started without some of your memory, and it can be read again in this chat. " +
    "Don't guess what it said, and don't save a guess.",
);

const PREVIEW_TOOLS = [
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
];
/** T3 runs these on the calling thread's own repository unless the call names another (`REPOSITORY_ARGS`). */
const PULL_REQUEST_TOOLS = [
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
];
/**
 * Only where T3 is reached directly, as before the allowlist (a bot made from a project had it): the gateway leaves it out, since T3's
 * push can run the repository's hooks outside the sandbox (docs/design/ISOLATION.md, "As ferramentas do T3 pelo Kinbot").
 */
const DIRECT_ONLY = ["pull_request_create"];
const REPOSITORY_ARGS = ["repository", "host", "url", "urls"];
/** The ones that run only in a session whose T3 tools go through the gateway, which checks them itself (`t3-tools-rules.mts`). */
const RELAYED_ONLY = ["delegate_task", "t3_thread_send"];

/**
 * In a session whose T3 tools go through the gateway: what it lets through (`T3_TOOL_RULES` in `t3-tools-rules.mts`, which checks
 * whose each thread, project and routine is). A test keeps the two the same.
 */
export const RELAYED_T3_TOOLS: readonly string[] = [
  ...RELAYED_ONLY,
  "task_status",
  "task_cancel",
  "orchestrator_capabilities",
  "t3_background_wait",
  "t3_submit_output",
  "schedule_task",
  "delete_scheduled_task",
  "run_scheduled_task_now",
  "list_scheduled_tasks",
  "t3_thread_list",
  "t3_thread_search",
  "t3_thread_read",
  "t3_thread_wait",
  "t3_thread_update",
  "t3_thread_organize",
  "t3_thread_interrupt",
  "t3_workflow_stop",
  "t3_queue",
  "t3_pending_request",
  "t3_project_list",
  "t3_project_read",
  "unlink_pull_requests",
  "list_thread_pull_requests",
  "list_thread_issues",
  "t3_worktree_status",
  "t3_worktree_list",
  "t3_thread_group",
  ...PULL_REQUEST_TOOLS,
  "list_issues",
  "create_issue",
  "read_issue",
  "comment_on_issue",
  "set_issue_state",
  "link_issue",
  "unlink_issue",
  "html_preview",
  "html_render",
  "request_secret",
  "send_to_user",
  ...PREVIEW_TOOLS,
];

/**
 * In a session whose T3 tools reach T3 itself (a bot made from a project: the wrapper can't tell its session from the owner's there),
 * only what this hook can check alone. Each acts on this thread: every thread a call names is this one, and none names a project or
 * machine. Out: what lists or reads other conversations, projects or routines (`t3_thread_list`, `t3_thread_search`,
 * `t3_project_*`, `t3_worktree_list`, `t3_thread_group`, `delete_scheduled_task`, `run_scheduled_task_now`, `t3_workflow_stop`), and
 * the issue tools, which find an issue in any tracker of the owner's.
 */
export const DIRECT_T3_TOOLS: readonly string[] = [
  "task_status",
  "task_cancel",
  "orchestrator_capabilities",
  "t3_background_wait",
  "t3_submit_output",
  "schedule_task",
  "list_scheduled_tasks",
  "t3_queue",
  "t3_pending_request",
  "t3_thread_read",
  "t3_thread_wait",
  "t3_thread_update",
  "t3_thread_organize",
  "t3_thread_interrupt",
  "t3_worktree_status",
  "unlink_pull_requests",
  "list_thread_pull_requests",
  "list_thread_issues",
  ...PULL_REQUEST_TOOLS,
  ...DIRECT_ONLY,
  "html_preview",
  "html_render",
  "request_secret",
  "send_to_user",
  ...PREVIEW_TOOLS,
];
/** The direct list's tools the gateway doesn't serve. */
export const DIRECT_ONLY_T3_TOOLS: readonly string[] = DIRECT_ONLY;
const RELAYED = new Set(RELAYED_T3_TOOLS);
const DIRECT = new Set(DIRECT_T3_TOOLS);

type Input = Record<string, unknown>;

const NOT_ALLOWED = "This tool is not allowed while Kinbot isolates bots.";
const OTHER_MACHINES = "Other machines are out of reach while Kinbot isolates bots.";
const THIS_THREAD_ONLY =
  "While Kinbot isolates bots, T3's tools reach only this conversation here: leave threadId and projectId out, or name this thread.";
const ABSOLUTE = String.raw`(?:/(?!/)|[a-z]:[\\/]|file:)`;
/** Where a value starts that T3 could take for a file on this machine: a quote, `url(` or an unquoted attribute, then an absolute path. */
const OPENS = new RegExp(String.raw`(["'\x60])(?=${ABSOLUTE})|(?:url\(|=)\s*(?=${ABSOLUTE})`, "gi");
/** A value T3 reads as a file (`t3-tools-page.mts`): an image's absolute path, maybe with a `#…`. Any `file:` URL too. */
const A_FILE = /^(?:file:|(?:\/(?!\/)|[a-z]:[\\/])[\s\S]*?\.(?:png|jpe?g|gif|webp|avif|svg|bmp|ico)(?:#[\s\S]*)?$)/i;
const UNQUOTED = /[^\s"'`()<>]{1,8400}/y;
/** How far T3 looks for the end of a quoted path (`t3-tools-page.mts`). */
const REACH = 4200;

/**
 * Whether a page names a file on this machine where T3 would read it (`localImages` in `t3-tools-page.mts`, which the gateway uses):
 * an image's absolute path or a `file:` URL in quotes, in `url(…)` or as an unquoted attribute. A link (`href="/docs"`) or a
 * string (`'/'`) is no image. Past a closing quote it looks further only when a comment came first, as T3 does.
 */
function namesAFile(html: string): boolean {
  for (const { 0: opening, 1: quote, index } of html.matchAll(OPENS)) {
    const from = index + opening.length;
    if (!quote) {
      UNQUOTED.lastIndex = from;
      if (A_FILE.test(UNQUOTED.exec(html)?.[0] ?? "")) return true;
      continue;
    }
    for (let end = html.indexOf(quote, from); end !== -1 && end - from < REACH; end = html.indexOf(quote, end + 1)) {
      const inside = html.slice(from, end);
      if (/[\r\n]/.test(inside)) break;
      if (A_FILE.test(inside)) return true;
      if (!inside.includes("<!--")) break;
    }
  }
  return false;
}

/** Why a call naming a machine, a project or a thread other than this one may not run here; checked at every depth. */
function otherReference(value: unknown, ownThreadId: string | undefined): string | null {
  if (!value || typeof value !== "object") return null;
  for (const [key, held] of Object.entries(value)) {
    // A schema the bot writes for an answer, and a thread of review comments on GitHub, aren't T3's.
    if (held === undefined || key === "outputSchema" || key === "reviewThreadId") continue;
    const kind = /(environment|project|thread)_?ids?$/i.exec(key)?.[1]?.toLowerCase();
    if (kind === "environment") return OTHER_MACHINES;
    if (kind === "project") return THIS_THREAD_ONLY;
    if (kind === "thread") {
      for (const id of Array.isArray(held) ? held : [held])
        if (typeof id !== "string" || ownThreadId === undefined || id !== ownThreadId) return THIS_THREAD_ONLY;
    } else {
      const refused = otherReference(held, ownThreadId);
      if (refused) return refused;
    }
  }
  return null;
}

/** What a session that reaches T3 itself may not pass to a tool it may call. */
function directVerdict(name: string, input: Input, ownThreadId: string | undefined): string | null {
  const refused = otherReference(input, ownThreadId);
  if (refused) return refused;
  if ((name === "list_scheduled_tasks" || name === "schedule_task") && input.scheduledTaskId !== undefined)
    return name === "schedule_task"
      ? "While Kinbot isolates bots, a routine here can only be made, in this thread: leave scheduledTaskId out."
      : "While Kinbot isolates bots, list this project's routines: leave scheduledTaskId out.";
  if (name === "html_preview" || name === "html_render") {
    // T3 opens the file, and every image the page names on this machine, as the owner, outside the sandbox.
    if (input.path !== undefined || typeof input.html !== "string" || namesAFile(input.html))
      return "While Kinbot isolates bots, a page here is inline html that names no file on this machine: put images in as data: URLs.";
  }
  if ([...PULL_REQUEST_TOOLS, ...DIRECT_ONLY].includes(name) && REPOSITORY_ARGS.some((key) => input[key] !== undefined))
    return "While Kinbot isolates bots, T3's pull request tools reach only this project's repository: leave repository, host and url out.";
  return null;
}

/**
 * Why a call has to stay out, or null when it may run. `relayed`: the session's T3 tools go through the gateway, which checks whose
 * each thing is; without it, a call may act only on this thread on this machine. A routine that posts here runs in this sandboxed
 * session, while a routine in another thread or project, a queued message or an answer sent elsewhere would be run by an agent
 * outside the sandbox.
 */
export function t3ToolVerdict(
  tool: string,
  input: Input,
  ownThreadId: string | undefined,
  relayed = false,
): string | null {
  // Only the exact name passes: a tool reached another way (`tool_call`, which runs any of T3's by name) is one more name to refuse.
  if (!tool.startsWith(PREFIX)) return NOT_ALLOWED;
  const name = tool.slice(PREFIX.length);
  if (RELAYED_ONLY.includes(name) && !relayed)
    return "While Kinbot isolates bots, T3's tools can't start a helper or message another conversation from this one. Do the work here, with your own subagents.";
  if (!(relayed ? RELAYED : DIRECT).has(name)) return NOT_ALLOWED;
  // Strict on shape: T3 may read `"false"` or `""` its own way, so only the exact values below pass.
  if (input.environmentId !== undefined) return OTHER_MACHINES;
  if (name === "schedule_task") {
    const bind = input.bindToCurrentThread;
    if ((bind !== undefined && bind !== true) || (input.projectId !== undefined && bind !== true))
      return "While Kinbot isolates bots, a routine can only post in this thread: set bindToCurrentThread to true.";
    if (input.scheduledTaskId !== undefined && input.prompt !== undefined)
      return "While Kinbot isolates bots, a routine's prompt can't be changed: delete it and create it again in this thread.";
    // Without the gateway nothing says whose a routine or a project is: the direct checks refuse both.
    if (relayed) return null;
  }
  if (name === "t3_queue" || name === "t3_pending_request") {
    if (input.threadId !== undefined && input.threadId !== ownThreadId)
      return "While Kinbot isolates bots, this works only on this thread: leave threadId out.";
  }
  // T3's other browser profiles are the owner's, with the owner's sign-ins.
  if (name === "preview_open" && input.profileId !== undefined)
    return "While Kinbot isolates bots, the preview browser opens only in its default profile: leave profileId out.";
  return relayed ? null : directVerdict(name, input, ownThreadId);
}

type HookEvent = { tool_name?: unknown; tool_input?: unknown; mcp_server?: { name?: unknown } };

/** The server a call is to: as Claude says it, or by the tool's name. Empty when it is every server's (a list of resources). */
export function serverOf(event: HookEvent): string {
  if (typeof event.mcp_server?.name === "string") return event.mcp_server.name;
  const named = /^mcp__(.+?)__/.exec(String(event.tool_name ?? ""))?.[1];
  const asked = (event.tool_input as { server?: unknown } | null | undefined)?.server;
  return named ?? (typeof asked === "string" ? asked : "");
}

const ASK_MS = 5_000;
const NOT_ASKED =
  "Kinbot didn't say whether this tool may run now. Carry on without it, or try again in a few seconds.";
/** Why the gateway keeps this call out, or null. A gateway that is restarting is asked again for a while. */
async function askGateway(configFile: string, event: HookEvent, threadId: string): Promise<string | null> {
  const server = serverOf(event);
  const { url, headers } = JSON.parse(readFileSync(configFile, "utf8")).mcpServers.bot;
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: OUTSIDE_METHOD, params: { server, threadId } });
  const until = Date.now() + ASK_MS;
  for (;;) {
    try {
      const answer = await fetch(url, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body,
        signal: AbortSignal.timeout(Math.max(1, until - Date.now())),
      });
      const refused = ((await answer.json()) as { result?: { refused?: unknown } }).result?.refused;
      return refused === null ? null : typeof refused === "string" ? refused : NOT_ASKED;
    } catch {
      if (Date.now() + 500 > until) return NOT_ASKED;
      await new Promise((next) => setTimeout(next, 500));
    }
  }
}

/** The session waits for this at its start. */
const MEMORY_MS = 6_000;
/** The owner's part of the memory, for a conversation's key. A gateway that is restarting is asked again for a while; null without an answer. */
async function askMemory(configFile: string, conversation: string, threadId: string, source: string) {
  const { url, headers } = JSON.parse(readFileSync(configFile, "utf8")).mcpServers.bot;
  const params = { conversation, threadId, source };
  const until = Date.now() + MEMORY_MS;
  for (;;) {
    try {
      const answer = await fetch(url, {
        method: "POST",
        headers: { authorization: headers.Authorization, "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: OWN_MEMORY_METHOD, params }),
        signal: AbortSignal.timeout(Math.max(1, until - Date.now())),
      });
      const said = ((await answer.json()) as { result?: { text?: unknown } }).result?.text;
      if (typeof said === "string") return said;
    } catch {
      // Asked again below.
    }
    if (Date.now() + 500 > until) return null;
    await new Promise((next) => setTimeout(next, 500));
  }
}

async function main() {
  let text = "";
  for await (const chunk of process.stdin) text += chunk;
  if (process.argv[2] === "--memory") {
    const source = String((JSON.parse(text) as { source?: unknown }).source ?? "");
    const { KINBOT_CONVERSATION = "", T3CODE_THREAD_ID = "" } = process.env;
    const said = await askMemory(process.argv[3]!, KINBOT_CONVERSATION, T3CODE_THREAD_ID, source);
    process.stdout.write(said === null ? OWN_MEMORY_MISSING : said && context(said), () => process.exit(0));
    return;
  }
  const event = JSON.parse(text) as HookEvent;
  if (process.argv[2] === "--outside") {
    const refused = await askGateway(process.argv[3]!, event, process.env.T3CODE_THREAD_ID ?? "");
    if (!refused) process.exit(0);
    process.stderr.write(`${refused}\n`);
    process.exit(2);
  }
  const input =
    event.tool_input && typeof event.tool_input === "object" && !Array.isArray(event.tool_input)
      ? (event.tool_input as Input)
      : {};
  const reason = t3ToolVerdict(
    String(event.tool_name ?? ""),
    input,
    process.env.T3CODE_THREAD_ID || undefined,
    process.env.KINBOT_T3_TOOLS === "1", // Set by the wrapper
  );
  if (reason) {
    process.stderr.write(`${reason}\n`);
    process.exit(2);
  }
}

const self = (() => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (self)
  main().catch((error) => {
    process.stderr.write(`kinbot guard: ${error instanceof Error ? error.message : error}\n`);
    process.exit(2);
  });
