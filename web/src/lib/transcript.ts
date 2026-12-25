import { CONTINUE_PREFIX, NOTE_PREFIX, type ReserveEvent } from "../../../shared/reserve.mts";
import { automatedMessage, type AutomatedMessage } from "./automatedMessage";
import { parseVoiceNote, type VoiceNote } from "./kinbot/voiceNote";
import { REASONING_SELECT_DESCRIPTOR_IDS } from "./modelTraits";
import type { Bot, ModelSelection, Run, RuntimeRequest, ScheduledTask, TurnItem } from "./types";
import { botDelivery, shortToolName } from "./botMessages";
import { findRequest, questionAnswerMessageId, requestStatus } from "./runtimeRequests";
import { parseReply, type ReplyQuote } from "./reply";
import { parseChatRefs, type ChatRef } from "./kinbot/chatRefs";
import { parseRedo } from "./kinbot/redo";
import { startsDay } from "./messageTime";
import type { McpSignInNotice } from "./mcp";
import { isBrowserItem } from "./kinbot/browserActions";
import { isCompactMessage, isIdleCompaction } from "./kinbot/contextUsage";
import { parseContinued } from "./kinbot/continuation";
import { splitTool } from "./kinbot/toolCall";
import { joinsTeam } from "./kinbot/helpers";
import { fromPerson } from "../../../shared/turn.mts";
import { checkUiSpec, type UiCheck, type UiSpec } from "../../../shared/ui-spec.mts";
import { uiAnswerCardId } from "../../../shared/ui-answer.mts";
import { readLocationAnswerId, type LocationChoice } from "../../../shared/location-answer.mts";
import { appConnectedCardId, appConnectWords } from "../../../shared/app-connect.mts";
import type { MessageKey } from "../../../shared/i18n/index.mts";
import { t } from "./i18n.ts";

// Turns T3 turn items into chat entries: bubbles, cards and
// a few centered event lines. Raw tool activity stays hidden.

export type Entry =
  | { kind: "date"; id: string; at: string }
  | {
      kind: "user";
      id: string;
      text: string;
      attachments: any[];
      at: string;
      replyTo: ReplyQuote | null;
      chatRefs?: ChatRef[];
      runId: string | null;
      /** (#64) This message asks for a turn to be redone */ redo?: boolean;
      /** (#298) A voice message: its audio is one of the attachments, its words are here. */ voice?: VoiceNote;
    }
  | {
      kind: "thread-report";
      id: string;
      at: string;
      title: string;
      summary: string;
      text: string;
      sender: ReportSender | null;
    }
  | { kind: "bot"; id: string; text: string; at: string; streaming: boolean; attachments: any[]; runId: string | null }
  | { kind: "voice-call"; id: string; seconds: number; at: string }
  | {
      kind: "event";
      id: string;
      at?: string;
      icon?: "routine" | "memory" | "rename" | "send" | "task" | "stop" | "file" | "vault";
      text: string;
      strong?: string;
      bot?: Bot | null;
    }
  | {
      kind: "routine-report";
      id: string;
      at: string;
      title: string;
      summary: string;
      threadId: string | null;
      state: "finished" | "passed" | "failed" | "stopped" | "waiting" | "running" | "unavailable";
      bot: string;
    }
  | {
      kind: "bot-event";
      id: string;
      at?: string;
      direction: "sent" | "received";
      bots: Bot[];
      runId: string | null;
      count: number;
    }
  | { kind: "approval"; id: string; item: TurnItem; request?: RuntimeRequest }
  | { kind: "question"; id: string; item: TurnItem; request?: RuntimeRequest }
  | { kind: "secret"; id: string; item: TurnItem }
  | { kind: "mcp-sign-in"; id: string; notice: McpSignInNotice }
  | { kind: "browser"; id: string; runId: string | null } // One card per run that used T3's browser (#119)
  /** The helpers a bot called together (lib/kinbot/helpers.ts: `joinsTeam`). Its id is its first helper's, which keeps the card in place. */
  | { kind: "team"; id: string; members: TurnItem[]; runId: string | null; answered: boolean }
  | { kind: "plan"; id: string; item: TurnItem }
  | { kind: "file"; id: string; path: string; item: TurnItem }
  | { kind: "image"; id: string; item: TurnItem; index: number }
  | {
      kind: "page";
      id: string;
      attachmentId: string;
      artifactPath?: string;
      title: string;
      heights: [number, number][];
      height: number;
    }
  | {
      /** (#204) A card the bot drew with `ui_show`: the spec from the recorded call, and the person's answer when there is one. */
      kind: "ui-card";
      id: string;
      at: string;
      runId: string | null;
      ordinal: number;
      spec: UiSpec;
      answer: UiAnswer | null;
      /** The person wrote something else first: the card is only for reading now. */
      moved: boolean;
    }
  | {
      /** (#303) A bot asked where the person is (`location_ask`): Kinbot's card, and the answer when there is one. */
      kind: "location-ask";
      id: string;
      at: string;
      runId: string | null;
      ordinal: number;
      answer: { messageId: string; text: string; choice: LocationChoice; at: string } | null;
      /** The person wrote something else first: the card is closed. */
      moved: boolean;
    }
  | { kind: "ui-drawing"; id: string; at: string; runId: string | null }
  /** (#297) The bot changed itself through the gateway: one sentence, "What changed" and Undo (the change is read by its id). */
  | {
      kind: "self-change";
      id: string;
      at: string;
      runId: string | null;
      subject: SelfChangeSubject;
      changeId: string;
      summary: string;
      detail: string;
    }
  /** (#300) The bot asked for an app; `connected` is the message the page sent once it was (hidden, the card says it). */
  | {
      kind: "app-connect";
      id: string;
      at: string;
      runId: string | null;
      app: string;
      why: string;
      connected: { messageId: string; at: string } | null;
      /** The person wrote something else instead: the card stays as "not connected". */
      moved: boolean;
    }
  /** (section 51) The bot offered to learn something: the offer is read by its id, from the gateway and not from the call. */
  | { kind: "skill-offer"; id: string; at: string; runId: string | null; offerId: string }
  | { kind: "ui-failed"; id: string; at: string; runId: string | null; errors: string[] }
  /** (#307) The bot pinned a card to the dashboard because the person asked: one line with Undo. */
  | { kind: "dash-pinned"; id: string; at: string; runId: string | null; cardId: string; title: string }
  /** (#307) The bot offered to pin a card it keeps drawing: Pin and No. */
  | { kind: "dash-suggest"; id: string; at: string; runId: string | null; spec: UiSpec; ask: string; title: string }
  | { kind: "error"; id: string; message: string }
  | { kind: "reserve"; id: string; at: string; event: ReserveEvent } // (#423) the conversation went to its reserve model, came back or waits
  | { kind: "model-switch"; id: string; at: string; text: string }
  | { kind: "continuation"; id: string; at: string; threadId: string; title: string } // "Continued from Production server" (#65)
  | { kind: "compaction"; id: string; at: string; before: number | null; after: number | null; summary: string | null } // "Summarized here · 168k → 12k" (#65)
  | { kind: "automated"; id: string; at: string; fromBot: Bot | null; message: AutomatedMessage };

export type SelfChangeSubject = "instructions" | "skill" | "setting";

/** The message a card's answer became (its id is `ui-answer:<card id>`), as the thread recorded it. */
export type UiAnswer = { messageId: string; text: string; at: string };

/** The thread a report came from: `environmentId` is set when it ran on another machine. */
export type ReportSender = { threadId: string; environmentId: string | null };

type Ctx = {
  bot: Bot;
  botsByThread: Map<string, Bot>;
  tasks: ScheduledTask[];
  requests: Record<string, RuntimeRequest>;
  /** Vault login id → its site, for "Filling vault login for …" lines. */
  vaultSites?: Record<string, string>;
  voiceCalls?: { at: string; seconds: number }[];
  /** (#423) What the reserve model did here, as the gateway keeps it. */
  reserve?: readonly ReserveEvent[];
  /** (section 54) The run whose end the card under it tells. */
  cut?: string;
  /** First message on a new model or effort → the divider above it. */
  modelSwitches?: Map<string, string>;
  /** A routine's last report, shown as a line in the Bot's chat without waking it. */
  routineReports?: {
    id: string;
    at: string;
    title: string;
    summary: string;
    threadId: string | null;
    state: "finished" | "passed" | "failed" | "stopped" | "waiting" | "running" | "unavailable";
    bot: string;
  }[];
  /** A local thread's title, for reports from threads that aren't Bots. */
  threadTitle?: (threadId: string) => string | undefined;
};

const SENDER_PREFIX = /^From ([^:\n]{1,60}):\s*/;

/** T3 marks a message sent from a thread on another machine with `linkedSender`. */
function linkedSender(item: TurnItem): { threadId: string; environmentId: string; title: string | null } | null {
  const value = item.linkedSender;
  if (
    !value ||
    typeof value !== "object" ||
    typeof value.threadId !== "string" ||
    !value.threadId ||
    typeof value.environmentId !== "string" ||
    !value.environmentId
  )
    return null;
  return {
    threadId: value.threadId,
    environmentId: value.environmentId,
    title: typeof value.title === "string" && value.title.trim() ? value.title.trim() : null,
  };
}

/** The report's first line, without markdown marks, short enough for one line. */
export function reportSummary(text: string) {
  const line =
    text
      .split("\n")
      .map((part) =>
        part
          .replace(/^\s*(?:#{1,6}\s+|>\s*)+/, "")
          .replace(/\*\*|__|`/g, "")
          .replace(/\s+/g, " ")
          .trim(),
      )
      .find(Boolean) ?? "";
  return line.length > 80 ? `${line.slice(0, 79).trimEnd()}…` : line;
}

const toolName = (i: TurnItem) => String(i.toolName ?? "");
const shortTool = shortToolName;

function parseInput(i: TurnItem): any {
  const v = i.input;
  if (typeof v === "string") {
    try {
      return JSON.parse(v);
    } catch {
      return v;
    }
  }
  return v ?? {};
}

function relPath(fileName: string, root: string) {
  return fileName.startsWith(root) ? fileName.slice(root.length).replace(/^\/+/, "") : fileName.replace(/^\.\//, "");
}

const effortOf = (selection: ModelSelection) =>
  selection.options?.find((option) => REASONING_SELECT_DESCRIPTOR_IDS.has(option.id))?.value;
const effortName = (value: unknown) => {
  const effort = String(value);
  return effort === "xhigh" ? t("tr.effort.xhigh") : `${effort[0]?.toUpperCase() ?? ""}${effort.slice(1)}`;
};

/** Every run records its model, so this works on any T3 and for old conversations too. */
export function modelSwitches(runs: Run[], modelName: (selection: ModelSelection) => string) {
  const switches = new Map<string, string>();
  const ordered = runs
    .filter((run) => run.status !== "queued" && run.modelSelection && run.userMessageId)
    .sort((a, b) => a.ordinal - b.ordinal);
  ordered.forEach((run, index) => {
    const before = ordered[index - 1]?.modelSelection,
      after = run.modelSelection;
    if (!before) return;
    const model = before.instanceId !== after.instanceId || before.model !== after.model;
    const from = effortOf(before),
      to = effortOf(after);
    const effort = from !== undefined && to !== undefined && from !== to;
    if (!model && !effort) return;
    const side = (selection: ModelSelection, level: unknown) =>
      [model ? modelName(selection) : "", effort ? effortName(level) : ""].filter(Boolean).join(" ");
    switches.set(run.userMessageId!, `${side(before, from)} → ${side(after, to)}`);
  });
  return switches;
}

/**
 * Some agents (Antigravity) send the command under a name T3 doesn't read, so the approval's
 * prompt is only the tool's title ("Ran command"). The command item for the same native tool
 * call carries the command as `input`; show that instead.
 */
function withCommandText(
  approval: TurnItem,
  commandInputs: Map<string, { input: string; title: string | null } | null>,
): TurnItem {
  if (approval.requestKind !== "command" || approval.nativeItemRef?.driver !== "antigravity") return approval;
  const key = commandKey(approval);
  const tool = key ? commandInputs.get(key) : undefined;
  if (!tool || (approval.prompt && approval.prompt !== tool.title)) return approval;
  return { ...approval, prompt: tool.input };
}

/** One tool call: same run, same driver, same native id. A card the user approves must never borrow another call's command. */
function commandKey(item: TurnItem): string | null {
  const ref = item.nativeItemRef;
  return typeof ref?.nativeId === "string" && ref.nativeId
    ? JSON.stringify([item.runId ?? null, ref.driver ?? null, ref.nativeId])
    : null;
}

export function buildEntries(items: TurnItem[], ctx: Ctx): Entry[] {
  const sorted = [...items].sort(
    (a, b) => a.ordinal - b.ordinal || (a.startedAt ?? "").localeCompare(b.startedAt ?? ""),
  );
  // (#423) The runs of a note to a model that took over: its own "ok" to it is no answer to anybody.
  const noted = new Set(
    items.flatMap((item) =>
      item.type === "user_message" && item.messageId?.startsWith(NOTE_PREFIX) && item.runId ? [item.runId] : [],
    ),
  );
  // The runs a plan stopped that went on, or wait to.
  const reserved = new Set([
    ...items.flatMap((item) =>
      item.type === "user_message" && item.messageId?.startsWith(CONTINUE_PREFIX)
        ? [item.messageId.slice(CONTINUE_PREFIX.length)]
        : [],
    ),
    ...(ctx.reserve ?? []).flatMap((event) =>
      event.kind === "waiting" || event.kind === "cancelled" || event.kind === "expired" ? [event.runId] : [],
    ),
  ]);
  // null marks an ambiguous key (two command items for one call): such approvals keep their own text.
  const commandInputs = new Map<string, { input: string; title: string | null } | null>();
  for (const item of items) {
    const key = commandKey(item);
    if (item.type === "command_execution" && key && typeof item.input === "string" && item.input.trim()) {
      commandInputs.set(key, commandInputs.has(key) ? null : { input: item.input, title: item.title });
    }
  }
  // T3 can append the resumed message before the question's answer update.
  // Fold only messages whose answer card is actually present, in any order.
  const answeredMessages = new Set(
    items.flatMap((item) => {
      const id = questionAnswerMessageId(item);
      return id ? [id] : [];
    }),
  );
  // (#204) A card's answer is the person's own message whose id is the card's: the card finds it again after a reload.
  const uiAnswers = new Map<string, UiAnswer>();
  for (const item of items) {
    const cardId = item.type === "user_message" && fromPerson(item) ? uiAnswerCardId(item.messageId) : null;
    if (cardId && !uiAnswers.has(cardId))
      uiAnswers.set(cardId, { messageId: item.messageId, text: item.text ?? "", at: item.startedAt ?? item.updatedAt });
  }
  // (#303) A location card's answer is the person's message with the card's id: drawn as the card's receipt, not a bubble.
  const locationCards = new Set(
    items.filter((item) => item.type === "dynamic_tool" && isLocationAsk(item)).map((item) => item.id),
  );
  const locationAnswers = new Map<string, NonNullable<Extract<Entry, { kind: "location-ask" }>["answer"]>>();
  for (const item of items) {
    const answer = item.type === "user_message" && fromPerson(item) ? readLocationAnswerId(item.messageId) : null;
    if (answer && locationCards.has(answer.cardId) && !locationAnswers.has(answer.cardId))
      locationAnswers.set(answer.cardId, {
        messageId: item.messageId,
        text: item.text ?? "",
        choice: answer.choice,
        at: item.startedAt ?? item.updatedAt,
      });
  }
  // (#300) The message that told the bot an app is connected: the card shows it, not a bubble.
  const appConnected = new Map<string, { messageId: string; at: string }>();
  for (const item of items) {
    const cardId = item.type === "user_message" ? appConnectedCardId(item.messageId) : null;
    if (cardId && !appConnected.has(cardId))
      appConnected.set(cardId, { messageId: item.messageId, at: item.startedAt ?? item.updatedAt });
  }
  const out: Entry[] = [];
  // Runs that showed a page inline, even when a later render of the same file replaced its card.
  const pageRuns = new Set<string>();
  const browserRuns = new Set<string>(); // Runs whose Browser card is placed
  const memoryRuns = new Set<string>();
  const filesSeen = new Set<string>();
  const fillsSeen = new Set<string>();
  let peerIds = new Set<string>();

  function addPeer(
    peer: Bot,
    id: string,
    messageId: string,
    direction: "sent" | "received",
    runId: string | null,
    at?: string,
  ) {
    const prev = out[out.length - 1];
    // Adjacent rows merge even when hidden items (tool calls) sit between them in the projection.
    if (prev?.kind === "bot-event" && prev.bots[0].slug === peer.slug && (!at || !startsDay(at, prev.at))) {
      peerIds.add(messageId);
      prev.count = peerIds.size;
    } else {
      peerIds = new Set([messageId]);
      out.push({ kind: "bot-event", id, at, direction, bots: [peer], runId, count: 1 });
    }
  }

  let sinceHelper: TurnItem[] = []; // What was recorded since the last helper, drawn or not
  for (const i of sorted) {
    if (i.type !== "subagent") sinceHelper.push(i);
    switch (i.type) {
      case "compaction": {
        // T3's own compaction turn leaves this item; the divider replaces the `/compact` message, all history stays above it
        if (i.status !== "completed") break;
        const num = (value: unknown) =>
          typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
        out.push({
          kind: "compaction",
          id: i.id,
          at: i.completedAt ?? i.startedAt ?? i.updatedAt,
          before: num(i.beforeTokenCount),
          after: num(i.afterTokenCount),
          summary: typeof i.summary === "string" && i.summary.trim() ? i.summary.trim() : null,
        });
        break;
      }
      case "user_message": {
        if (i.messageId?.startsWith(NOTE_PREFIX)) break; // (#423) what a model that took over was told
        if (i.messageId?.startsWith(CONTINUE_PREFIX)) break; // (#423) the note that went on with a stopped answer: its card says it
        if (answeredMessages.has(i.messageId) || appConnectedCardId(i.messageId)) break;
        const location = fromPerson(i) ? readLocationAnswerId(i.messageId) : null;
        if (location && locationCards.has(location.cardId)) break; // (#303) the card's receipt says it
        // (#65) The person's own `/compact` and T3's idle compaction are the divider, not a bubble. Anyone else's
        // (another bot, a routine) compacts the chat too, so it says who asked.
        if (isCompactMessage(i)) {
          if (fromPerson(i) || isIdleCompaction(i)) break;
          const task = i.scheduledTaskId ? ctx.tasks.find((t) => t.id === i.scheduledTaskId) : undefined;
          const asker = i.senderThreadId ? (ctx.botsByThread.get(i.senderThreadId) ?? null) : null;
          out.push({
            kind: "event",
            id: i.id,
            at: i.startedAt ?? i.updatedAt,
            text: t("tr.summaryBy"),
            strong: asker?.name ?? task?.title ?? (i.scheduledTaskId ? t("tr.aRoutine") : t("tr.anotherSender")),
            bot: asker,
          });
          break;
        }
        // (#65) The first message of "Start fresh with a link back" is a row, not a bubble. Only the person's own
        // message, and only the block alone: anyone else's, or words after it, show as they are, never hidden behind a row.
        const continued = fromPerson(i) && !automatedMessage(i) ? parseContinued(i.text ?? "") : null;
        if (continued && !continued.rest.trim()) {
          out.push({
            kind: "continuation",
            id: i.id,
            at: i.startedAt ?? i.updatedAt,
            threadId: continued.threadId,
            title: continued.title,
          });
          break;
        }
        if (!i.text && !(i.attachments?.length > 0)) break;
        const at = i.startedAt ?? i.updatedAt;
        const switched = ctx.modelSwitches?.get(i.messageId);
        if (switched) out.push({ kind: "model-switch", id: `model-${i.id}`, at, text: switched });
        // T3 marks where a fresh session began (`/clear`, or a routine that starts fresh each run).
        if (i.freshContext === true)
          out.push({ kind: "model-switch", id: `fresh-${i.id}`, at, text: t("tr.newSession") });
        if (i.scheduledTaskId) {
          const task = ctx.tasks.find((t) => t.id === i.scheduledTaskId);
          out.push({
            kind: "event",
            id: i.id,
            at,
            icon: "routine",
            text: t("tr.runningRoutine"),
            strong: task?.title ?? t("tr.routine"),
          });
          break;
        }
        const automated = automatedMessage(i);
        if (automated) {
          out.push({
            kind: "automated",
            id: i.id,
            at,
            fromBot: [...ctx.botsByThread.values()].find((bot) => bot.name === automated.from) ?? null,
            message: automated,
          });
          break;
        }
        const peer = i.senderThreadId ? (ctx.botsByThread.get(i.senderThreadId) ?? null) : null;
        const linked = linkedSender(i);
        const fromAgent = i.createdBy === "agent" || i.senderThreadId || linked;
        if (fromAgent) {
          if (peer) {
            addPeer(peer, `peer-h-${i.id}`, i.messageId || i.id, "received", i.runId, at);
            break;
          }
          // Launched threads, delegated tasks and threads on other machines report back as one line that opens.
          const raw = i.text ?? "";
          const sender: ReportSender | null = linked
            ? { threadId: linked.threadId, environmentId: linked.environmentId }
            : typeof i.senderThreadId === "string" && i.senderThreadId
              ? { threadId: i.senderThreadId, environmentId: null }
              : null;
          const known =
            linked?.title ?? (sender && !sender.environmentId ? ctx.threadTitle?.(sender.threadId) : undefined);
          // A known title wins; only its own "From <title>:" or "From <title>." lead is cut from the summary.
          // Otherwise "From <name>:" names the sender.
          const lead = known
            ? new RegExp(`^From ${known.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[:.]\\s*`, "i").exec(raw)
            : SENDER_PREFIX.exec(raw);
          const title = known || lead?.[1]?.trim() || t("tr.anotherThread");
          const body = lead ? raw.slice(lead[0].length) : raw;
          out.push({ kind: "thread-report", id: i.id, at, title, summary: reportSummary(body), text: raw, sender });
          break;
        }
        // T3 inlines attachment references as markdown images; the attachments render on their own.
        const { refs: chatRefs, text: afterRefs } = parseChatRefs(
          (i.text ?? "") // The @conversation chips lead the text
            .replace(/!\[[^\]]*\]\(t3-context:\/\/[^)]*\)/g, "")
            .replace(/^Ultrathink:\s*/i, "")
            .trim(),
        );
        const asked = parseRedo(afterRefs); // (#64) a redo's block is hidden; the transcript draws the line "You marked this as not right"
        const { quote, text: said } = parseReply(asked.redo ? asked.note : afterRefs);
        const { voice, text } = parseVoiceNote(said);
        out.push({
          kind: "user",
          id: i.id,
          text,
          ...(voice ? { voice } : {}),
          attachments: i.attachments ?? [],
          at,
          replyTo: quote,
          chatRefs,
          runId: i.runId,
          ...(asked.redo ? { redo: true } : {}),
        });
        break;
      }
      case "assistant_message": {
        if (i.runId && noted.has(i.runId) && /^ok[.!]?$/iu.test(i.text?.trim() ?? "")) break; // (#423)
        if (!i.text && !(i.attachments?.length > 0)) break;
        const at = i.startedAt ?? i.updatedAt;
        // Split on blank-line-separated "message breaks" the agent marks with a lone '---'? Keep one bubble per message.
        out.push({
          kind: "bot",
          id: i.id,
          text: i.text ?? "",
          at,
          streaming: Boolean(i.streaming),
          attachments: i.attachments ?? [],
          runId: i.runId,
        });
        break;
      }
      case "approval_request":
        out.push({
          kind: "approval",
          id: i.id,
          item: withCommandText(i, commandInputs),
          request: findRequest(ctx.requests, i.requestId),
        });
        break;
      case "user_input_request":
        out.push({ kind: "question", id: i.id, item: i, request: findRequest(ctx.requests, i.requestId) });
        break;
      case "secret_request":
        out.push({ kind: "secret", id: i.id, item: i });
        break;
      case "system_notice":
        // T3 Code's notice that an agent session needs an MCP server signed in.
        if (typeof i.mcpSignIn?.server === "string" && typeof i.providerThreadId === "string") {
          out.push({
            kind: "mcp-sign-in",
            id: i.id,
            notice: {
              threadId: i.threadId,
              providerThreadId: i.providerThreadId,
              server: i.mcpSignIn.server,
              at: i.startedAt ?? i.updatedAt,
              itemId: i.id,
            },
          });
        }
        break;
      case "subagent": {
        // Helpers called together are one card; a later batch, or anything written in between, starts another.
        const open = out[out.length - 1];
        if (open?.kind === "team" && joinsTeam(open.members, i, sinceHelper)) open.members.push(i);
        else out.push({ kind: "team", id: i.id, members: [i], runId: i.runId, answered: false });
        sinceHelper = [];
        break;
      }
      case "todo_list":
      case "proposed_plan":
        out.push({ kind: "plan", id: i.id, item: i });
        break;
      case "error":
        if (i.runId && (reserved.has(i.runId) || i.runId === ctx.cut)) break; // (#423) its card says what happened
        if (i.failure?.message) out.push({ kind: "error", id: i.id, message: i.failure.message });
        break;
      case "run_interrupt_result":
        if (i.runId && i.runId === ctx.cut) break;
        out.push({ kind: "event", id: i.id, icon: "stop", text: t("tr.stopped") });
        break;
      case "file_change": {
        if (i.status !== "completed") break;
        const p = relPath(String(i.fileName ?? ""), ctx.bot.workspaceRoot);
        // A Bot made from a project keeps its memory and library in .bot/.
        const own = ctx.bot.adopted ? ".bot/" : "";
        const other = /\/([a-z0-9][a-z0-9-]*)\/\.bot\/bot\.json$/.exec(String(i.fileName ?? ""));
        if (p !== ".bot/bot.json" && other && /createdBy/.test(String(i.newStr ?? i.diffStr ?? ""))) {
          const created = [...ctx.botsByThread.values()].find((b) => b.slug === other[1]) ?? null;
          const m = /"name"\s*:\s*"([^"]{1,80})"/.exec(String(i.newStr ?? i.diffStr ?? ""));
          out.push({
            kind: "event",
            id: i.id,
            icon: "task",
            text: t("tr.created"),
            strong: created?.name ?? m?.[1] ?? other[1],
            bot: created,
          });
          break;
        }
        if (p === ".bot/bot.json") {
          const m = /"name"\s*:\s*"([^"]{1,80})"/.exec(String(i.newStr ?? i.diffStr ?? ""));
          if (m) out.push({ kind: "event", id: i.id, icon: "rename", text: t("tr.renamedTo"), strong: m[1] });
        } else if (p.startsWith(`${own}memory/`)) {
          const key = i.runId ?? i.id;
          if (memoryRuns.has(key)) break;
          memoryRuns.add(key);
          out.push({
            kind: "event",
            id: i.id,
            icon: "memory",
            text: t("tr.updatedMemory"),
            strong: ctx.bot.name,
            bot: ctx.bot,
          });
        } else if (p.startsWith(`${own}library/`)) {
          const key = `${i.runId}:${p}`;
          if (filesSeen.has(key)) break;
          filesSeen.add(key);
          out.push({ kind: "file", id: i.id, path: p, item: i });
        }
        break;
      }
      case "dynamic_tool": {
        const name = shortTool(toolName(i));
        const input = parseInput(i);
        // The first browser call of a run is where its Browser card goes (one per run, #119).
        if (isBrowserItem(i) && !browserRuns.has(i.runId ?? "")) {
          browserRuns.add(i.runId ?? "");
          out.push({ kind: "browser", id: i.id, runId: i.runId ?? null });
        }
        if (isLocationAsk(i)) {
          // An ask the gateway refused (a room, a routine, a No already given, twice at once) draws nothing; every refusal
          // starts "Not asked:" (server/location-mcp.mts).
          if (i.status !== "failed" && !/Not asked:/.test(outputText(i)))
            out.push({
              kind: "location-ask",
              id: i.id,
              at: i.startedAt ?? i.updatedAt,
              runId: i.runId ?? null,
              ordinal: i.ordinal,
              answer: locationAnswers.get(i.id) ?? null,
              moved: false,
            });
          break;
        }
        if (name === "ui_show" && fromBotServer(i)) {
          out.push(uiEntry(i, input, uiAnswers.get(i.id) ?? null));
          break;
        }
        if (fromBotServer(i) && (name === "dashboard_pin" || name === "dashboard_suggest")) {
          const entry = dashEntry(i, name, input);
          if (entry) out.push(entry);
          break;
        }
        // A change to the instructions that waits for the owner is an offer too (server/skill-offer-instructions.mts).
        const offerId =
          fromBotServer(i) && (name === "skill_offer" || name === "self_change_instructions")
            ? /"offerId"\s*:\s*"([0-9a-f-]{36})"/.exec(outputText(i))?.[1]
            : null;
        if (offerId || (fromBotServer(i) && name === "skill_offer")) {
          if (offerId)
            out.push({
              kind: "skill-offer",
              id: i.id,
              at: i.startedAt ?? i.updatedAt,
              runId: i.runId ?? null,
              offerId,
            });
          break;
        }
        if (fromBotServer(i) && (name === "app_connect" || name.startsWith("self_change_"))) {
          const entry = selfEntry(i, name, input, appConnected.get(i.id) ?? null);
          if (entry) out.push(entry);
          break;
        }
        if (i.status === "failed") break;
        if (/vault_save_(login|contact)$/.test(name)) {
          const out_ = outputText(i);
          if (i.status !== "completed" || !/"saved"\s*:\s*true/.test(out_)) break;
          const strong = name.endsWith("contact")
            ? t("tr.contactInfo")
            : (/"title"\s*:\s*"([^"]{1,200})"/.exec(out_)?.[1] ??
              /"site"\s*:\s*"([^"]{1,200})"/.exec(out_)?.[1] ??
              t("tr.aLogin"));
          out.push({ kind: "event", id: i.id, icon: "vault", text: t("tr.savedVault"), strong });
          break;
        }
        if (/vault_fill_(password|username)$/.test(name)) {
          const out_ = outputText(i);
          if (i.status === "completed" && !/"filled"\s*:\s*true/.test(out_)) break;
          const key = `${i.runId}:${input?.loginId}`;
          if (fillsSeen.has(key)) break;
          fillsSeen.add(key);
          const site =
            /"site"\s*:\s*"([^"]{1,200})"/.exec(out_)?.[1] ?? ctx.vaultSites?.[input?.loginId] ?? t("tr.aSite");
          out.push({ kind: "event", id: i.id, icon: "vault", text: t("tr.fillingLogin"), strong: site });
          break;
        }
        if (name === "t3_project_update" && input?.title) {
          out.push({ kind: "event", id: i.id, icon: "rename", text: t("tr.renamedTo"), strong: input.title });
        } else if (name === "schedule_task" && i.status === "completed") {
          out.push({
            kind: "event",
            id: i.id,
            icon: "routine",
            text: t("tr.createdRoutine"),
            strong: input?.title ?? input?.name ?? t("tr.routineLower"),
          });
        } else if (name === "t3_thread_send") {
          const delivery = botDelivery(i);
          const target = delivery && ctx.botsByThread.get(delivery.recipientThreadId);
          if (target) {
            addPeer(target, i.id, delivery.id, "sent", i.runId, delivery.at);
          }
        } else if (name.endsWith("html_render") && i.status === "completed" && pageOf(i)) {
          const page = pageOf(i)!;
          if (i.runId) pageRuns.add(i.runId);
          const path = typeof input?.path === "string" && input.path.startsWith("/") ? input.path : undefined;
          const previous = path ? out.findIndex((entry) => entry.kind === "page" && entry.artifactPath === path) : -1;
          const card: Extract<Entry, { kind: "page" }> = {
            kind: "page",
            id: previous >= 0 ? out[previous].id : i.id,
            attachmentId: page.attachmentId,
            artifactPath: path,
            title: page.title ?? "",
            heights: page.heights ?? [],
            height: page.height ?? 480,
          };
          if (previous >= 0) out[previous] = card;
          else out.push(card);
        } else if (/^preview_(snapshot|screenshot)/.test(name) && i.status === "completed" && hasImage(i)) {
          out.push({ kind: "image", id: i.id, item: i, index: 0 });
        }
        break;
      }
      default:
        break;
    }
  }
  // (#204) A card the person didn't answer is closed once they wrote anything else after it.
  // Answering another card isn't moving on: a turn can have drawn two.
  const laterWords = sorted.filter(
    (item) =>
      item.type === "user_message" &&
      fromPerson(item) &&
      !uiAnswerCardId(item.messageId) &&
      !readLocationAnswerId(item.messageId),
  );
  for (const entry of out)
    if ((entry.kind === "ui-card" || entry.kind === "location-ask") && !entry.answer)
      entry.moved = laterWords.some((item) => item.ordinal > entry.ordinal);
    else if (entry.kind === "app-connect" && !entry.connected) {
      const ordinal = sorted.find((item) => item.id === entry.id)?.ordinal ?? Infinity;
      entry.moved = laterWords.some((item) => item.ordinal > ordinal && !appConnectedCardId(item.messageId));
    }
  // (#297, #300) A change or an app card the bot made before it wrote anything goes under its first words, which wear the
  // turn's head: above them it would sit outside the bot's turn.
  for (let at = out.length - 1; at >= 0; at--) {
    const entry = out[at]!;
    if (
      !["self-change", "skill-offer", "app-connect", "dash-pinned", "dash-suggest"].includes(entry.kind) ||
      !("runId" in entry) ||
      !entry.runId
    )
      continue;
    const run = entry.runId;
    if (out.slice(0, at).some((other) => other.kind === "bot" && other.runId === run)) continue;
    const words = out.findIndex((other, index) => index > at && other.kind === "bot" && other.runId === run);
    if (words < 0) continue;
    out.splice(at, 1);
    out.splice(words, 0, entry);
  }
  // A team whose bot has written after it (in the same run) is "answered": once all its helpers are back, the card is a receipt.
  const spoke = new Set<string | null>();
  for (let at = out.length - 1; at >= 0; at--) {
    const entry = out[at]!;
    if (entry.kind === "bot" && entry.text) spoke.add(entry.runId);
    else if (entry.kind === "team") entry.answered = spoke.has(entry.runId);
  }
  // A run that showed a page inline doesn't also need a card for the copy it saved to the Library.
  const entries = out.filter(
    (e) => !(e.kind === "file" && e.path.endsWith(".html") && !!e.item.runId && pageRuns.has(e.item.runId)),
  );
  // Keep T3's ordinal order and merge the separately recorded events by instant.
  const events: Extract<Entry, { kind: "voice-call" | "routine-report" | "reserve" }>[] = [
    ...(ctx.reserve ?? []).map((event) => ({
      kind: "reserve" as const,
      id: `reserve:${event.id}`,
      at: new Date(event.at).toISOString(),
      event,
    })),
    ...(ctx.voiceCalls ?? []).map((call) => ({ kind: "voice-call" as const, id: `voice-${call.at}`, ...call })),
    ...(ctx.routineReports ?? []).map((report) => ({
      kind: "routine-report" as const,
      ...report,
      id: `routine-report:${report.id}`,
    })),
  ];
  const timed = events
    .filter((event) => Number.isFinite(Date.parse(event.at)))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const timeline: Entry[] = [];
  let lastAt: string | undefined;
  const append = (entry: Entry) => {
    // (#423) The reserve card already says which model it went to.
    if (entry.kind === "model-switch" && timeline.findLast((known) => known.kind !== "date")?.kind === "reserve")
      return;
    if ("at" in entry && entry.at && Number.isFinite(Date.parse(entry.at))) {
      if (startsDay(entry.at, lastAt)) timeline.push({ kind: "date", id: `date-${entry.id}`, at: entry.at });
      lastAt = entry.at;
    }
    timeline.push(entry);
  };
  let nextEvent = 0;
  for (const entry of entries) {
    const at = "at" in entry && entry.at ? Date.parse(entry.at) : NaN;
    while (nextEvent < timed.length && Date.parse(timed[nextEvent].at) < at) append(timed[nextEvent++]);
    append(entry);
  }
  for (const event of timed.slice(nextEvent)) append(event);
  for (const event of events) if (!Number.isFinite(Date.parse(event.at))) append(event);
  // A Bot can keep posting after it asks; an open question stays last so the user can find it.
  const open = (e: Entry) => e.kind === "question" && requestStatus(e.item, e.request) === "pending";
  return [...timeline.filter((e) => !open(e)), ...timeline.filter(open)];
}

/** The Bots' own tool server is called `bot`: a tool of the same name on another server isn't Kinbot's. Some agents record the name alone. */
/** (#303) `location_ask` from Kinbot's own tool server. */
const isLocationAsk = (i: TurnItem) => shortTool(toolName(i)) === "location_ask" && fromBotServer(i);

function fromBotServer(i: TurnItem): boolean {
  const full = toolName(i);
  const { server } = splitTool(full);
  const named = server || (typeof i.server === "string" ? i.server : "");
  return named === "" || named.toLowerCase() === "bot";
}

/** A spec is checked once for each recorded call: a streamed word rebuilds every entry, and a new spec would redraw the card. */
const checkedSpecs = new WeakMap<object, UiCheck>();
function checkedSpec(i: TurnItem, input: any): UiCheck {
  const key = i.input && typeof i.input === "object" ? i.input : i;
  let checked = checkedSpecs.get(key);
  if (!checked) checkedSpecs.set(key, (checked = checkUiSpec(input?.spec)));
  return checked;
}

/** What `ui_show` left in the history: the card, a line while it is drawn, or a line for a spec that was refused. Both ends check the spec, so a card that got in some other way is refused here too. */
function uiEntry(i: TurnItem, input: any, answer: UiAnswer | null): Entry {
  try {
    return readUiCall(i, input, answer);
  } catch {
    return { kind: "ui-failed", id: i.id, at: i.startedAt ?? i.updatedAt, runId: i.runId ?? null, errors: [] };
  }
}

function readUiCall(i: TurnItem, input: any, answer: UiAnswer | null): Entry {
  const at = i.startedAt ?? i.updatedAt;
  const runId = i.runId ?? null;
  if (i.status === "running" || i.status === "inProgress" || i.status === "waiting")
    return { kind: "ui-drawing", id: i.id, at, runId };
  const refusal = outputText(i);
  const errors = /^The card wasn't drawn/.test(refusal)
    ? refusal
        .split("\n")
        .filter((line) => line.startsWith("- "))
        .map((line) => line.slice(2))
    : [];
  if (i.status !== "completed" || errors.length) return { kind: "ui-failed", id: i.id, at, runId, errors };
  const checked = checkedSpec(i, input);
  if ("errors" in checked) return { kind: "ui-failed", id: i.id, at, runId, errors: checked.errors };
  return { kind: "ui-card", id: i.id, at, runId, ordinal: i.ordinal, spec: checked.spec, answer, moved: false };
}

const SUBJECTS: Record<string, SelfChangeSubject> = {
  self_change_instructions: "instructions",
  self_change_skill: "skill",
  self_change_setting: "setting",
};

/** (#297, #300) A change the gateway made and recorded, or an app the bot asked for. Nothing while it runs, or when it failed. */
function selfEntry(
  i: TurnItem,
  name: string,
  input: any,
  connected: { messageId: string; at: string } | null,
): Entry | null {
  if (i.status !== "completed") return null;
  const at = i.startedAt ?? i.updatedAt;
  const runId = i.runId ?? null;
  if (name === "app_connect") {
    const words = appConnectWords(input?.app, input?.why);
    if ("error" in words || !/"shown"\s*:\s*true/.test(outputText(i))) return null;
    return { kind: "app-connect", id: i.id, at, runId, ...words, connected, moved: false };
  }
  const subject = SUBJECTS[name];
  const changeId = /"changeId"\s*:\s*"(chg_[a-f0-9]{16})"/.exec(outputText(i))?.[1];
  if (!subject || !changeId) return null;
  const line = (value: unknown, max: number) =>
    typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
  const summary = line(input?.summary, 120);
  return summary
    ? { kind: "self-change", id: i.id, at, runId, subject, changeId, summary, detail: line(input?.detail, 200) }
    : null;
}

/** (#307) A pin the gateway made, or an offer it let through. Nothing while it runs, or when it was refused. */
function dashEntry(i: TurnItem, name: string, input: any): Entry | null {
  if (i.status !== "completed") return null;
  // The same check, kept per recorded call, as a drawn card's: a streamed word must not make a new spec.
  const checked = checkedSpec(i, input);
  if (!checked.ok) return null;
  const title = String(checked.spec.elements[checked.spec.root]?.props.title ?? "");
  const at = i.startedAt ?? i.updatedAt;
  const runId = i.runId ?? null;
  const output = outputText(i);
  if (name === "dashboard_pin") {
    const cardId = /"cardId"\s*:\s*"(card_[a-z0-9]{8,16})"/.exec(output)?.[1];
    return cardId ? { kind: "dash-pinned", id: i.id, at, runId, cardId, title } : null;
  }
  if (!/"shown"\s*:\s*true/.test(output)) return null;
  const ask = typeof input?.ask === "string" ? input.ask.replace(/\s+/g, " ").trim().slice(0, 600) : "";
  return { kind: "dash-suggest", id: i.id, at, runId, spec: checked.spec, ask, title };
}

/** A tool's output as text, whatever shape the runtime stored it in (escaped JSON included). */
function outputText(i: TurnItem): string {
  const o = i.output;
  if (o == null) return "";
  const s = typeof o === "string" ? o : JSON.stringify(o);
  return s.replace(/\\"/g, '"');
}

/** html_render stores the page as an attachment and reports its height at several widths. */
function pageOf(
  i: TurnItem,
): { attachmentId: string; title?: string; height?: number; heights?: [number, number][] } | null {
  let out = i.output;
  if (typeof out === "string") {
    try {
      out = JSON.parse(out);
    } catch {
      return null;
    }
  }
  const page = out?.htmlRender;
  return page && typeof page.attachmentId === "string" ? page : null;
}

function hasImage(i: TurnItem) {
  return (
    Boolean(i.viewedImagePath) ||
    (Array.isArray(i.outputImages) && i.outputImages.length > 0) ||
    /"image"/.test(JSON.stringify(i.output ?? "").slice(0, 2000))
  );
}

// ---------- working status ----------
const THINKING: MessageKey[] = ["live.thinkingItThrough", "live.mullingItOver", "live.puttingItTogether"];
const GENERIC: MessageKey[] = ["live.workingOnIt", "live.makingProgress", "live.chippingAway", "live.gettingItDone"];
const PHRASES: [RegExp, MessageKey[]][] = [
  [/^preview_|browser|computer/, ["live.workingOnYourComputer", "live.clickingAround", "live.clickingThroughPages"]],
  [/web_search|web_fetch|search/, ["live.searchingTheWeb", "live.diggingAround"]],
  [/schedule_task|scheduled_task/, ["live.settingUpARoutine"]],
  [/delegate_task|t3_thread_launch|t3_thread_send|task_status/, ["live.checkingWithAnotherBot"]],
  [/request_secret/, ["live.needsYourInput"]],
  [/vault_save/, ["live.savingToYourVault"]],
  [/vault_fill/, ["live.signingIn"]],
  [/^executor|mcp/, ["live.workingInAConnectedApp"]],
  [/read|file/, ["live.readingTheFile", "live.doingSomeReading"]],
];

/** Candidate phrases for the live activity line; the chat rotates through them. */
export const workingPhrases = (items: TurnItem[], runId: string | null): string[] =>
  phraseKeys(items, runId).map((key) => t(key));

function phraseKeys(items: TurnItem[], runId: string | null): MessageKey[] {
  if (!runId) return THINKING;
  const active = items.filter((i) => i.runId === runId).sort((a, b) => b.ordinal - a.ordinal);
  const latest =
    active.find((i) => i.status === "running" || i.status === "inProgress" || i.status === "waiting") ?? active[0];
  if (!latest) return THINKING;
  switch (latest.type) {
    case "reasoning":
      return THINKING;
    case "command_execution":
      // i18n-ok: what T3 calls this step
      // i18n-ok: what T3 calls this step
      return latest.title === "Workspace ready"
        ? ["live.gettingReady"]
        : ["live.runningAFewCommands", "live.waitingOnResults"];
    case "file_change":
      return /\.(ts|tsx|js|py|go|rs|sh|mjs)$/.test(String(latest.fileName ?? ""))
        ? ["live.writingSomeCode"]
        : ["live.jottingItDown"];
    case "web_search":
      return ["live.searchingTheWeb", "live.diggingAround"];
    case "file_search":
      return ["live.doingSomeReading", "live.diggingAround"];
    case "subagent":
      return ["log.helperPhrase", ...GENERIC];
    case "assistant_message":
      return THINKING;
    case "dynamic_tool": {
      const fullName = toolName(latest);
      if (/(?:^|[._-])executor(?:$|[._-])/.test(fullName)) return ["live.workingInAConnectedApp"];
      const n = shortTool(fullName);
      return PHRASES.find(([re]) => re.test(n))?.[1] ?? GENERIC;
    }
    default:
      return GENERIC;
  }
}

export function isActiveRun(run: Run | undefined) {
  return Boolean(run && ["preparing", "queued", "starting", "running", "waiting"].includes(run.status));
}
