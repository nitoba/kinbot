// fork: what the chat list can do to a bot's chats. A chat is a T3 thread (it shows in T3 Code too) and Kinbot stores
// nothing extra about it. Creating and reopening go through the gateway, which owns the bot's access level.
import { archiveThread, selectThread, useApp } from "../../store";
import { forgetThreadCopy, reconcileThread, threadArrives } from "../../store/threadsSlice";
import { api } from "../api";
import { chatModelSelection } from "../routines";
import { t3, threadTarget } from "../t3";
import type { Bot } from "../types";
import { botOfProject } from "./access";
import { isBotChat } from "./chats";

/**
 * A new chat with the bot, created by the gateway at the bot's access level as it is now and tagged as a chat, then
 * opened. A chat that can't be created is never opened. The bot's identity, instructions and memory live in its folder,
 * so every chat of the same bot starts with them.
 */
export async function createChat(bot: Bot) {
  if (!bot.projectId) throw new Error(`${bot.name} has no T3 project yet.`);
  const { threadId } = await api.createBotChat(bot.slug, chatModelSelection(bot));
  if (!(await threadArrives(threadId))) throw new Error("The new chat didn't reach this device. Try again.");
  selectThread(bot, threadId);
  return threadId;
}

export async function renameChat(threadId: string, title: string) {
  const clean = title.replace(/\s+/g, " ").trim();
  if (!clean) throw new Error("A chat needs a name.");
  await t3.dispatch({ type: "thread.metadata.update", threadId, title: clean.slice(0, 120) });
}

export async function pinChat(threadId: string, pinned: boolean) {
  await t3.dispatch({ type: pinned ? "thread.pin" : "thread.unpin", threadId });
}

/**
 * Archive or reopen a thread. A bot's own chat is reopened by the gateway, which sets the bot's access level on it
 * before it unarchives it (a failed write leaves it archived, never live at the wrong level). Any other thread, such as
 * the user's own T3 conversation in an adopted bot's project, is archived and unarchived as it always was.
 */
export async function setThreadArchived(threadId: string, archived: boolean) {
  if (archived || threadTarget(threadId).environmentId) return archiveThread(threadId, archived); // another machine's threads aren't this app's bots'
  const state = useApp.getState();
  const thread = state.archivedThreads[threadId] ?? state.threads[threadId];
  const bot = botOfProject(state.bots, thread?.projectId);
  if (!bot || !thread || !isBotChat(bot, thread)) return archiveThread(threadId, archived);
  await api.reopenBotChat(bot.slug, threadId);
  await reconcileThread(threadId);
}

/** Archive or reopen. Archiving the chat you're in sends you back to the bot's main conversation. */
export async function archiveChat(bot: Bot, threadId: string, archived: boolean) {
  await setThreadArchived(threadId, archived);
  if (archived && useApp.getState().selectedThreadId === threadId) selectThread(bot, bot.mainThreadId ?? threadId);
}

/** Deletes an archived chat from T3 for good. Open chats must be archived first. */
export async function deleteChat(bot: Bot, threadId: string) {
  const thread = useApp.getState().threads[threadId] ?? useApp.getState().archivedThreads[threadId];
  if (!thread?.archivedAt) throw new Error("Archive the chat before deleting it.");
  await t3.dispatch({ type: "thread.delete", threadId });
  forgetThreadCopy([threadId]);
  // The shell stream only reports live threads, so the archived copy is dropped here.
  useApp.setState((state) => {
    const { [threadId]: _archived, ...archivedThreads } = state.archivedThreads;
    const { [threadId]: _live, ...threads } = state.threads;
    return { archivedThreads, threads };
  });
  if (useApp.getState().selectedThreadId === threadId) selectThread(bot, bot.mainThreadId ?? threadId);
}
