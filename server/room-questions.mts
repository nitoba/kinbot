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

/** What T3's `questions` says, as the room shows it: at most 8 questions of at most 24 options, every text cut. Anything that isn't a question is left out. */
export function cleanQuestions(raw: unknown): RoomQuestionView[] {
  if (!Array.isArray(raw)) return [];
  const out: RoomQuestionView[] = [];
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
    const choices = (Array.isArray(options) ? options : []).slice(0, MAX_OPTIONS).flatMap((option) => {
      const { label, description, value } = (option ?? {}) as Record<string, unknown>;
      const name = oneLine(label, 300);
      if (!name) return [];
      const detail = oneLine(description, 600);
      const given = oneLine(value, 300);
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
  }
  return out;
}

export type CheckedAnswers = Record<string, string | string[]>;
const CUSTOM_MAX = 4_000;
/** Typed text may have line breaks and tabs, and no other control character. */
// oxlint-disable-next-line no-control-regex -- the point is to find them
const CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/**
 * A person's answers, kept to what the question asks: every question answered, by its id; a choice is one of the options (by its
 * value, else its label), or typed text when the question allows it (`allowCustomAnswer`); a list only for `multiSelect`. Null when
 * they are anything else.
 */
export function checkAnswers(
  questions: readonly RoomQuestionView[],
  given: Record<string, unknown>,
): CheckedAnswers | null {
  const ids = new Set(questions.map((question) => question.id));
  if (!questions.length || Object.keys(given).some((id) => !ids.has(id))) return null;
  const out: CheckedAnswers = {};
  for (const question of questions) {
    const value = given[question.id];
    const choices = new Set(question.options.flatMap((option) => [option.value ?? option.label]));
    const fine = (text: unknown): text is string =>
      typeof text === "string" &&
      text.trim() !== "" &&
      (choices.has(text) || (question.allowCustomAnswer && text.length <= CUSTOM_MAX && !CONTROLS.test(text)));
    if (Array.isArray(value)) {
      if (!question.multiSelect || value.length === 0 || value.length > MAX_OPTIONS + 1 || !value.every(fine))
        return null;
      out[question.id] = value;
    } else if (fine(value)) out[question.id] = value;
    else return null;
  }
  return out;
}
