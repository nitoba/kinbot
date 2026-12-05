// fork: what the chat list can do to a bot's chats. Every action is a T3 command on the thread itself,
// so the chats are T3's (they show in T3 Code too) and Kinbot stores nothing extra about them.
import { archiveThread, selectThread, useApp } from "../../store";
import { forgetThreadCopy, threadArrives } from "../../store/threadsSlice";
import { chatModelSelection } from "../routines";
import { t3, threadTarget, uuid } from "../t3";
import type { Bot } from "../types";
import { applyAccessLevel } from "./accessActions";
import { botOfProject, botRuntimeMode } from "./access";
import { CHAT_TAG, NEW_CHAT_TITLE } from "./chats";

const ACTOR = { createdBy: "user", creationSource: "web" } as const;

/**
 * A new chat with the bot: a fresh thread in its project, with the chat's model and access, tagged
 * as a chat, then opened. The bot's identity, instructions and memory live in its folder, so every
 * chat of the same bot starts with them.
 */
export async function createChat(bot: Bot) {
  if (!bot.projectId) throw new Error(`${bot.name} has no T3 project yet.`);
  const threadId = uuid();
  await t3.dispatch(
    {
      type: "thread.create",
      ...ACTOR,
      threadId,
      projectId: bot.projectId,
      title: NEW_CHAT_TITLE,
      modelSelection: chatModelSelection(bot),
      runtimeMode: botRuntimeMode(bot, useApp.getState().settings),
      interactionMode: "default",
      branch: null,
      worktreePath: null,
    },
    { timeoutMs: 30_000 },
  );
  await t3.dispatch({ type: "thread.tag.set", threadId, tag: CHAT_TAG, tagged: true });
  // The mode above came from what this page knew (maybe a stale tab, maybe a level changed while it was created):
  // the gateway applies the saved level to the new chat, one change at a time.
  await applyAccessLevel(bot.slug);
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
 * Archive or reopen a thread. The gateway leaves archived threads alone when a level changes, so a reopened one catches
 * up here: its mode is set BEFORE it is unarchived (a failed write leaves it archived, never live at the old level),
 * and the gateway then applies the saved level once more in case it changed meanwhile.
 */
export async function setThreadArchived(threadId: string, archived: boolean) {
  if (archived || threadTarget(threadId).environmentId) return archiveThread(threadId, archived); // another machine's threads aren't this app's bots'
  const state = useApp.getState();
  const bot = botOfProject(state.bots, (state.archivedThreads[threadId] ?? state.threads[threadId])?.projectId);
  if (bot) {
    await t3.dispatch({
      type: "thread.runtime-mode.set",
      threadId,
      runtimeMode: botRuntimeMode(bot, state.settings),
    });
  }
  await archiveThread(threadId, archived);
  if (bot) await applyAccessLevel(bot.slug);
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
