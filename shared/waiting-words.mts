// fork: what a bot is waiting for, in the words of the approval card ("wants to run a command"). The gateway's push
// and the page's own notification both say it, so both read this one table.
const WORDS: Record<string, string> = {
  command: "Wants to run a command",
  "file-change": "Wants to change files",
  "file-read": "Wants to read files",
  permission: "Wants to use a tool",
  "mcp-elicitation": "Wants to use a connected app",
  user_input: "Has a question for you",
};

/** The body of a "waiting" notice for T3's pending request; a kind with no words says only that the bot waits. */
export function waitingBody(request: unknown): string {
  const kind = request && typeof request === "object" ? (request as { kind?: unknown }).kind : undefined;
  return (typeof kind === "string" && WORDS[kind]) || "Waiting for you";
}
