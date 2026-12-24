// In a room, what the bot didn't know there and knows with the owner alone (section 50 of the design: "uma linha que só você vê"). The
// gateway works it out from the owner's part of the memory when the owner's own page asks, and answers that page only: it is never
// written in the room, told to the bot, kept or pushed.
import { foldText, type MemoryEntry } from "../shared/memory-review.mts";

/** Words that say nothing of what a message is about, in Portuguese and English, folded. */
const COMMON = new Set(
  (
    "para pelo pela pelos pelas como quando onde qual quais quem porque isso isto esse essa este esta aquele aquela mais menos muito muita " +
    "todo toda todos todas nosso nossa nossos nossas seu sua seus suas meu minha voce voces eles elas dele dela deles delas ainda agora hoje " +
    "ontem amanha depois antes aqui sobre entre tambem fazer faca manda mandar envia enviar pode podem preciso precisa favor obrigado sabe " +
    "that this with from your yours have what when where which about there their them they then than will would could should please send " +
    "make need know today tomorrow after before into also some more just like tell show give"
  ).split(" "),
);
/** The bot says that it doesn't know. A question alone is no sign of it, and neither is something it can't do. */
const UNSURE =
  /\bnao (?:sei|encontr(?:o|ei)|ach(?:o|ei) (?:nada|nenhum|registro|informac)|conheco|consta|me lembro|tenho (?:nada|nenhum|registro|informac|ess[ae]|iss?to|isso|como saber))|\b(?:don't|do not|didn't|can't|cannot|couldn't) (?:know|find|remember|have (?:any|that|this|it|a record|information))|\bno (?:record|idea)\b/u;

const wordsOf = (text: string) =>
  [...new Set(foldText(text).match(/[\p{L}\p{N}]{4,}/gu) ?? [])].filter((word) => !COMMON.has(word));
/** The same word, or the same with another ending ("contador", "contadora"; "invoice", "invoices"). */
const alike = (a: string, b: string) =>
  a === b ||
  (a.length >= 5 && b.length >= 5 && Math.abs(a.length - b.length) <= 2 && (a.startsWith(b) || b.startsWith(a)));
const has = (words: readonly string[], word: string) => words.some((one) => alike(one, word));
/** In at most this many of the owner's lines, or a word says too little to go by. */
const RARE = 2;
/** This many of them in common with what was asked: one alone is as often another matter. */
const TOGETHER = 2;

/** The one line of the owner's part to offer for this exchange, or null: better none than one that has nothing to do with it. */
export function hintFor(
  {
    message,
    reply,
    names,
  }: {
    message: string;
    reply: string;
    /** The bots of the room, and the people who reach them. */ names: readonly string[];
  },
  mine: readonly MemoryEntry[],
  common: readonly MemoryEntry[],
): MemoryEntry | null {
  if (!UNSURE.test(foldText(reply))) return null;
  const called = new Set(names.flatMap(wordsOf));
  const asked = wordsOf(message).filter((word) => !called.has(word));
  const active = (entries: readonly MemoryEntry[]) =>
    entries
      .filter((entry) => entry.status === "active" && entry.scope !== "shared")
      .map((entry) => ({ entry, words: wordsOf(entry.text) }));
  const [own, known] = [active(mine), active(common)];
  // What the bot could have used there already isn't what it was missing.
  const terms = asked
    .filter((word) => !known.some(({ words }) => has(words, word)))
    .map((word) => ({ word, lines: own.filter(({ words }) => has(words, word)).length }))
    .filter(({ lines }) => lines > 0);
  let best: { entry: MemoryEntry; score: number } | null = null;
  for (const { entry, words } of own) {
    const hits = terms.filter(({ word, lines }) => lines <= RARE && has(words, word));
    if (hits.length < TOGETHER) continue;
    const score = hits.reduce((sum, { lines }) => sum + 1 / lines, 0);
    if (!best || score > best.score) best = { entry, score };
  }
  return best?.entry ?? null;
}
