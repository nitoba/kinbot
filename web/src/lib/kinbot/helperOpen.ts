// Opening a helper's own conversation: what clicking a helper does today. The team card calls `onOpen(subagentId)`; the
// panel of part 2 of issue #220 replaces this by passing its own `onOpen`, and nothing in the card changes.
import { botReferenceKey, selectThread } from "../../store";
import { threadKey } from "../t3";
import { threadLink, type ThreadTarget } from "../threadFamily";
import type { Bot, Machine } from "../types";

/** Threads on machines the gateway reaches (Settings › Machines) open inside the app; others hand off to T3. */
function opensInApp(target: ThreadTarget, machines: Machine[] | null | undefined) {
  if (target.kind === "local") return true;
  const machine = machines?.find((candidate) => candidate.environmentId === target.environmentId);
  return !!machine && machine.route !== "none";
}

/** The link a helper's card points to (so a middle click or "open in a new tab" works), or undefined without a thread. */
export function helperHref(bot: Bot, target: ThreadTarget | null, machines: Machine[] | null | undefined) {
  if (!target) return undefined;
  if (target.kind === "local")
    return `?bot=${encodeURIComponent(botReferenceKey(bot))}&thread=${encodeURIComponent(target.threadId)}`;
  return opensInApp(target, machines)
    ? `?bot=${encodeURIComponent(botReferenceKey(bot))}&environment=${encodeURIComponent(target.environmentId)}&thread=${encodeURIComponent(target.threadId)}`
    : threadLink(target);
}

/** Opens the helper's conversation: in the app when it can, else in T3 in a new tab. */
export function openHelperThread(bot: Bot, target: ThreadTarget, machines: Machine[] | null | undefined) {
  if (opensInApp(target, machines)) {
    selectThread(
      bot,
      target.kind === "remote"
        ? threadKey({ environmentId: target.environmentId, threadId: target.threadId })
        : target.threadId,
    );
    return;
  }
  window.open(threadLink(target), "_blank", "noreferrer");
}
