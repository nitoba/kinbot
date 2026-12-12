// What the chat list can do to a bot's chats. A chat is a T3 thread (it shows in T3 Code too) and Kinbot stores
// nothing extra about it. Creating and reopening go through the gateway, which owns the bot's access level.
import { forgetChatAside } from "./composerField";
import { archiveThread, selectThread, useApp } from "../../store";
import { forgetThreadCopy, reconcileThread, threadArrives } from "../../store/threadsSlice";
import { api } from "../api";
import { t3, threadTarget, uuid } from "../t3";
import type { Bot } from "../types";
import { botOfProject } from "./access";
import { botDefaultModel } from "./botModel";
import { forgetChatLinks } from "./chatLinks";
import { forgetChatTitle, markNamedByHand } from "./chatTitles";
import { dropToReadOf } from "./toRead";
import { isBotChat, NEW_CHAT_TITLE, titleFromMessage } from "./chats";
import { t } from "../i18n.ts";

/**
 * A new chat with the bot, created by the gateway at the bot's access level as it is now and tagged as a chat, then
 * opened. A chat that can't be created is never opened. The bot's identity, instructions and memory live in its folder,
 * so every chat of the same bot starts with them.
 */
export async function createChat(bot: Bot) {
  const threadId = await makeChat(bot);
  selectThread(bot, threadId);
  return threadId;
}

/** The new chat, made and on this device, without opening it. */
export async function makeChat(bot: Bot) {
  if (!bot.projectId) throw new Error(t("chatActions.noProject", { name: bot.name }));
  const threadId = await createChatOnce(bot);
  if (!(await threadArrives(threadId))) throw new Error(t("chatActions.notArrived"));
  return threadId;
}

/**
 * The id a chat creation was asked under, kept until the gateway answers for good. A creation whose answer was lost may
 * have made the thread; asking again under the same id finishes that thread instead of making a second one.
 */
const creating = new Map<string, string>();

async function createChatOnce(bot: Bot) {
  const asked = creating.get(bot.slug) ?? uuid();
  creating.set(bot.slug, asked);
  try {
    const { threadId } = await api.createBotChat(bot.slug, botDefaultModel(bot), asked); // (#71) The bot's default, not the main chat's current model;
    creating.delete(bot.slug);
    return threadId;
  } catch (error) {
    const { status, threadId } = error as { status?: number; threadId?: string };
    // A refusal (4xx) made nothing, so the next try starts over. Anything else may have made the thread.
    if (status !== undefined && status >= 400 && status < 500) creating.delete(bot.slug);
    else if (threadId) creating.set(bot.slug, threadId);
    throw error;
  }
}

/**
 * Gives a chat a name. `hand` (the default): the person's, and nothing renames it again (#293, the gateway keeps whose it is);
 * `auto`: the one made from the first message, which a bot may replace once.
 */
export async function renameChat(threadId: string, title: string, by: "hand" | "auto" = "hand") {
  const clean = title.replace(/\s+/g, " ").trim();
  if (!clean) throw new Error(t("chatActions.needsName"));
  if (by === "hand") await markNamedByHand(threadId);
  await t3.dispatch({ type: "thread.metadata.update", threadId, title: clean.slice(0, 120) });
}

const named = new Set<string>();

/**
 * Names a chat after its first message, the way chat apps do, once: only a bot's chat still called "New chat", so a name
 * the user chose is kept. `made`: the caller just created the chat, whose shell may not be on this device yet.
 */
export async function nameNewChat(slug: string, threadId: string, text: string, made = false) {
  const title = titleFromMessage(text);
  if (title === NEW_CHAT_TITLE || named.has(threadId)) return;
  if (!made) {
    const { bots, threads } = useApp.getState();
    const bot = bots[slug];
    const shell = threads[threadId];
    if (!bot || !shell || !isBotChat(bot, shell) || (shell.title && shell.title !== NEW_CHAT_TITLE)) return;
  }
  named.add(threadId);
  // A name that doesn't arrive leaves "New chat", which the user can change; the next message tries again.
  await renameChat(threadId, title, "auto").catch(() => named.delete(threadId));
}

export async function pinChat(threadId: string, pinned: boolean) {
  await t3.dispatch({ type: pinned ? "thread.pin" : "thread.unpin", threadId });
}

/**
 * Archive or reopen a thread. A bot's own chat, main conversation included, is reopened by the gateway, which sets the bot's access level on it
 * before it unarchives it (a failed write leaves it archived, never live at the wrong level). Any other thread, such as
 * the user's own T3 conversation in an adopted bot's project, is archived and unarchived as it always was.
 */
export async function setThreadArchived(threadId: string, archived: boolean) {
  if (archived || threadTarget(threadId).environmentId) return archiveThread(threadId, archived); // another machine's threads aren't this app's bots'
  const state = useApp.getState();
  const thread = state.archivedThreads[threadId] ?? state.threads[threadId];
  const bot = botOfProject(state.bots, thread?.projectId);
  // The bot's main conversation is reopened by the gateway too: it is the bot's, and it is the one a bot works in.
  if (!bot || !thread || !(thread.id === bot.mainThreadId || isBotChat(bot, thread)))
    return archiveThread(threadId, archived);
  await api.reopenBotChat(bot.slug, threadId);
  await reconcileThread(threadId);
}

/**
 * A chat that goes away (archived or deleted) stops being the open one: you land on the bot's main conversation. From a
 * page (All chats) nothing is open, so only the remembered chat is cleared and the page stays.
 */
function leaveChat(bot: Bot, threadId: string) {
  if (useApp.getState().selectedThreadId !== threadId) return;
  if (useApp.getState().page) useApp.setState({ selectedThreadId: null });
  else selectThread(bot, bot.mainThreadId ?? threadId);
}

/** Archive or reopen. Archiving the chat you're in sends you back to the bot's main conversation. */
export async function archiveChat(bot: Bot, threadId: string, archived: boolean) {
  await setThreadArchived(threadId, archived);
  if (archived) leaveChat(bot, threadId);
}

/** Deletes an archived chat from T3 for good. Open chats must be archived first. */
export async function deleteChat(bot: Bot, threadId: string) {
  const thread = useApp.getState().threads[threadId] ?? useApp.getState().archivedThreads[threadId];
  if (!thread?.archivedAt) throw new Error(t("chatActions.archiveFirst"));
  await removeChat(bot, threadId);
}

/**
 * Deletes a chat that is still open, the phone menu's "Delete…" (frame J41DrP): T3 deletes archived threads, so the chat
 * is archived first, under the same confirmation. A chat that can't be archived is left as it was.
 */
export async function deleteOpenChat(bot: Bot, threadId: string) {
  await setThreadArchived(threadId, true);
  await removeChat(bot, threadId);
}

async function removeChat(bot: Bot, threadId: string) {
  await t3.dispatch({ type: "thread.delete", threadId });
  forgetThreadCopy([threadId]);
  forgetChatAside([threadId]); // (#227) the draft a question put aside
  // The shell stream only reports live threads, so the archived copy is dropped here.
  useApp.setState((state) => {
    const { [threadId]: _archived, ...archivedThreads } = state.archivedThreads;
    const { [threadId]: _live, ...threads } = state.threads;
    return { archivedThreads, threads };
  });
  leaveChat(bot, threadId);
  void forgetChatLinks(threadId); // (#65) No "Continued in" to a chat that is gone
  forgetChatTitle(threadId); // (#293)
  void dropToReadOf(threadId); // (#292) Nothing to read in a chat that is gone
}
