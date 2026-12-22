// (#296) A routine's check as tools on the Bots' own MCP server ("bot"): the bot writes it when it makes or changes a routine
// that only needs to run when something is new. Only the routine's own bot may write, read or remove its check.
import { checkable, type RoutineGate } from "./routine-gate.mts";
import type { RoutineTask } from "./routine-history.mts";
import type { BotRef, McpAuth } from "./vault-mcp.mts";
import { THREAD_ID_HELP } from "./vault-mcp.mts";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };
type ToolArgs = Record<string, unknown>;

const threadIdProp = {
  type: "string",
  description: THREAD_ID_HELP,
};
const routineIdProp = { type: "string", description: "The routine's id from T3's list_scheduled_tasks." };

export const ROUTINE_CHECK_TOOLS = [
  {
    name: "routine_check_set",
    title: "Give a routine a check that runs first",
    description: [
      "Write the small check a routine runs before it calls the AI, so a run with nothing new costs nothing and tells nobody.",
      "Use it when a routine only matters when something changed (new email, a new post, a price that moved). Daily and interval routines only.",
      "The script runs with /bin/sh about a minute and a half before each run, for at most 45 seconds, inside your isolation: your folder is the working folder (keep what it last saw there, e.g. .bot/checks/<name>.json), the network is there, the Vault and the rest of the computer are not. $KINBOT_SINCE is when the routine last ran.",
      'Its last line of output must be JSON: {"new": true, "summary": "3 new emails"} to run the routine, or {"new": false} to skip this run. Anything else, a non-zero exit or a timeout runs the routine anyway.',
      "The person sees `says` (one plain sentence: what it checks, as a question) and can turn the check off.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        routineId: routineIdProp,
        threadId: threadIdProp,
        says: {
          type: "string",
          description:
            'The check in the person\'s words, one question: "Is there new email in the inbox or a new event since last time?"',
        },
        script: { type: "string", description: "The shell script, at most 8 KB. Never passwords, keys or tokens." },
      },
      required: ["routineId", "threadId", "says", "script"],
    },
  },
  {
    name: "routine_check_read",
    title: "Read a routine's check",
    description:
      "Read the check a routine runs first (what it says, its script, whether the person has it on), or null.",
    inputSchema: {
      type: "object",
      properties: { routineId: routineIdProp, threadId: threadIdProp },
      required: ["routineId", "threadId"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "routine_check_clear",
    title: "Remove a routine's check",
    description: "Remove a routine's check: every run calls the AI again.",
    inputSchema: {
      type: "object",
      properties: { routineId: routineIdProp, threadId: threadIdProp },
      required: ["routineId", "threadId"],
    },
  },
];

const toolJson = (value: unknown): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(value) }] });
const toolError = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });

export function createRoutineCheckTools({
  gate,
  tasks,
  ownerOf,
  wrote,
  log = () => {},
}: {
  gate: RoutineGate;
  /** T3's routines as last seen. */
  tasks: () => RoutineTask[];
  /** The slug of the bot a routine belongs to, or null. */
  ownerOf: (task: RoutineTask) => Promise<string | null>;
  /** The bot is writing what runs before a routine: whose the routine is from now on. Throws when that can't be recorded. */
  wrote?: (taskId: string, bot: string, auth: McpAuth | undefined) => Promise<void>;
  log?: (line: string) => void;
}) {
  return async function callRoutineCheckTool(
    name: string,
    args: ToolArgs = {},
    context: { botFor?: (threadId: unknown) => Promise<BotRef>; auth?: McpAuth } = {},
  ): Promise<ToolResult> {
    try {
      if (!context.botFor) return toolError("Routine checks need a Bot's threadId.");
      const bot = await context.botFor(args.threadId);
      const id = typeof args.routineId === "string" ? args.routineId : "";
      const task = tasks().find((entry) => entry.id === id);
      if (!task) return toolError("No routine with that id. List them with list_scheduled_tasks.");
      if ((await ownerOf(task)) !== bot.slug) return toolError("That routine isn't yours.");
      switch (name) {
        case "routine_check_set": {
          if (!checkable(task))
            return toolError(
              "Only a daily or interval routine can have a check: a once or webhook routine runs as asked.",
            );
          await wrote?.(id, bot.slug, context.auth);
          const saved = await gate.setCheck(id, bot.slug, args.says, args.script);
          log(`routine: ${bot.slug} wrote a check for ${id}`);
          return toolJson({ says: saved.says, on: saved.on });
        }
        case "routine_check_read":
          return toolJson(gate.check(id));
        case "routine_check_clear":
          await gate.clearCheck(id);
          log(`routine: ${bot.slug} removed the check of ${id}`);
          return toolJson({ removed: true });
        default:
          return toolError(`Unknown tool ${name}`);
      }
    } catch (error) {
      return toolError(String((error as { message?: unknown } | null | undefined)?.message ?? error));
    }
  };
}
