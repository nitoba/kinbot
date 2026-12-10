// What the collapsed sidebar's hover card says about a bot (Guide · Sidebar): the line under its name (role, model,
// access), what waits on the user, its latest activity and its counts. All of it is read from the thread shells and the
// loaded thread items; a part with no source is left out rather than guessed. The card's own motion is sidebar.css.
import {
  effectiveAccessLevel,
  globalRuntimeMode,
  parseAccessLevel,
} from "../../../../shared/access-level.mts";
import type { Bot, ModelSelection, Provider, ThreadShell, TurnItem } from "../types.ts";
import { requestQuestions, type Question } from "../runtimeRequests.ts";
import { botChats, type ChatThread } from "./chats.ts";
import { accessLabel } from "./accessWords.ts";
import { modelChip } from "./chatStatus.ts";
import { requestInfo, requestKindOf, sameRequest } from "./needsYou.ts";

type Shell = ChatThread &
  Partial<
    Pick<
      ThreadShell,
      | "status"
      | "activityRunStatus"
      | "pendingRuntimeRequest"
      | "latestRunStartedAt"
      | "latestRunCompletedAt"
      | "modelSelection"
    >
  >;

/** "Code · GPT-5 · Auto-review": the bot's role, the model of its main conversation and the access it works at. */
export function peekMeta(
  bot: Pick<Bot, "label" | "accessLevel" | "mainThreadId">,
  threads: Record<string, { modelSelection?: ModelSelection | null }>,
  providers: readonly Provider[],
  settings: { autoReview?: boolean } | null | undefined,
): string {
  const main = bot.mainThreadId ? threads[bot.mainThreadId] : undefined;
  const access = accessLabel(effectiveAccessLevel(parseAccessLevel(bot.accessLevel), globalRuntimeMode(settings)));
  return [bot.label, modelChip(main?.modelSelection, providers), access].filter(Boolean).join(" · ");
}

export type PeekAsk = {
  threadId: string;
  chatTitle: string;
  requestId: string;
  kind: "question" | "approval";
  /** The question, or what the bot wants to do, once its thread is loaded. */
  title: string | null;
  /**
   * The answers the card can send itself: one single-choice question with a few short options. `itemId` and
   * `questions` name the question's draft (lib/questionDrafts.ts), the one the chat's own card sends through.
   */
  quick: {
    itemId: string;
    questions: Question[];
    questionId: string;
    options: { label: string; value: string }[];
  } | null;
  /** How many requests are waiting across the bot's chats. */
  count: number;
};

const MAX_QUICK = 3;
const MAX_QUICK_LABEL = 24;

/** The first request waiting on the user, across the bot's chats (the main one first). */
export function peekAsk(
  bot: Pick<Bot, "projectId" | "mainThreadId">,
  threads: Record<string, Shell>,
  data: Readonly<Record<string, { items?: Record<string, TurnItem> } | undefined>>,
): PeekAsk | null {
  const { main, open } = botChats(bot, threads);
  const waiting = [...(main ? [main] : []), ...open].filter((chat) => threads[chat.threadId]?.pendingRuntimeRequest);
  const first = waiting[0];
  const request = first && threads[first.threadId]?.pendingRuntimeRequest;
  if (!first || !request) return null;
  const items = data[first.threadId]?.items;
  const info = requestInfo(items, request.id);
  const kind = requestKindOf(request.kind);
  let quick: PeekAsk["quick"] = null;
  if (kind === "question" && items) {
    const item = Object.values(items).find(
      (candidate) => candidate.type === "user_input_request" && sameRequest(candidate, request.id),
    );
    const questions = item ? requestQuestions(item.questions) : [];
    const [only] = questions;
    if (
      item &&
      questions.length === 1 &&
      !only.multiSelect &&
      only.options.length > 0 &&
      only.options.length <= MAX_QUICK &&
      only.options.every((option) => option.label.length <= MAX_QUICK_LABEL)
    )
      quick = {
        itemId: item.id,
        questions,
        questionId: only.id,
        options: only.options.map((option) => ({ label: option.label, value: option.value ?? option.label })),
      };
  }
  return {
    threadId: first.threadId,
    chatTitle: first.title,
    requestId: request.id,
    kind,
    title: info?.title ?? null,
    quick,
    count: waiting.length,
  };
}

export type PeekActivity = { threadId: string; kind: "working" | "done" | "failed"; title: string; at: string | null };

const WORKING = new Set(["pending", "preparing", "queued", "starting", "running", "waiting"]);
const MAX_ACTIVITY = 3;

/** What the bot has been up to: chats working now (with their start), then the latest runs that ended. */
export function peekActivity(
  bot: Pick<Bot, "projectId" | "mainThreadId">,
  threads: Record<string, Shell>,
): PeekActivity[] {
  const { main, open } = botChats(bot, threads);
  const rows = [...(main ? [main] : []), ...open];
  const working: PeekActivity[] = [];
  const ended: PeekActivity[] = [];
  for (const row of rows) {
    const shell = threads[row.threadId];
    if (!shell || shell.pendingRuntimeRequest) continue;
    const status = shell.activityRunStatus ?? shell.status ?? "idle";
    if (WORKING.has(status))
      working.push({ threadId: row.threadId, kind: "working", title: row.title, at: shell.latestRunStartedAt ?? null });
    else if (shell.latestRunCompletedAt)
      ended.push({
        threadId: row.threadId,
        kind: status === "failed" ? "failed" : "done",
        title: row.title,
        at: shell.latestRunCompletedAt,
      });
  }
  ended.sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
  return [...working, ...ended].slice(0, MAX_ACTIVITY);
}

/** "3m 12s": how long a run has been going. */
export function elapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

const part = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export type PeekCount = { id: "chats" | "routines" | "memories"; text: string };

/** The counts under the activity: only the ones with something to say. */
export function peekCounts(chats: number, routines: number, memories: number | null): PeekCount[] {
  const all: (PeekCount | null)[] = [
    chats > 0 ? { id: "chats", text: part(chats, "chat", "chats") } : null,
    routines > 0 ? { id: "routines", text: part(routines, "routine", "routines") } : null,
    memories !== null && memories > 0 ? { id: "memories", text: part(memories, "memory", "memories") } : null,
  ];
  return all.filter((count) => count !== null);
}
