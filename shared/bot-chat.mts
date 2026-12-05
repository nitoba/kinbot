// fork: which threads are a bot's own chats. The web app lists them and the gateway applies a bot's access level to
// them, so both read this one rule. A thread in a bot's project that isn't one of these (an adopted bot's project holds
// the user's own T3 conversations) is not the bot's to list or to change.

export const CHAT_TAG = "kinbot:chat";
export const NEW_CHAT_TITLE = "New chat";

export type BotChatBot = { projectId?: string | null; mainThreadId?: string | null };
export type BotChatThread = {
  id: string;
  projectId?: string | null;
  tags?: readonly string[] | null;
  lineage?: { parentThreadId?: string | null; sideChat?: boolean; workflowStep?: boolean } | null;
};

/** A chat this fork created: a tagged, top-level thread of the bot's project, never a side chat or a workflow step. */
export function isTaggedBotChat(bot: BotChatBot, thread: BotChatThread) {
  return (
    !!bot.projectId &&
    thread.projectId === bot.projectId &&
    thread.id !== bot.mainThreadId &&
    !thread.lineage?.parentThreadId &&
    thread.lineage?.sideChat !== true &&
    thread.lineage?.workflowStep !== true &&
    (thread.tags ?? []).includes(CHAT_TAG)
  );
}
