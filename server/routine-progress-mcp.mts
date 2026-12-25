// The per-routine progress notes as tools on the Bots' own MCP server ("bot"). T3 starts every
// routine run in a fresh session, so a routine that works in parts keeps one note it replaces
// whole between runs. The note lives in the Bot's own folder, so the tools never name a path.
import { readRoutineProgress, ROUTINE_PROGRESS_MAX_BYTES, saveRoutineProgress } from "./routine-progress.mts";
import type { BotRef, McpAuth } from "./vault-mcp.mts";
import { THREAD_ID_HELP } from "./vault-mcp.mts";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };
type ToolArgs = Record<string, unknown>;

const threadIdProp = {
  type: "string",
  description: THREAD_ID_HELP,
};
const routineIdProp = { type: "string", description: "The routine's id from T3's list_scheduled_tasks." };

/** The progress tools, listed beside the Vault and Projects tools on the same server. */
export const ROUTINE_PROGRESS_TOOLS = [
  {
    name: "routine_progress_read",
    title: "Read a routine's progress note",
    description:
      "Read the one progress note a routine keeps between runs: where its work stands and what is left. Read it at the start of a routine run before doing the work again. Returns null until a run saves one.",
    inputSchema: {
      type: "object",
      properties: { routineId: routineIdProp, threadId: threadIdProp },
      required: ["routineId", "threadId"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "routine_progress_save",
    title: "Replace a routine's progress note",
    description:
      "Replace a routine's whole progress note. An empty content clears it. Write where things stand and what is left as a position (\"handled up to #60\"), not a log of everything done; earlier runs' reports stay in the chat. At most 8 KB (about 2,000 tokens), and never passwords, keys or tokens (the Vault holds those).",
    inputSchema: {
      type: "object",
      properties: {
        content: {
          type: "string",
          description: `The whole note, Markdown, at most ${ROUTINE_PROGRESS_MAX_BYTES} bytes; an empty string clears it.`,
        },
        routineId: routineIdProp,
        threadId: threadIdProp,
      },
      required: ["content", "routineId", "threadId"],
    },
  },
];

const toolJson = (value: unknown): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(value) }] });
const toolError = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });

/** `context.botFor` comes from the bot MCP server; it is what scopes a note to its own Bot's folder. */
export function createRoutineProgressTools({
  log = (_line: string) => {},
  mayWrite = async () => true,
  ownDir = async () => null,
  saving = async (_auth, _note, save) => save(),
  place = async () => {},
}: {
  log?: (line: string) => void;
  /** Whether this call may write the routine's note, which its next run reads as its own: its author's or the server owner's may. */
  mayWrite?: (routineId: string, auth: McpAuth | undefined) => Promise<boolean>;
  /** Where the notes of the owner's own routines are for this call (own-memory.mts); null: with the bot's own files. */
  ownDir?: (auth: McpAuth | undefined) => Promise<string | null>;
  /** Runs the save of a note that goes with the bot's own files, and keeps that Kinbot made it (own-memory.mts, `commonNote`). */
  saving?: <T>(
    auth: McpAuth | undefined,
    note: { slug: string; routineId: string; content: string },
    save: () => Promise<T>,
  ) => Promise<T>;
  /** Puts a note back where this routine reads it, if it was saved while that couldn't be told (own-memory.mts, `placeNote`). */
  place?: (slug: string, routineId: string) => Promise<void>;
} = {}) {
  return async function callRoutineProgressTool(
    name: string,
    args: ToolArgs = {},
    context: { botFor?: (threadId: unknown) => Promise<BotRef>; auth?: McpAuth } = {},
  ): Promise<ToolResult> {
    try {
      if (!context.botFor) return toolError("Progress notes need a Bot's threadId.");
      const bot = await context.botFor(args.threadId);
      if (!bot.workspaceRoot) return toolError("This Bot has no folder to keep a progress note in.");
      const own = await ownDir(context.auth);
      switch (name) {
        case "routine_progress_read": {
          try {
            await place(bot.slug, String(args.routineId ?? ""));
          } catch {
            // The owner's own conversation reads it where it is; to any other, "no note" would be to start over.
            if (!own)
              return toolError(
                "This routine has a progress note, and Kinbot can't read it right now. Don't start the work over: try again in a minute.",
              );
          }
          const there = await readRoutineProgress({ botDir: bot.workspaceRoot, routineId: args.routineId });
          const kept = own ? await readRoutineProgress({ botDir: own, routineId: args.routineId }) : null;
          // The last one saved: a run with no key, or one of an older Kinbot, leaves its note in the bot's folder.
          return toolJson(kept?.progress && (kept.updatedAt ?? "") >= (there.updatedAt ?? "") ? kept : there);
        }
        case "routine_progress_save": {
          if (!(await mayWrite(String(args.routineId ?? ""), context.auth)))
            return toolError(
              "This routine isn't the person's you are working for, so its progress note stays as it is. Carry on without saving one.",
            );
          const { workspaceRoot } = bot;
          const save = () =>
            saveRoutineProgress({ botDir: own ?? workspaceRoot, routineId: args.routineId, content: args.content });
          const note = { slug: bot.slug, routineId: String(args.routineId ?? ""), content: String(args.content ?? "") };
          const saved = await (own ? save() : saving(context.auth, note, save));
          // Cleared, or it would be read again: the one in the bot's folder goes with it.
          if (own && !saved.progress)
            await saveRoutineProgress({ botDir: bot.workspaceRoot, routineId: args.routineId, content: "" });
          log(`routine: ${bot.slug} saved a progress note (${saved.bytes} bytes)`);
          return toolJson(saved);
        }
        default:
          return toolError(`Unknown tool ${name}`);
      }
    } catch (error) {
      return toolError(String((error as { message?: unknown } | null | undefined)?.message ?? error));
    }
  };
}
