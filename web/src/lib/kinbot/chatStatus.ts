// What a bot's chats say about themselves (frames 01 and 02 of the Conversation screen): the live line under a
// chat's title, the line under the bot's name, the conversation's model chip. Everything here reads the thread shells
// the app already holds (status, pending request, last activity); a line that has no source is not drawn.
import { t } from "../i18n.ts";
import { getTriggerDisplayModelName, REASONING_SELECT_DESCRIPTOR_IDS } from "../modelTraits.ts";
import type { ModelSelection, Provider, ThreadShell } from "../types.ts";
import { requestKindOf } from "./needsYou.ts";
import type { FaceStatus } from "./faceBadge.ts";

export type ChatKind = "working" | "approval" | "question" | "failed" | "offer" | "plan"; // plan: (#423) its message waits for the AI plan
/** Whether a thread's latest run was a routine's quiet pass. The store knows (`quietRoutinePass`); these modules only ask. */
export type QuietPass = (thread: ThreadShell) => boolean;
export type ChatLive = {
  /** What the chat is doing for the user right now; null when it is quiet. */
  kind: ChatKind | null;
  unread: boolean;
  /** The words under the title; null when the chat has nothing live to say. */
  line: string | null;
  /** a working chat the watchdog says may be stuck (#57). */
  stuck?: boolean;
};

type LiveShell = Partial<
  Pick<
    ThreadShell,
    | "status"
    | "activityRunStatus"
    | "pendingRuntimeRequest"
    | "lastVisitedAt"
    | "latestRunCompletedAt"
    | "latestVisibleMessage"
  >
>;

const WORKING = new Set(["pending", "preparing", "queued", "starting", "running", "waiting"]);

/** The request's own kind in the words of a row: what the bot wants to do. */
export function requestLine(kind: string | null | undefined): string {
  if (requestKindOf(kind) === "question") return t("sidebar.request.answer");
  const text = String(kind ?? "").toLowerCase();
  if (text.includes("command")) return t("sidebar.request.command");
  if (text.includes("file") && text.includes("change")) return t("sidebar.request.change");
  if (text.includes("file") && text.includes("read")) return t("sidebar.request.read");
  return t("sidebar.request.approval");
}

function unreadOf(thread: LiveShell) {
  const last = thread.latestVisibleMessage;
  const completed = thread.latestRunCompletedAt;
  const at = completed === undefined ? (last?.role === "assistant" ? last.updatedAt : null) : completed;
  return !!at && (!thread.lastVisitedAt || at > thread.lastVisitedAt);
}

/**
 * A chat's live state. `phrase` is the working line the open conversation holds (what its latest step is doing); a
 * chat the app has not loaded has none, and says only "Working…".
 */
export function chatLive(thread: LiveShell | undefined, phrase?: string | null, quiet = false): ChatLive {
  if (!thread) return { kind: null, unread: false, line: null };
  // `quiet`: the run that ended was a routine's quiet pass ("(pass)"): nothing to read, so nothing is unread.
  const unread = !quiet && unreadOf(thread);
  if (thread.pendingRuntimeRequest) {
    const kind = requestKindOf(thread.pendingRuntimeRequest.kind);
    return { kind, unread, line: requestLine(thread.pendingRuntimeRequest.kind) };
  }
  const status = thread.activityRunStatus ?? thread.status ?? "idle";
  if (WORKING.has(status)) return { kind: "working", unread, line: phrase ? `${phrase}…` : t("chat.line.working") };
  if (status === "plan-wait") return { kind: "plan", unread: false, line: t("reserve.waitLine") };
  if (status === "plan-ask") return { kind: "question", unread, line: t("reserve.askLine") };
  if (status === "failed") return { kind: "failed", unread, line: t("chat.line.failed") };
  return { kind: null, unread, line: null };
}

/** A chat where the bot offers to learn something (section 51) says so, when it has nothing more pressing to say. */
export const withOffer = (live: ChatLive, instructions = false): ChatLive =>
  live.kind && live.kind !== "plan"
    ? live
    : { ...live, kind: "offer", line: t(instructions ? "offer.instructions.line" : "offer.line") };

/** The chats of a bot, as the header needs them: which one is selected and what each one is doing. */
export type BotLine = { text: string; tone: "working" | "waiting" | "failed" | "idle" };

/** The line under the bot's name: where the bot is busy, in the words the frames use. */
export function botLine(lives: Readonly<Record<string, ChatLive>>, selected: string | null | undefined): BotLine {
  const entries = Object.entries(lives);
  const here = selected ? lives[selected] : undefined;
  const elsewhere = entries.filter(([id]) => id !== selected).map(([, live]) => live);
  if (here?.kind === "working" && here.stuck) return { text: t("chat.line.stuckHere"), tone: "waiting" };
  if (elsewhere.some((live) => live.kind === "working" && live.stuck))
    return { text: t("chat.line.stuckElsewhere"), tone: "waiting" };
  if (here?.kind === "working") return { text: t("chat.line.workingHere"), tone: "working" };
  if (elsewhere.some((live) => live.kind === "working")) return { text: t("chat.line.busyElsewhere"), tone: "working" };
  if (here?.kind === "approval" || here?.kind === "question" || here?.kind === "offer")
    return { text: t("chat.line.waitingHere"), tone: "waiting" };
  if (elsewhere.some((live) => live.kind === "approval" || live.kind === "question" || live.kind === "offer"))
    return { text: t("chat.line.waitingElsewhere"), tone: "waiting" };
  if (here?.kind === "failed" || elsewhere.some((live) => live.kind === "failed"))
    return { text: t("chat.line.failed"), tone: "failed" };
  if (here?.kind === "plan" || elsewhere.some((live) => live.kind === "plan"))
    return { text: t("reserve.waitLine"), tone: "waiting" };
  return { text: t("chat.line.ready"), tone: "idle" };
}

/** The bot's face status for the badge: the same facts, folded the way every face folds them. */
export function botFace(lives: Readonly<Record<string, ChatLive>>): FaceStatus {
  const kinds = Object.values(lives).map((live) => live.kind);
  if (kinds.includes("working"))
    return Object.values(lives).some((live) => live.kind === "working" && live.stuck) ? "stuck" : "working";
  if (kinds.includes("approval") || kinds.includes("question") || kinds.includes("offer")) return "waiting";
  if (kinds.includes("failed")) return "failed";
  if (kinds.includes("plan")) return "waiting";
  return "idle";
}

/** "waits for you" and its kin, for the phone's header, where the bot's name comes first. */
export function phoneLine(live: ChatLive | undefined): string | null {
  if (!live?.kind) return null;
  return live.kind === "working"
    ? t("wd.phoneWorking")
    : live.kind === "failed"
      ? t("wd.phoneFailed")
      : live.kind === "plan"
        ? t("reserve.phoneWait")
        : t("wd.phoneWaits");
}

const effortName = (value: unknown) => String(value);

/** "GPT-5 · medium": the model's display name and the reasoning effort it runs at, from the thread's own selection. */
export function modelChip(selection: ModelSelection | null | undefined, providers: readonly Provider[]): string | null {
  if (!selection?.model) return null;
  const provider = providers.find((p) => p.instanceId === selection.instanceId);
  const model = provider?.models.find((m) => m.slug === selection.model);
  const name = model ? getTriggerDisplayModelName(model, provider?.driver) : selection.model;
  const effort = selection.options?.find((option) => REASONING_SELECT_DESCRIPTOR_IDS.has(option.id))?.value;
  return effort === undefined || effort === "" ? name : `${name} · ${effortName(effort)}`;
}

/** The subagents of a conversation that are running now (child threads T3 tagged as subagents). */
export function runningSubagents(
  threads: Readonly<
    Record<
      string,
      Pick<ThreadShell, "lineage" | "status" | "activityRunStatus" | "archivedAt" | "pendingRuntimeRequest">
    >
  >,
  threadId: string | null | undefined,
): number {
  if (!threadId) return 0;
  let count = 0;
  for (const thread of Object.values(threads)) {
    if (thread.lineage?.parentThreadId !== threadId || thread.lineage.relationshipToParent !== "subagent") continue;
    if (thread.archivedAt) continue;
    // One that waits on someone is not working: the team card counts it apart.
    const status = thread.activityRunStatus ?? thread.status ?? "idle";
    if (WORKING.has(status) && status !== "waiting" && !thread.pendingRuntimeRequest) count += 1;
  }
  return count;
}

export const subagentLabel = (count: number) => t("chip.helpersWorking", { count });
