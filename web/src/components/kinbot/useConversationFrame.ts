// What Chat.tsx needs to know to draw a bot's chat the way frames 01 and 02 do, worked out in one place so the
// upstream file keeps one call. A conversation "wears the frame" when it is the bot's own chat (its main thread or a
// chat tagged as the bot's) on its own page, not a side chat and not a subagent's thread.
import { useEffect, useMemo } from "react";
import { t } from "../../lib/i18n.ts";
import { isBotChat } from "../../lib/kinbot/chats";
import { wroteSomething } from "../../lib/kinbot/workLog.ts";
import { claimLoadError, hasMessages } from "../../lib/kinbot/loadError";
import type { ThreadData } from "../../store/context";
import type { Bot, ThreadShell } from "../../lib/types";

export function useConversationFrame({
  bot,
  threadId,
  embedded,
  shell,
  data,
  activeRunId,
}: {
  bot: Bot;
  threadId: string | null | undefined;
  embedded: boolean;
  shell: ThreadShell | undefined;
  data: ThreadData | undefined;
  activeRunId: string | null;
}) {
  const main = !threadId || threadId === bot.mainThreadId;
  const botChat = !!shell && isBotChat(bot, shell);
  /** The breadcrumb header (a phone: the chat's own title), the step timeline, the states and the queue in line. */
  // A chat T3 hasn't described yet is taken for the bot's own (nearly all are): its head is there from the start.
  const frame = !embedded && (main || botChat || !shell);
  const items = data?.items;
  const { loaded, runHasMessage } = useMemo(() => {
    const list = Object.values(items ?? {});
    return {
      loaded: hasMessages({ items: items ?? {} }),
      runHasMessage: !!activeRunId && list.some((item) => item.runId === activeRunId && wroteSomething(item)),
    };
  }, [items, activeRunId]);
  /** T3 failed to open it and there is nothing to show: "Couldn't load this chat" takes the page. */
  const loadFailed = !!data?.loadError && !loaded;
  // While the page can show that state, the store leaves the failure to it instead of a toast.
  useEffect(() => (threadId && frame ? claimLoadError(threadId) : undefined), [threadId, frame]);
  return {
    frame,
    loadFailed,
    /** The bot's chat was put away: the archived bar takes the composer's place. */
    archived: !embedded && botChat && !main && !!shell?.archivedAt,
    /** The run in progress has written already: its message wears the timeline, not the live block. */
    runHasMessage,
    composerHint: !data?.loaded
      ? t("chat.hint.loading")
      : loadFailed
        ? t("chat.hint.failed")
        : !loaded
          ? t("chat.hint.message", { bot: bot.name })
          : t("chat.hint.reply", { bot: bot.name }),
  };
}
