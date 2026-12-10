// A bot's name is the bot's own to write (`.bot/bot.json`), and cards Kinbot draws and seals show it. So a name is cleaned of what
// nobody sees, and one that reads as Kinbot's own says first which bot it is ("bot alpha (Kinbot)", so a cut-off name still says it):
// the slug is the folder's name, which no bot sets. The gateway does it where it loads a bot, so every screen and every push gets the same name (#197).
import { foldText, stripInvisible } from "./ui-words.mts";

/** Longest name shown: what an import takes (`bot-archive.mts`). */
const NAME_MAX = 100;

/** Letters drawn as signs (🅺, 🅚, 🇰), which the fold leaves alone. */
const letterSigns = (name: string) =>
  name.replace(/[\u{1f150}-\u{1f169}\u{1f170}-\u{1f189}\u{1f1e6}-\u{1f1ff}]/gu, (sign) => {
    const code = sign.codePointAt(0)!;
    return String.fromCodePoint(97 + code - (code >= 0x1f1e6 ? 0x1f1e6 : code >= 0x1f170 ? 0x1f170 : 0x1f150));
  });
/** What is written against the word and still leaves it the product's: "thekinbot". A capital K starts a word by itself ("SuperKinbot"). */
const BEFORE = "the|my|your|real|official|app|ask|meu|minha|seu|sua|o|oficial|equipe|suporte|team|support";

/**
 * Whether a name reads as the product's: "Kinbot", "K1nb0t", "Кinbоt", "KlNBOT", "kin-bot", "Kinbot Support", "KinbotApp",
 * "TheKinbot", "Kinbot™". Two plain words, "Kin Bot", are a bot called Kin.
 */
export function passesForKinbot(name: string): boolean {
  // The signs a brand wears go before the fold, which would spell ™ as letters glued to the word.
  const folded = foldText(
    letterSigns(name.replace(/[\u2120\u2122\u00a9\u00ae]/gu, " ")).replace(/(?<=[\p{Ll}\p{N}])(?=K)/gu, " "),
  )
    // What stands for an i, an o or a t in it, only when it touches a letter.
    .replace(/(?<=\p{L})[l1|!¡]|[l1|!¡](?=\p{L})/gu, "i")
    .replace(/(?<=\p{L})[0@]/gu, "o")
    .replace(/(?<=\p{L})[7+]/gu, "t")
    .replace(/(?<=\p{L})8/gu, "b");
  if (/(?<!\p{L})kin(?!\s+bot)[^\p{L}\p{N}]{0,3}bots?(?!\p{L})/u.test(folded)) return true;
  if (new RegExp(`(?<!\\p{L})(?:${BEFORE})?kinbot`, "u").test(folded)) return true;
  // The whole name is the word, however it is broken up ("ki nb ot").
  return !/^\P{L}*kin\s+bots?\P{L}*$/u.test(folded) && /^kinbots?$/.test(folded.replace(/[^\p{L}]/gu, ""));
}

const clean = (value: unknown, max = NAME_MAX) =>
  typeof value === "string"
    ? [
        ...stripInvisible(value)
          .replace(/[\p{Cc}\p{Bidi_Control}]/gu, " ")
          .replace(/\s+/g, " ")
          .trim(),
      ]
        .slice(0, max)
        .join("")
    : "";

function marked(shown: string, slug: string): string {
  // The mark may already be in the file (Kinbot saves the bot it loaded): it is never put twice.
  const mark = `bot ${slug} (`;
  return passesForKinbot(shown) && !shown.startsWith(mark) ? `${mark}${shown})` : shown;
}

/** The name a bot is shown under: cleaned, the slug when nothing is left, and marked when it would pass for Kinbot. */
export const shownBotName = (name: unknown, slug: string): string => marked(clean(name) || slug, slug);

/** The line under its name, the bot's own words too: cleaned and marked the same way. */
export const shownBotLabel = (label: unknown, slug: string): string => marked(clean(label), slug);

/** Longest conversation title Kinbot puts inside a sentence of its own. */
const TITLE_MAX = 80;
/** A conversation's title, which a bot may change, as Kinbot quotes it: cleaned, cut, and with no quote mark that would end the quote. */
export function shownTitle(title: unknown): string {
  const whole = clean(title, TITLE_MAX + 1).replace(/["“”„‟«»＂]/gu, "'");
  return [...whole].length > TITLE_MAX
    ? [...whole]
        .slice(0, TITLE_MAX - 1)
        .join("")
        .trimEnd() + "…"
    : whole;
}
