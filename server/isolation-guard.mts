// The PreToolUse hook Claude runs before a bot calls one of T3's tools that can reach past this thread, while
// "Isolate bots from Kinbot's secrets" is on (docs/design/ISOLATION.md). The gateway copies this file next to the
// wrapper (`$KINBOT_HOME/bin`, read-only for bots) and the hook runs it with Kinbot's own runtime. It reads the hook's
// JSON on stdin and exits 2 with a reason to refuse the call; the command around it turns any other failure into 2 too.
// No imports beyond Node's: it runs from that copy.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** T3's tools the guard decides on; the rest of the escape tools are denied outright by the hardening. */
export const GUARDED_T3_TOOLS = [
  "schedule_task",
  "t3_queue",
  "t3_pending_request",
  "delegate_task",
  "t3_thread_send",
] as const;
/** The ones that run only in a session whose T3 tools go through the gateway, which checks them itself (`t3-tools-rules.mts`). */
const RELAYED_T3_TOOLS = ["delegate_task", "t3_thread_send"];

type Input = Record<string, unknown>;

/**
 * Why a call has to stay out, or null when it may run. Each guarded tool may act only on this thread on this machine:
 * a routine that posts here runs in this sandboxed session, while a routine in another thread or project, a queued
 * message or an answer sent elsewhere would be run by an agent outside the sandbox.
 */
export function t3ToolVerdict(
  tool: string,
  input: Input,
  ownThreadId: string | undefined,
  relayed = false,
): string | null {
  // Strict on shape: T3 may read `"false"` or `""` its own way, so only the exact values below pass.
  const name = tool.replace(/^mcp__t3-code__/, "");
  if (input.environmentId !== undefined) return "Other machines are out of reach while Kinbot isolates bots.";
  if (RELAYED_T3_TOOLS.includes(name))
    return relayed
      ? null
      : "While Kinbot isolates bots, T3's tools can't start a helper or message another conversation from this one. Do the work here, with your own subagents.";
  if (name === "schedule_task") {
    const bind = input.bindToCurrentThread;
    if ((bind !== undefined && bind !== true) || (input.projectId !== undefined && bind !== true))
      return "While Kinbot isolates bots, a routine can only post in this thread: set bindToCurrentThread to true.";
    if (input.scheduledTaskId !== undefined && input.prompt !== undefined)
      return "While Kinbot isolates bots, a routine's prompt can't be changed: delete it and create it again in this thread.";
    return null;
  }
  if (name === "t3_queue" || name === "t3_pending_request") {
    if (input.threadId !== undefined && input.threadId !== ownThreadId)
      return "While Kinbot isolates bots, this works only on this thread: leave threadId out.";
    return null;
  }
  return "This tool is not allowed while Kinbot isolates bots.";
}

async function main() {
  let text = "";
  for await (const chunk of process.stdin) text += chunk;
  const event = JSON.parse(text) as { tool_name?: unknown; tool_input?: unknown };
  const input = event.tool_input && typeof event.tool_input === "object" ? (event.tool_input as Input) : {};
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
