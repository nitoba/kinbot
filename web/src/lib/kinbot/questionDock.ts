// The rules of the question that rises from behind the composer (issue #227, board 38), kept apart from React so each one
// can be tested alone: which question is first, whether it opens or waits behind a one-line offer, whether a key answers,
// and where the draft goes while the question is open. The pieces that draw it are QuestionDock.tsx and useQuestionDock.ts.
import { findRequest, requestQuestions, requestStatus, type Question } from "../runtimeRequests.ts";
import type { RuntimeRequest, TurnItem } from "../types";

/** A new question (or a new step) ignores clicks and keys for this long: the one that was meant for the message before it. */
export const QUESTION_ARM_MS = 500;
/** A key pressed in the composer this recently means the person is in the middle of a sentence: the question waits. */
export const TYPING_GRACE_MS = 1200;

export type OpenQuestion = {
  threadId: string;
  itemId: string;
  requestId: string;
  item: TurnItem;
  request: RuntimeRequest | undefined;
  questions: Question[];
};

type ThreadSlice = {
  items: Record<string, TurnItem>;
  requests?: Record<string, RuntimeRequest>;
  loaded?: boolean;
  stale?: boolean;
};

const stamp = (item: TurnItem) => Date.parse(item.startedAt ?? item.updatedAt) || 0;

/** The questions waiting on the person in these threads, the oldest first (the one asked first is the one shown first). */
export function pendingQuestions(
  threadIds: readonly string[],
  threadData: Record<string, ThreadSlice | undefined>,
): OpenQuestion[] {
  const found: (OpenQuestion & { at: number; order: number })[] = [];
  for (const threadId of threadIds) {
    const data = threadData[threadId];
    if (!data) continue;
    for (const item of Object.values(data.items)) {
      if (item.type !== "user_input_request") continue;
      const request = findRequest(data.requests ?? {}, item.requestId);
      if (requestStatus(item, request) !== "pending") continue;
      const questions = requestQuestions(item.questions);
      if (!questions.length) continue; // a question without a readable text can't be answered from here
      const requestId = typeof item.requestId === "string" && item.requestId ? item.requestId : item.id;
      found.push({
        threadId,
        itemId: item.id,
        requestId,
        item,
        request,
        questions,
        at: stamp(item),
        order: item.ordinal,
      });
    }
  }
  found.sort((a, b) => a.at - b.at || a.order - b.order || a.requestId.localeCompare(b.requestId));
  return found.map(({ at: _at, order: _order, ...question }) => question);
}

/** A string that changes when a thread's list of waiting questions does, so a screen can subscribe to it as a primitive. */
export function pendingSignature(threadIds: readonly string[], threadData: Record<string, ThreadSlice | undefined>) {
  return pendingQuestions(threadIds, threadData)
    .map((question) => `${question.threadId}:${question.requestId}:${question.request?.responseCapability?.type ?? ""}`)
    .join("|");
}

/** Every thread is loaded and live: only then can "this question is not waiting any more" be believed. */
export function settled(threadIds: readonly string[], threadData: Record<string, ThreadSlice | undefined>) {
  return threadIds.every((id) => threadData[id]?.loaded === true && threadData[id]?.stale !== true);
}

export type DockMode = "offer" | "open";

/**
 * Whether the question takes the composer or waits. Opened already (a record of it): open. Text in the field, or a key
 * pressed a moment ago (not `quiet`): the person is writing a message, so only the one-line offer shows and Enter still sends it.
 */
export function dockMode(facts: { opened: boolean; hasText: boolean; quiet: boolean }): DockMode {
  if (facts.opened) return "open";
  return facts.hasText || !facts.quiet ? "offer" : "open";
}

/** Where a key went. */
export type KeyTarget = "composer" | "card" | "page" | "editable" | "other";

/**
 * Which option a digit chooses, or null. The digit answers only from the empty composer, from the card itself or from the
 * bare page, with nothing else open, never in the middle of a word, an IME composition, a dictation or the first half second.
 */
export function digitChoice(
  facts: {
    key: string;
    modifier: boolean;
    composing: boolean;
    repeat: boolean;
    prevented: boolean;
    target: KeyTarget;
    composerEmpty: boolean;
    overlay: boolean;
  },
  dock: {
    expanded: boolean;
    armed: boolean;
    busy: boolean;
    locked: boolean;
    dictating: boolean;
    options: number;
    text: boolean;
  },
): number | null {
  if (!/^[1-9]$/.test(facts.key) || facts.modifier || facts.composing || facts.repeat || facts.prevented) return null;
  if (facts.overlay || !dock.expanded || !dock.armed || dock.busy || dock.locked || dock.dictating || dock.text)
    return null;
  if (facts.target === "editable" || facts.target === "other") return null;
  if (facts.target === "composer" && !facts.composerEmpty) return null;
  const index = Number(facts.key) - 1;
  return index < dock.options ? index : null;
}

/** What the composer's Enter does while a question is up. */
export type EnterAction = "message" | "answer" | "hold";

/** Enter answers only a question that can take the text, only once it is armed, only when nothing is still being typed in by voice. */
export function enterAction(facts: {
  open: boolean;
  textAnswers: boolean;
  armed: boolean;
  busy: boolean;
  dictating: boolean;
  text: string;
}): EnterAction {
  if (!facts.open || !facts.textAnswers) return "message";
  if (!facts.armed || facts.busy || facts.dictating || !facts.text.trim()) return "hold";
  return "answer";
}

/** What is back in the composer when the question is over: the set-aside draft, with an unsent answer after it. */
export function giveBack(aside: string, composer: string, sentByUs: boolean) {
  const typed = sentByUs ? "" : composer;
  if (!typed.trim()) return aside || typed;
  if (!aside.trim()) return typed;
  return `${aside}\n\n${typed}`;
}

/** The set-aside draft of one conversation or room: what was in the composer when the question opened. */
export type Aside = { requestId: string; text: string };

const asideKey = (scope: string) => `bot.question.aside.${scope}`;

function readAside(scope: string): Aside | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(asideKey(scope)) ?? "null");
    if (value && typeof value === "object" && "requestId" in value && "text" in value) {
      const { requestId, text } = value;
      if (typeof requestId === "string" && typeof text === "string") return { requestId, text };
    }
  } catch {
    // storage may be unavailable or hold an older value
  }
  return null;
}

/** The records live here (and on disk), outside React: the screens read them, the effects that open and close a question write them. */
const asides = new Map<string, Aside | null>();
const asideListeners = new Set<() => void>();
export function getAside(scope: string): Aside | null {
  if (!asides.has(scope)) asides.set(scope, readAside(scope));
  return asides.get(scope) ?? null;
}
export function setAside(scope: string, aside: Aside | null) {
  asides.set(scope, aside);
  try {
    if (aside) localStorage.setItem(asideKey(scope), JSON.stringify(aside));
    else localStorage.removeItem(asideKey(scope));
  } catch {
    // the record still holds in memory for this visit
  }
  asideListeners.forEach((listener) => listener());
}
export const subscribeAside = (listener: () => void) => {
  asideListeners.add(listener);
  return () => void asideListeners.delete(listener);
};
/** Forget what is held in memory, so the next read goes to the disk (a test, a storage that changed under us). */
export const forgetAsides = () => asides.clear();

/** A short quote of the draft for the line "Your draft comes back after". */
export function draftQuote(text: string, max = 48) {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= max ? line : `${line.slice(0, max).trimEnd()}…`;
}

// ---- What this screen knows about the questions, in memory only ----

/** Requests this client answered itself: a receipt of anything else was answered somewhere else. */
const answeredHere = new Set<string>();
const resolvedElsewhere = new Set<string>();

export const markAnsweredHere = (requestId: string) => void answeredHere.add(requestId);
export const forgetAnsweredHere = (requestId: string) => void answeredHere.delete(requestId);
export const wasAnsweredHere = (requestId: string) => answeredHere.has(requestId);
const outcomeListeners = new Set<() => void>();
export const markAnsweredElsewhere = (requestId: string) => {
  resolvedElsewhere.add(requestId);
  outcomeListeners.forEach((listener) => listener());
};
export const wasAnsweredElsewhere = (requestId: string) => resolvedElsewhere.has(requestId);
export const subscribeOutcome = (listener: () => void) => {
  outcomeListeners.add(listener);
  return () => void outcomeListeners.delete(listener);
};

/** Questions the person folded to one line. Kept for the visit so a chat switch doesn't unfold them. */
const folded = new Set<string>();
const foldListeners = new Set<() => void>();
export const isFolded = (requestId: string) => folded.has(requestId);
export function setFolded(requestId: string, value: boolean) {
  if (value) folded.add(requestId);
  else folded.delete(requestId);
  foldListeners.forEach((listener) => listener());
}
export const subscribeFolded = (listener: () => void) => {
  foldListeners.add(listener);
  return () => void foldListeners.delete(listener);
};

/** The threads a dock draws the questions of now: the transcript of those threads leaves its pending question to the dock. */
const docked = new Map<string, number>();
const dockedListeners = new Set<() => void>();
export function registerDocked(threadIds: readonly string[]) {
  for (const id of threadIds) docked.set(id, (docked.get(id) ?? 0) + 1);
  dockedListeners.forEach((listener) => listener());
  return () => {
    for (const id of threadIds) {
      const left = (docked.get(id) ?? 1) - 1;
      if (left > 0) docked.set(id, left);
      else docked.delete(id);
    }
    dockedListeners.forEach((listener) => listener());
  };
}
export const isDocked = (threadId: string) => docked.has(threadId);
export const subscribeDocked = (listener: () => void) => {
  dockedListeners.add(listener);
  return () => void dockedListeners.delete(listener);
};
