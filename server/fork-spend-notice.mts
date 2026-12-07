// fork: what the person is told when a cap speaks (issue #56): one push per transition, so the 80% warning and the pause
// each arrive once per period, and "Continue anyway" closes the notice that is still showing.
import { pauseReason, parseCapKey } from "../shared/spend-cap.mts";
import type { PushPayload } from "./push.mts";
import type { SpendNotice } from "./fork-spend.mts";

export type NoticeContext = {
  /** The bot a cap names, or the owner of the routine it names. */
  botName: (key: string) => Promise<{ slug: string; name: string } | null>;
  taskTitle: (taskId: string) => Promise<string | null>;
};

/** The push for a notice, without the bot's picture (the gateway adds it), or null when the cap is gone. */
export async function spendPush(
  notice: SpendNotice,
  ctx: NoticeContext,
): Promise<Pick<PushPayload, "title" | "body" | "tag" | "url" | "bot" | "kind"> | null> {
  const scope = parseCapKey(notice.key);
  if (!scope) return null;
  const bot = await ctx.botName(notice.key);
  const task = scope.kind === "routine" ? await ctx.taskTitle(scope.task) : null;
  const who = scope.kind === "routine" ? `${bot?.name ?? "Routine"} · ${task ?? "routine"}` : (bot?.name ?? scope.bot);
  const tag = `spend:${notice.key}`;
  const url = "/?page=needs";
  const common = { tag, url, ...(bot ? { bot: bot.slug } : {}) };
  if (notice.kind === "warned") return { title: `${who} is close to its limit`, body: notice.reason, ...common };
  // Its own tag: a stopped run must not replace the warning or the pause that may still be showing.
  if (notice.kind === "stopped")
    return {
      title: `${who}: a run was stopped`,
      body: `${notice.reason}. The bot keeps working.`,
      kind: "failed",
      ...common,
      tag: `${tag}:stopped`,
    };
  if (notice.kind === "paused") {
    return {
      title: `${who} is paused`,
      body: `${pauseReason(notice.cause)}. ${notice.reason}.`,
      kind: "waiting",
      ...common,
    };
  }
  return { title: `${who} is running again`, body: "Continued past the limit.", kind: "resolved", ...common };
}
