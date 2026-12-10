// The gateway's refusals in the owner's language. A person never sees an English sentence while Kinbot speaks Portuguese:
// a message the catalog knows is said in its Portuguese, and one it doesn't is said as a plain sentence, with the English
// kept apart as `detail` (for a log, or a "technical details" line). In English nothing changes.
import { EN, type MessageKey } from "../shared/i18n/catalog.mts";
import { ownerLocale, tr } from "./owner-language.mts";

const PREFIX = `srv.err.`;

const KEYS = new Map<string, MessageKey>(
  (Object.keys(EN) as MessageKey[]).filter((key) => key.startsWith(PREFIX)).map((key) => [EN[key], key]),
);

/** Words only an English sentence has: a message with none of them (or with an accented letter) is already someone's own language. */
const ENGLISH =
  /\b(?:the|is|isn't|are|must|not|to|of|for|this|that|with|your|can't|couldn't|didn't|be|was|has|have|and|or|it|you)\b/i;

/** The body of an error response: the message in the owner's language, and the English as `detail` when it was replaced. */
export function localizedError(message: string): { error: string; detail?: string } {
  if (ownerLocale() === "en") return { error: message };
  const known = KEYS.get(message);
  if (known) return { error: tr(known) };
  if (!ENGLISH.test(message) || /[À-ÿ]/.test(message)) return { error: message };
  return { error: tr("srv.err.unknown"), detail: message };
}
