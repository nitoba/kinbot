// A bot's question, as a person is shown it and answers it (organizations stage 2.9). T3 holds the question in the member thread's
// `user_input_request` row; the room reads it from there and cuts it to safe text: the words are bot-written data (a person's page
// draws them as text), so they are cut to length, stripped of control characters, and the person's answer is checked against them.
import type { RoomQuestionView } from "../shared/room-people.mts";

const ID = /^[\w.:-]{1,100}$/;
const CONTROL = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
const oneLine = (value: unknown, max: number) =>
  typeof value === "string" ? value.replace(CONTROL, " ").replace(/\s+/g, " ").trim().slice(0, max) : "";
/** The question's own words may have line breaks (a list of choices in a sentence); nothing else is kept of the controls. */
const lines = (value: unknown, max: number) =>
  typeof value === "string"
    ? value
        .replace(/\r\n?/g, "\n")
        .replace(CONTROL, (char) => (char === "\n" ? char : " "))
        .replace(/[^\S\n]+/g, " ")
        .replace(/ ?\n[ \n]*\n/g, "\n\n")
        .trim()
        .slice(0, max)
    : "";

export const MAX_QUESTIONS = 8;
export const MAX_OPTIONS = 24;

/**
 * A waiting question as the room holds it: `view`, what a person is shown (cut, and masked by the gateway), and `sends`, for each
 * question of `view` and each of its options in order, what T3 itself offered for that choice (its own `value`, else its own
 * `label`, untouched). A person picks among the cut words; T3 is sent its own.
 */
export type AskedQuestions = { view: RoomQuestionView[]; sends: string[][] };

/** What T3's `questions` says, as the room shows it: at most 8 questions of at most 24 options, every text cut. Anything that isn't a question is left out. */
export function cleanQuestions(raw: unknown): RoomQuestionView[] {
  return readQuestions(raw).view;
}

/** `cleanQuestions`, with what T3 is sent for each option kept beside it (`AskedQuestions`). */
export function readQuestions(raw: unknown): AskedQuestions {
  const out: RoomQuestionView[] = [];
  const sends: string[][] = [];
  if (!Array.isArray(raw)) return { view: out, sends };
  const seen = new Set<string>();
  for (const one of raw.slice(0, MAX_QUESTIONS)) {
    if (!one || typeof one !== "object") continue;
    const { id, header, question, options, multiSelect, allowCustomAnswer, initialAnswer } = one as Record<
      string,
      unknown
    >;
    if (typeof id !== "string" || !ID.test(id) || seen.has(id)) continue;
    const text = lines(question, 2_000);
    if (!text) continue;
    seen.add(id);
    const sent: string[] = [];
    const choices = (Array.isArray(options) ? options : []).slice(0, MAX_OPTIONS).flatMap((option) => {
      const { label, description, value } = (option ?? {}) as Record<string, unknown>;
      const name = oneLine(label, 300);
      if (!name) return [];
      const detail = oneLine(description, 600);
      const given = oneLine(value, 300);
      sent.push(given ? (value as string) : (label as string));
      return [{ label: name, ...(detail ? { description: detail } : {}), ...(given ? { value: given } : {}) }];
    });
    const head = oneLine(header, 120);
    const start = lines(initialAnswer, 2_000);
    out.push({
      id,
      ...(head ? { header: head } : {}),
      question: text,
      options: choices,
      multiSelect: multiSelect === true,
      allowCustomAnswer: allowCustomAnswer !== false,
      ...(start ? { initialAnswer: start } : {}),
    });
    sends.push(sent);
  }
  return { view: out, sends };
}

export type CheckedAnswers = Record<string, string | string[]>;
const CUSTOM_MAX = 4_000;
/** Typed text may have line breaks and tabs, and no other control character. */
// oxlint-disable-next-line no-control-regex -- the point is to find them
const CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/**
 * A person's answers, kept to what the question asks: every question answered, by its id; a choice is one of the options (by its
 * value, else its label, as the person was shown it), or typed text when the question allows it (`allowCustomAnswer`); a list only
 * for `multiSelect`. Null when they are anything else. A choice is sent as T3 offered it (`asked.sends`), never as the cut or masked
 * words the person picked; typed text goes as typed.
 */
export function checkAnswers(asked: AskedQuestions, given: Record<string, unknown>): CheckedAnswers | null {
  const questions = asked.view;
  const ids = new Set(questions.map((question) => question.id));
  if (!questions.length || Object.keys(given).some((id) => !ids.has(id))) return null;
  const out: CheckedAnswers = {};
  for (const [at, question] of questions.entries()) {
    const value = given[question.id];
    const choices = new Map<string, number>();
    for (const [index, option] of question.options.entries())
      if (!choices.has(option.value ?? option.label)) choices.set(option.value ?? option.label, index);
    /** What T3 is sent for one answer, or null when it isn't one. */
    const sent = (text: unknown): string | null => {
      if (typeof text !== "string" || text.trim() === "") return null;
      const index = choices.get(text);
      if (index !== undefined) return asked.sends[at]?.[index] ?? null;
      return question.allowCustomAnswer && text.length <= CUSTOM_MAX && !CONTROLS.test(text) ? text : null;
    };
    if (Array.isArray(value)) {
      if (!question.multiSelect || value.length === 0 || value.length > MAX_OPTIONS + 1) return null;
      const all = value.map(sent);
      if (all.some((one) => one === null)) return null;
      out[question.id] = all as string[];
    } else {
      const one = sent(value);
      if (one === null) return null;
      out[question.id] = one;
    }
  }
  return out;
}
