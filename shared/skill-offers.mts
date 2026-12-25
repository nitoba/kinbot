// A bot offers to learn a kind of work it was asked for several times (DESIGN.md, section 51). What the page and the gateway share:
// the offer as it is shown, and the exact file it becomes. The page draws the file with `skillFile` and sends it back with the
// person's yes; the gateway draws it again and saves only when both are the same, so nothing is saved that wasn't on the screen.
import { hasHiddenCharacters } from "./plain-text.mts";

export const OFFER_LIMITS = Object.freeze({
  title: 60,
  gist: 160,
  when: 240,
  step: 400,
  steps: 12,
  conversations: 8,
  /** A bot offers only what it was asked for at least this many times. */
  times: 3,
});
/** An offer nobody answered goes by itself after this long. */
export const OFFER_DAYS = 7;

/** What a skill made this way holds, all of it: words, never a program, a hook or a permission. */
export type SkillText = { title: string; when: string; steps: string[] };

/** What part of an offer came from: content of outside, another person's words, the bot's own work log, or what Kinbot couldn't tell. */
export type OfferOutside = {
  kind: "web" | "email" | "file" | "other" | "person" | "unknown" | "diary";
  label: string;
};

export type OfferState = "open" | "learned" | "declined" | "expired" | "undone";

export type SkillOffer = {
  id: string;
  bot: { slug: string; name: string };
  state: OfferState;
  text: SkillText;
  /** One line on what it does, for the card only: it isn't saved. */
  gist: string;
  /** What the yes is given to: it changes when any word of the offer does. */
  hash: string;
  times: number;
  /** Since when, when every time was in a conversation of its own; else null. */
  since: string | null;
  sources: { threadId: string; title: string }[];
  outside: OfferOutside[];
  /** Where it was offered; `people`: others read that conversation, so the card says only the owner sees it. */
  place: { threadId: string | null; roomId: string | null; people: boolean };
  /** A skill of the bot's own that does much the same, and may be improved instead. */
  similar: { name: string; title: string } | null;
  createdAt: string;
  expiresAt: string;
  decidedAt: string | null;
  /** The owner asked for it in so many words, in a conversation of their own. */
  asked?: boolean;
  /** Another one the owner asked for took its place. */
  replaced?: boolean;
  /**
   * Not a skill: a change to the bot's own instructions, every line of it. `text.title` is the bot's sentence on it, and `text.when` what it
   * means. A bot others reach doesn't write them by itself (self-change-mcp.mts).
   */
  instructions?: { diff: { op: "-" | "+"; text: string }[] };
  /** Who learned it, and the change each can undo. */
  learned: { slug: string; name: string; changeId: string }[];
  /** Who was chosen and didn't get it, in plain words. */
  missed: { slug: string; name: string; reason: "name-taken" | "remote" | "failed" }[];
};

export type OffersAnswer = {
  offers: SkillOffer[];
  /** The bots that don't offer. */
  off: string[];
  /** Of the bots with an open offer, the ones other people talk with: what they learn may be heard there, so it is read first. */
  heard: string[];
};

/** What "See first" needs besides the offer: the file's name, who can learn it, and what is there to improve. */
export type OfferPreview = {
  offer: SkillOffer;
  /** The folder the skill gets: free in the bot that offers. */
  name: string;
  bots: { slug: string; name: string; remote: boolean; /** Other people talk with it. */ heard: boolean }[];
  /** The skill it would improve, as it is now; null when there is none. */
  current: { name: string; text: string } | null;
};

/** The person's yes. Without `file` it is the offer as the card showed it; with it, what "See first" showed. */
export type OfferAccept = {
  hash: string;
  mode?: "new" | "improve";
  name?: string;
  text?: SkillText;
  file?: string;
  bots?: string[];
  /** The chosen bots the page said other people talk with. */
  heard?: string[];
};

const line = (value: unknown) => (typeof value === "string" ? value.replace(/\s+/gu, " ").trim() : "");

/** Words as they were sent, each on one line; a step's own number is taken off, as the file numbers them. */
export function cleanSkillText(value: unknown): SkillText {
  const found = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  return {
    title: line(found.title),
    when: line(found.when),
    steps: (Array.isArray(found.steps) ? found.steps : [])
      .map((step) => line(step).replace(/^(?:\d{1,2}[.)]|[-*•])\s+/u, ""))
      .filter(Boolean),
  };
}

export type SkillTextProblem = "title" | "when" | "steps" | "step" | "hidden" | "runs" | "at" | "fence";

// Characters that draw nothing, or a blank: a person can't see them, and a model reads them (zero-width, soft hyphen, tags, fillers,
// the empty braille pattern, the empty note head). A joiner and a presentation mark are only fine where an emoji is made of them.
const UNSEEN = new RegExp(
  [
    "[\\u00ad\\u034f\\u115f\\u1160\\u17b4\\u17b5\\u180b-\\u180f\\u200b\\u200c\\u2060-\\u2064\\u206a-\\u206f\\u2800\\u3164]",
    "[\\ufe00-\\ufe0e\\ufeff\\uffa0\\ufff9-\\ufffc]",
    "[\\u{1d159}\\u{1d173}-\\u{1d17a}\\u{e0000}-\\u{e0fff}]",
    "(?<![\\p{Extended_Pictographic}\\p{Emoji_Modifier}\\ufe0f])\\u200d",
    "\\u200d(?!\\p{Extended_Pictographic})",
    "(?<![\\p{Extended_Pictographic}0-9#*])\\ufe0f",
  ].join("|"),
  "u",
);
/** Whether there is anything in these words that nobody would see on the screen. */
export const hasUnseen = (text: string) => hasHiddenCharacters(text) || UNSEEN.test(text);
/**
 * What an agent does something with when it opens a skill, before any model reads it: Claude Code runs a command written as
 * !`command` or in a ```! block, and puts a file named with @ in the text. A skill made here is words only.
 */
const RUNS = /!\s*`|`{3,}|~{3,}/u;
/** An @ that starts a word, whatever comes after: "@LICENSE" and `@"my notes/a.md"` are files as much as "@a/b.md". Not an e-mail's. */
const AT = /(?<![\p{L}\p{N}._%+-])@(?=\S)/u;

/** Why these words can't be a skill, or null. The page says it beside the field; the gateway refuses the save. */
export function skillTextProblem(text: SkillText): SkillTextProblem | null {
  if (!text.title || text.title.length > OFFER_LIMITS.title) return "title";
  if (!text.when || text.when.length > OFFER_LIMITS.when) return "when";
  if (!text.steps.length || text.steps.length > OFFER_LIMITS.steps) return "steps";
  if (text.steps.some((step) => step.length > OFFER_LIMITS.step)) return "step";
  const all = [text.title, text.when, ...text.steps].join("\n");
  if (hasUnseen(all)) return "hidden";
  // Where a header ends is read in more than one way (skills-tree.mts): words that look like its fence are refused.
  if (all.includes("---")) return "fence";
  return RUNS.test(all) ? "runs" : AT.test(all) ? "at" : null;
}

const sentence = (text: string) => (/[.!?…]$/u.test(text) ? text : `${text}.`);

/** The whole SKILL.md: a header with a name and when to use it, and nothing else in it, then the words. */
export function skillFile(name: string, { title, when, steps }: SkillText): string {
  return [
    "---",
    `name: ${name}`,
    // JSON's strings are YAML's: a quote or a colon in the words can't open another key.
    `description: ${JSON.stringify(`${sentence(title)} ${sentence(when)}`)}`,
    "---",
    "",
    `# ${title}`,
    "",
    sentence(when),
    "",
    ...steps.map((step, index) => `${index + 1}. ${step}`),
    "",
  ].join("\n");
}

/** A folder's name from a title: "Conferir a fatura do cartão" is conferir-a-fatura-do-cartao. */
export function skillNameOf(title: string): string {
  const name = title
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 48)
    .replace(/-+$/u, "");
  return name || "habilidade";
}
