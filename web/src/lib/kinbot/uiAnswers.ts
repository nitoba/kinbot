// (#204) What a person chose on a card, kept on this device so its receipt can say it ("Plan B chosen") and show the
// options as they were chosen when the card is opened again after a reload. The answer itself is the chat message; this is
// only the choices behind it. Another device, or a browser with no storage, still shows the receipt from the message's own words.
import type { UiValues } from "../../../../shared/ui-answer.mts";

export type StoredAnswer = { button: string; values: UiValues; /** The message it sent. */ text: string; at: number };
const KEY = "kinbot.uiAnswers";
const ATTEMPTS = "kinbot.uiAttempts";
const MAX = 60;

const read = <T>(store: string): Record<string, T> => {
  try {
    const parsed = JSON.parse(localStorage.getItem(store) ?? "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

export const storedAnswer = (threadId: string, cardId: string): StoredAnswer | null => {
  const found = read<StoredAnswer>(KEY)[`${threadId}:${cardId}`];
  return found && typeof found.button === "string" && found.values && typeof found.values === "object" ? found : null;
};

/** The try this device is at: after a cancelled answer the next one is a new message, or T3 would take it for the old one. */
export const storedAttempt = (threadId: string, cardId: string): number => {
  const found = read<number>(ATTEMPTS)[`${threadId}:${cardId}`];
  return Number.isInteger(found) && found! > 0 ? Math.min(found!, 999) : 1;
};

export function rememberAttempt(threadId: string, cardId: string, attempt: number) {
  try {
    const all = Object.entries({ ...read<number>(ATTEMPTS), [`${threadId}:${cardId}`]: attempt });
    localStorage.setItem(ATTEMPTS, JSON.stringify(Object.fromEntries(all.slice(-MAX))));
  } catch {
    // the thread's own runs say it too
  }
}

export function rememberAnswer(threadId: string, cardId: string, answer: StoredAnswer) {
  try {
    const all = { ...read<StoredAnswer>(KEY), [`${threadId}:${cardId}`]: answer };
    const newest = Object.entries(all)
      .toSorted((a, b) => b[1].at - a[1].at)
      .slice(0, MAX);
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(newest)));
  } catch {
    // the receipt falls back to the message's own words
  }
}

export function forgetAnswer(threadId: string, cardId: string) {
  try {
    const all = read<StoredAnswer>(KEY);
    delete all[`${threadId}:${cardId}`];
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    // nothing to undo
  }
}
