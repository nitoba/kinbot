// (#204) What a person chose on a card, kept on this device so its receipt can say it ("Plan B chosen") and show the
// options as they were chosen when the card is opened again after a reload. The answer itself is the chat message; this is
// only the choices behind it. Another device, or a browser with no storage, still shows the receipt from the message's own words.
import type { UiValues } from "../../../../shared/ui-answer.mts";

export type StoredAnswer = { button: string; values: UiValues; at: number };
const KEY = "kinbot.uiAnswers";
const MAX = 60;

const read = (): Record<string, StoredAnswer> => {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

export const storedAnswer = (threadId: string, cardId: string): StoredAnswer | null =>
  read()[`${threadId}:${cardId}`] ?? null;

export function rememberAnswer(threadId: string, cardId: string, answer: StoredAnswer) {
  try {
    const all = { ...read(), [`${threadId}:${cardId}`]: answer };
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
    const all = read();
    delete all[`${threadId}:${cardId}`];
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    // nothing to undo
  }
}
