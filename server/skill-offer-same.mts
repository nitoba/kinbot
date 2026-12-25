// Whether two offers are of the same kind of work, however they are worded: what "Not now" is remembered by (skill-offers.mts), and
// what finds a skill the bot already has. Words are compared by their stems, without accents and without the words any work has.
// It can't know that a bill and an invoice are one: for that the bot is shown what was declined and asked (skill-offer-mcp.mts).
import { fold } from "../shared/fold.mts";

const COMMON = new Set(
  (
    "a ao aos as com como da das de do dos e em essa esse esta este isso isto mais me meu minha na nas no nos o os ou para pela pelo por " +
    "pra que quando se sem seu sua ter um uma voce fazer faz feito pedir pede pediu mandar manda mandou enviar usar quiser precisar cada " +
    "toda todo novo nova sobre entre ate the an and any are at by can do does each for from get give has have how i if in into is it its " +
    "make my of on or send sent so some that this to use used want wants when whenever with you your ask asks asked new every about up"
  ).split(" "),
);

/** The words that say what the work is, cut to where their endings change ("faturas", "fatura"). */
export function stems(text: string): Set<string> {
  const found = new Set<string>();
  for (const word of fold(text).split(/[^\p{L}\p{N}]+/u)) {
    if (word.length < 3 || COMMON.has(word)) continue;
    found.add(word.length > 5 ? word.slice(0, 5) : word.replace(/s$/u, ""));
  }
  return found;
}

const shared = (a: Set<string>, b: Set<string>) => [...a].filter((stem) => b.has(stem)).length;
/** How much of the shorter one is in the other. */
const overlap = (a: Set<string>, b: Set<string>) => (a.size && b.size ? shared(a, b) / Math.min(a.size, b.size) : 0);

export type Work = { title: string; when: string; gist?: string };
const wordsOf = ({ title, when, gist = "" }: Work) => stems(`${title} ${when} ${gist}`);

export function sameWork(a: Work, b: Work): boolean {
  const titles = [stems(a.title), stems(b.title)] as const;
  const inTitles = shared(...titles);
  if (inTitles >= 2 && overlap(...titles) >= 0.6) return true;
  if (inTitles === 1 && titles[0].size === 1 && titles[1].size === 1) return true;
  const whole = [wordsOf(a), wordsOf(b)] as const;
  return shared(...whole) >= 3 && overlap(...whole) >= 0.5;
}

/** Whether they have any telling word in common: enough to stay quiet where nobody may be asked. */
export const mayBeSameWork = (a: Work, b: Work) => shared(wordsOf(a), wordsOf(b)) > 0;
