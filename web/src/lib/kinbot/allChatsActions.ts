// What the All chats page does to chats, one or many. Each is the bot chat list's own action (chatActions), run
// for every row; `runBulk` keeps one refusal from stopping the rest and says which ones failed.
import { markThreadRead, useApp } from "../../store";
import type { Bot } from "../types";
import { runBulk, type AllChatRow, type BulkResult } from "./allChats";
import { archiveChat, deleteChat, pinChat } from "./chatActions";
import { t } from "../i18n.ts";

function botOf(row: AllChatRow): Bot {
  const bot = useApp.getState().bots[row.slug];
  if (!bot) throw new Error(t("allChats.botGone", { name: row.botName }));
  return bot;
}

const each = (rows: readonly AllChatRow[], action: (row: AllChatRow) => Promise<unknown>): Promise<BulkResult> => {
  const byId = new Map(rows.map((row) => [row.threadId, row]));
  return runBulk([...byId.keys()], (threadId) => action(byId.get(threadId)!));
};

export const archiveRows = (rows: readonly AllChatRow[]) =>
  each(rows, (row) => archiveChat(botOf(row), row.threadId, true));
export const reopenRows = (rows: readonly AllChatRow[]) =>
  each(rows, (row) => archiveChat(botOf(row), row.threadId, false));
export const deleteRows = (rows: readonly AllChatRow[]) => each(rows, (row) => deleteChat(botOf(row), row.threadId));
export const pinRows = (rows: readonly AllChatRow[], pinned: boolean) =>
  each(rows, (row) => pinChat(row.threadId, pinned));
export const readRows = (rows: readonly AllChatRow[]) => each(rows, (row) => markThreadRead(row.threadId));
