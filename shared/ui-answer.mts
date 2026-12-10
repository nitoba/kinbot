// (#204) What a person's tap on a bot's card becomes: one chat message, written here from the spec and what they chose, and
// the receipt the card collapses to. Nothing else comes out of a card: an answer can't approve, run or sign in anything, it
// is only words the bot reads next, like any message the person types. The page and the tests share this file.
import { stripInvisible } from "./ui-words.mts";
import { footerKeys, startsCommand, uiFields, type UiSpec } from "./ui-spec.mts";

/** What a field holds: a Choice its value (or values), a Toggle true or false, a TextField its text. */
export type UiValue = string | string[] | boolean;
export type UiValues = Record<string, UiValue>;
/** The two words a Toggle's answer needs, in the person's language. */
export type UiWords = { yes: string; no: string };
export type UiFieldProblem = "required" | "email" | "number" | "tooLong";

/**
 * A card's answer is a chat message with an id the card gives it, so a reload (or a second device) finds the card answered and
 * a resend is the same message. An answer that was cancelled in the queue and given again is `~2`, `~3`: a new message, same card.
 */
export const UI_ANSWER_PREFIX = "ui-answer:";
export const uiAnswerMessageId = (cardId: string, attempt = 1) =>
  `${UI_ANSWER_PREFIX}${cardId}${attempt > 1 ? `~${attempt}` : ""}`;
export const uiAnswerCardId = (messageId: unknown): string | null => {
  if (typeof messageId !== "string" || !messageId.startsWith(UI_ANSWER_PREFIX)) return null;
  const id = messageId.slice(UI_ANSWER_PREFIX.length).replace(/~\d{1,3}$/, "");
  return id || null;
};
/** Which try of a card's answer a message is: 1, then 2 after the first was cancelled in the queue. */
export const uiAnswerAttempt = (messageId: string): number => Number(/~(\d{1,3})$/.exec(messageId)?.[1] ?? 1);
/** A run that was taken out of the queue before it started: the bot never read its message. */
const NEVER_READ = new Set(["cancelled", "canceled", "removed"]);
type AnswerRun = { status: string; userMessageId?: string };
const isAnswerTo = (cardId: string) => (run: AnswerRun) => uiAnswerCardId(run.userMessageId) === cardId;
/** The run that carries a card's answer to the bot: waiting, running or done. One that was cancelled in the queue isn't one. */
export const answerRun = <R extends AnswerRun>(runs: readonly R[], cardId: string): R | undefined =>
  runs.filter(isAnswerTo(cardId)).find((run) => !NEVER_READ.has(run.status));
/** The first try T3 hasn't seen yet: an id it already has is the old message again, so it would take the answer and deliver nothing. */
export const nextAttempt = (runs: readonly AnswerRun[], cardId: string): number =>
  runs
    .filter(isAnswerTo(cardId))
    .filter((run) => NEVER_READ.has(run.status))
    .reduce((top, run) => Math.max(top, uiAnswerAttempt(run.userMessageId!) + 1), 1);

/** A message of a card's answer is at most this long; a text field is cut so a long paste can't make a message the bot can't take. */
export const UI_ANSWER_MAX = 1_500;

const asList = (value: UiValue | undefined): string[] =>
  Array.isArray(value) ? value : typeof value === "string" && value ? [value] : [];

/** The values a card starts with: what the bot marked as `default`, a Toggle's `default`, a TextField's `default`. */
export function initialValues(spec: UiSpec): UiValues {
  const values: UiValues = {};
  for (const field of uiFields(spec)) {
    const node = spec.elements[field.element]!;
    if (field.type === "Toggle") values[field.name] = node.props.default === true;
    else if (field.type === "TextField")
      values[field.name] = typeof node.props.default === "string" ? node.props.default : "";
    else {
      const options = optionsOf(spec, field.element);
      const wanted = asList(node.props.default as string[] | undefined).filter((value) =>
        options.some((option) => option.value === value && !option.disabled),
      );
      values[field.name] = node.props.multiple === true ? wanted : (wanted[0] ?? "");
    }
  }
  return values;
}

export type UiOption = { value: string; label: string; description?: string; disabled: boolean };
export function optionsOf(spec: UiSpec, choiceKey: string): UiOption[] {
  return (spec.elements[choiceKey]?.children ?? []).flatMap((key) => {
    const node = spec.elements[key];
    if (!node || node.type !== "Option") return [];
    return [
      {
        value: node.props.value as string,
        label: node.props.label as string,
        ...(typeof node.props.description === "string" ? { description: node.props.description } : {}),
        disabled: node.props.disabled === true,
      },
    ];
  });
}

/** What is wrong with each field, by name; a field with nothing wrong is left out. */
export function fieldProblems(spec: UiSpec, values: UiValues): Record<string, UiFieldProblem> {
  const problems: Record<string, UiFieldProblem> = {};
  for (const field of uiFields(spec)) {
    const node = spec.elements[field.element]!;
    const value = values[field.name];
    if (field.type === "Choice") {
      const required = node.props.required ?? node.props.multiple !== true;
      if (required && asList(value).length === 0) problems[field.name] = "required";
    } else if (field.type === "TextField") {
      const text = typeof value === "string" ? value.trim() : "";
      const kind = node.props.kind;
      const max = typeof node.props.maxLength === "number" ? node.props.maxLength : 200;
      if (!text) {
        if (node.props.required === true) problems[field.name] = "required";
      } else if (text.length > max) problems[field.name] = "tooLong";
      else if (kind === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(text)) problems[field.name] = "email";
      else if (kind === "number" && !Number.isFinite(Number(text.replace(",", ".")))) problems[field.name] = "number";
    }
  }
  return problems;
}

/** One field as words: the label of the option chosen (several joined with a comma), "Yes" or "No" for a Toggle, the text typed. */
function fieldWords(spec: UiSpec, name: string, values: UiValues, words: UiWords): string {
  const field = uiFields(spec).find((candidate) => candidate.name === name);
  if (!field) return "";
  const value = values[name];
  if (field.type === "Toggle") return value === true ? words.yes : words.no;
  if (field.type === "Choice") {
    const options = optionsOf(spec, field.element);
    return asList(value)
      .map((chosen) => options.find((option) => option.value === chosen)?.label ?? chosen)
      .join(", ");
  }
  return typeof value === "string" ? value.trim() : "";
}

const fill = (template: string, spec: UiSpec, values: UiValues, words: UiWords) =>
  template.replace(/\{([a-z][a-zA-Z0-9_]*)\}/g, (_, name: string) => fieldWords(spec, name, values, words));

const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value);

/** Words, never a command: T3 (or the bot's own tool) reads a message that starts with "/" as one, so it goes out quoted. */
const asWords = (text: string) => (startsCommand(text) ? `"${text.trim()}"` : text);

/** The message a button sends, exactly as it goes out: the card shows it before the tap when it isn't the button's own label. */
export function answerText(spec: UiSpec, buttonKey: string, values: UiValues, words: UiWords): string {
  return asWords(writtenAnswer(spec, buttonKey, values, words));
}

/** What a button says: its `answer` with the choices filled in, else its label (and, for the main button, the person's choices, one per line). */
function writtenAnswer(spec: UiSpec, buttonKey: string, values: UiValues, words: UiWords): string {
  const button = spec.elements[buttonKey];
  if (!button) return "";
  const label = button.props.label as string;
  if (typeof button.props.answer === "string")
    return clip(stripInvisible(fill(button.props.answer, spec, values, words)).trim() || label, UI_ANSWER_MAX);
  const lines = uiFields(spec)
    .map((field) => {
      const node = spec.elements[field.element]!;
      const value = fieldWords(spec, field.name, values, words);
      return value ? `${(node.props.label as string | undefined) ?? field.name}: ${value}` : "";
    })
    .filter(Boolean);
  const primary =
    button.props.variant === "primary" || (button.props.variant === undefined && footerKeys(spec).at(-1) === buttonKey);
  return clip(primary && lines.length ? [label, ...lines].map(stripInvisible).join("\n") : label, UI_ANSWER_MAX);
}

/** The card once answered: a title (the button's `receipt` filled in, else what was sent) and the description of what was chosen. */
export function receiptOf(
  spec: UiSpec,
  buttonKey: string,
  values: UiValues,
  words: UiWords,
): { title: string; detail: string } {
  const button = spec.elements[buttonKey];
  const template = button?.props.receipt;
  const title =
    typeof template === "string"
      ? fill(template, spec, values, words).trim()
      : ((button?.props.label as string | undefined) ?? "");
  const chosen = uiFields(spec).flatMap((field) =>
    field.type === "Choice"
      ? optionsOf(spec, field.element)
          .filter((option) => asList(values[field.name]).includes(option.value))
          .flatMap((option) => (option.description ? [option.description] : []))
      : [],
  );
  return { title: clip(title || answerText(spec, buttonKey, values, words), 120), detail: clip(chosen[0] ?? "", 100) };
}
