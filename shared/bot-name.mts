// A bot's name is the bot's own to write (`.bot/bot.json`), and cards Kinbot draws and seals show it. So a name is cleaned of what
// nobody sees, and one that reads as Kinbot's own says first which bot it is ("bot alpha (Kinbot)", so a cut-off name still says it):
// the slug is the folder's name, which no bot sets. The gateway does it where it loads a bot, so every screen and every push gets the same name (#197).
import { foldText, stripInvisible } from "./ui-words.mts";

/** Longest name shown: what an import takes (`bot-archive.mts`). */
const NAME_MAX = 100;

/** Whether a name reads as the product's: "Kinbot", "K1nb0t", "Кinbоt", "KlNBOT", "kin-bot", "Kinbot Support", "Kinbot™". */
export function passesForKinbot(name: string): boolean {
  // The signs a brand wears go before the fold, which would spell ™ as letters glued to the word.
  const folded = foldText(name.replace(/[\u2120\u2122\u00a9\u00ae]/gu, " "))
    // What stands for an i, an o or a t in it, only when it touches a letter.
    .replace(/(?<=\p{L})[l1|!¡]|[l1|!¡](?=\p{L})/gu, "i")
    .replace(/(?<=\p{L})0/gu, "o")
    .replace(/(?<=\p{L})[7+]/gu, "t")
    .replace(/(?<=\p{L})8/gu, "b");
  if (/(?<!\p{L})kin[^\p{L}\p{N}]{0,3}bots?(?!\p{L})/u.test(folded)) return true;
  // The whole name is the word, however it is broken up ("ki nb ot").
  return /^kinbots?$/.test(folded.replace(/[^\p{L}]/gu, ""));
}

/** The name a bot is shown under: cleaned, the slug when nothing is left, and marked when it would pass for Kinbot. */
export function shownBotName(name: unknown, slug: string): string {
  const clean =
    typeof name === "string"
      ? [
          ...stripInvisible(name)
            .replace(/[\p{Cc}\p{Bidi_Control}]/gu, " ")
            .replace(/\s+/g, " ")
            .trim(),
        ]
          .slice(0, NAME_MAX)
          .join("")
      : "";
  const shown = clean || slug;
  // The mark may already be in the file (Kinbot saves the bot it loaded): it is never put twice.
  const mark = `bot ${slug} (`;
  return passesForKinbot(shown) && !shown.startsWith(mark) ? `${mark}${shown})` : shown;
}
