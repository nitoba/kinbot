// The skills bots offer to learn (DESIGN.md, section 51): one record per offer, what the owner said, and what was saved. A bot only
// ever adds an offer (skill-offer-mcp.mts). The owner's yes writes the skill, through the same path as a bot's change to itself
// (self-changes.mts: both skill folders, and Undo), and only when the file is, letter for letter, what the page showed.
//
// The file is in the keys' folder, out of a bot's reach. A "Not now" stays in it, so the same work isn't offered again; one nobody
// answered goes quiet after OFFER_DAYS and isn't offered again for a month.
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import {
  cleanSkillText,
  hasUnseen,
  OFFER_DAYS,
  skillFile,
  skillNameOf,
  skillTextProblem,
  type OfferAccept,
  type OfferPreview,
  type OffersAnswer,
  type OfferState,
  type SkillOffer,
  type SkillText,
} from "../shared/skill-offers.mts";
import { callHash } from "./call-approvals.mts";
import { memoryTextError } from "./memory.mts";
import { replaceFile } from "./safe-write.mts";
import { CHANGE_LIMITS, DIFF_LINES, shortDiff, SKILL_NAME } from "./self-changes.mts";
import { parseFrontmatter } from "./skills-tree.mts";
import { mayBeSameWork, sameWork, type Work } from "./skill-offer-same.mts";

const DAY = 86_400_000;
/** How long after a "Not now" the bot offers nothing at all. */
export const REST_MS = 3 * DAY;
/** How long one that nobody answered isn't made again; after two in a row, how long that bot offers nothing. */
const QUIET_MS = 30 * DAY;
/** What was said no to is kept this many times a bot; the oldest goes first. */
const MAX_KEPT = 120;
/** How long a decided card stays where it was. */
const RECEIPT_MS = 2 * DAY;

/** An offer as the file keeps it: of a change to the instructions, the whole texts too, which no page is sent. */
type Kept = SkillOffer & { change?: { before: string; after: string } };
type Stored = { version: 1; offers: Kept[]; off: string[] };
const shownOf = ({ change: _change, ...offer }: Kept): SkillOffer => offer;
const STATES = new Set<OfferState>(["open", "learned", "declined", "expired", "undone"]);

const failure = (message: string, status: number, code: string) => Object.assign(new Error(message), { status, code });

export const offerHash = (offer: Pick<Kept, "text" | "gist" | "outside" | "change">) =>
  callHash({
    text: offer.text,
    gist: offer.gist,
    outside: offer.outside,
    ...(offer.change ? { change: offer.change } : {}),
  });

/**
 * Why these words can't be saved as a skill, or null. The same refusals the memory has (a password or a key, hidden characters, words
 * that try to change a bot's rules), and nothing an agent would run. `mask`: what the Vault holds is a secret whatever it looks like.
 */
export function refusedText(text: SkillText, mask: (value: string) => string): string | null {
  const problem = skillTextProblem(text);
  if (problem) return problem;
  const all = [text.title, text.when, ...text.steps].join("\n");
  if (mask(all) !== all) return "secret";
  const found = memoryTextError(all);
  return found ? (/secret/u.test(found) ? "secret" : "override") : null;
}

/** The file for these words, read back as an agent would: only a name and a description in its header. */
export function safeSkillFile(name: string, text: SkillText): string {
  const file = skillFile(name, text);
  const { meta } = parseFrontmatter(file);
  if (!SKILL_NAME.test(name) || meta.invalid || meta.hooks || meta.allowedTools || meta.name !== name)
    throw failure("Those words can't be saved as a skill.", 400, "text");
  return file;
}

/** Why a change to the instructions can't be drawn line by line for the owner, or null: what they would say yes to must all be there. */
export function refusedInstructions(before: string, after: string, mask: (value: string) => string): string | null {
  if (!after.trim()) return "text is required: the whole new instructions.";
  if (after.length > CHANGE_LIMITS.text) return `At most ${CHANGE_LIMITS.text} characters.`;
  if ([before, after].some((text) => text.split("\n").length > DIFF_LINES))
    return `Instructions over ${DIFF_LINES} lines are changed by the owner, in the Instructions tab.`;
  const added = shortDiff(before, after, Number.POSITIVE_INFINITY).diff.filter((line) => line.op === "+");
  if (added.some((line) => hasUnseen(line.text)))
    return "The words hold characters nobody can see. Write them plainly.";
  if (added.some((line) => mask(line.text) !== line.text))
    return "The words hold something that looks like a password or a key. Leave it out: those belong in the Vault.";
  return null;
}

/** What the gateway does to a bot's folder for an offer. */
export type OfferSkills = {
  /** The skill's SKILL.md, null when there is none, `taken` when its folder holds something else. */
  read(slug: string, name: string): Promise<{ text: string | null; taken: boolean }>;
  /** Writes it through the bot's own changes, with Undo; the change's id. */
  write(slug: string, name: string, file: string, words: { summary: string; detail: string }): Promise<string>;
  undo(slug: string, changeId: string): Promise<boolean>;
  /** The bot's own instructions, and the change to them, with Undo; null when they are no longer `before`. */
  instructions(slug: string): Promise<string>;
  /** Why this text wouldn't be saved as them, or null. */
  instructionsProblem(slug: string, text: string): Promise<string | null>;
  instruct(
    slug: string,
    change: { before: string; after: string },
    words: { summary: string; detail: string },
  ): Promise<string | null>;
};
export type OfferBot = { slug: string; name: string; remote: boolean };

export type NewOffer = Pick<
  SkillOffer,
  "bot" | "text" | "gist" | "times" | "since" | "sources" | "outside" | "place" | "similar" | "asked"
>;
/** A change to a bot's own instructions, for the owner to say yes to. */
export type NewInstructions = Pick<SkillOffer, "bot" | "outside" | "place" | "sources"> & {
  summary: string;
  detail: string;
  after: string;
  /** The owner themselves asked for it, now, in a conversation of theirs alone. */
  asked?: boolean;
};
/** Why a bot's offer wasn't made. `declined`: the owner said no to it; `ask`: these were, and only the bot can tell if it is one. */
export type OfferRefusal =
  | { reason: "off" | "waiting" | "resting" | "declined" | "quiet" | "unanswered" }
  | { reason: "ask"; declined: { id: string; title: string; when: string }[] };

/** An offer as the file should hold it; anything else in it is left out. */
const valid = (one: Kept | null) =>
  Boolean(
    one &&
    typeof one.id === "string" &&
    STATES.has(one.state) &&
    typeof one.bot?.slug === "string" &&
    typeof one.hash === "string" &&
    Array.isArray(one.text?.steps) &&
    Array.isArray(one.sources) &&
    Array.isArray(one.outside) &&
    Array.isArray(one.learned) &&
    // One without its texts can't be said yes to, and is no skill either.
    Boolean(one.instructions) === (typeof one.change?.before === "string" && typeof one.change.after === "string"),
  );
const workOf = (offer: Pick<SkillOffer, "text" | "gist">): Work => ({
  title: offer.text.title,
  when: offer.text.when,
  gist: offer.gist,
});
const refused = (refusal: OfferRefusal) => ({ refused: refusal });

export function createSkillOffers({
  file,
  beforeWrite = () => {},
  skills,
  botsFor,
  heardBy,
  mask,
  words,
  now = () => Date.now(),
  onChange = () => {},
  onAsked = () => {},
  onSettled = () => {},
  log = () => {},
}: {
  file: string;
  beforeWrite?: () => void;
  skills: OfferSkills;
  /** The bots that may learn what this one offers: its organization's, itself first. */
  botsFor: (slug: string) => Promise<OfferBot[]>;
  /** Whether other people talk with this bot, in a room or a chat of their own; in doubt, yes. */
  heardBy: (slug: string) => Promise<boolean>;
  mask: (value: string) => string;
  /** The change's one line and what it means, in the owner's language. */
  words: (offer: SkillOffer, title: string, improved: boolean) => { summary: string; detail: string };
  now?: () => number;
  onChange?: () => void;
  onAsked?: (offer: SkillOffer) => void;
  onSettled?: (offer: SkillOffer) => void;
  log?: (line: string) => void;
}) {
  let state: Stored | null = null;
  let queue: Promise<unknown> = Promise.resolve();
  const exclusive = <T,>(job: () => Promise<T>): Promise<T> => {
    const next = queue.then(job, job);
    queue = next.catch(() => {});
    return next;
  };

  /** A file that can't be read is an error, never "nobody said no": the next save would drop every "Not now". */
  async function load(): Promise<Stored> {
    if (state) return state;
    let parsed: Partial<Stored> | null = null;
    try {
      parsed = JSON.parse(await fs.readFile(file, "utf8")) as Partial<Stored>;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        throw Object.assign(new Error(`Kinbot couldn't read ${path.basename(file)}. Fix or remove that file.`), {
          status: 500,
          cause: error,
        });
    }
    return (state = {
      version: 1,
      offers: (Array.isArray(parsed?.offers) ? parsed.offers : []).filter(valid),
      off: (Array.isArray(parsed?.off) ? parsed.off : []).filter((slug) => typeof slug === "string"),
    });
  }

  async function save(next: Stored) {
    beforeWrite();
    await fs.mkdir(path.dirname(file), { recursive: true });
    await replaceFile(file, `${JSON.stringify(next)}\n`, 0o600);
    state = next;
    onChange();
  }

  /** An offer changed on a copy, so a save that fails leaves what is held as the file has it. */
  async function put(offer: Kept) {
    const held = await load();
    const offers = held.offers.map((one) => (one.id === offer.id ? offer : one));
    await save({ ...held, offers });
    return shownOf(offer);
  }
  /** One made now, beside what is there: `instead` is what it takes the place of. */
  async function add(
    wanted: Omit<Kept, "id" | "state" | "hash" | "createdAt" | "expiresAt" | "decidedAt" | "learned" | "missed">,
    instead?: Kept,
  ) {
    const held = await load();
    const at = now();
    const decidedAt = new Date(at).toISOString();
    const offer: Kept = {
      ...wanted,
      id: randomUUID(),
      state: "open",
      hash: offerHash(wanted),
      createdAt: decidedAt,
      expiresAt: new Date(at + OFFER_DAYS * DAY).toISOString(),
      decidedAt: null,
      learned: [],
      missed: [],
    };
    const gone = instead && { ...instead, state: "expired" as const, replaced: true, decidedAt };
    const next = [...held.offers.map((one) => (one.id === gone?.id ? gone : one)), offer].filter(
      // What a change to the instructions said is in the bot's own changes: nothing here looks at it again.
      (one) => !one.change || one.state === "open" || at - Date.parse(one.decidedAt ?? "") < RECEIPT_MS,
    );
    // A "no" is the last to go; what was learned is in the bot's own changes.
    while (next.filter((one) => one.bot.slug === offer.bot.slug).length > MAX_KEPT) {
      const mine = (one: SkillOffer) => one.bot.slug === offer.bot.slug && one.state !== "open";
      const index = next.findIndex((one) => mine(one) && (one.state === "expired" || one.state === "learned"));
      next.splice(index >= 0 ? index : next.findIndex(mine), 1);
    }
    await save({ ...held, offers: next });
    log(`skill offer: ${offer.bot.slug} offers ${offer.id}`);
    if (gone) onSettled(gone);
    onAsked(offer);
    return shownOf(offer);
  }

  /** What ran out of time goes quietly. */
  async function current(): Promise<Stored> {
    const held = await load();
    const late = held.offers.filter((one) => one.state === "open" && Date.parse(one.expiresAt) <= now());
    if (!late.length) return held;
    const decidedAt = new Date(now()).toISOString();
    const gone = late.map((one): SkillOffer => ({ ...one, state: "expired", decidedAt }));
    await save({ ...held, offers: held.offers.map((one) => gone.find((each) => each.id === one.id) ?? one) });
    gone.forEach((one) => onSettled(one));
    return state!;
  }

  async function find(id: string): Promise<Kept> {
    const offer = (await current()).offers.find((one) => one.id === id);
    if (!offer) throw failure("That offer isn't there any more.", 404, "gone");
    return offer;
  }

  const isHeard = (slug: string) => heardBy(slug).catch(() => true);

  /** A name for the skill that is free in this bot. */
  async function freeName(slug: string, title: string): Promise<string> {
    const base = skillNameOf(title);
    for (let n = 1; n < 50; n++) {
      const name = n === 1 ? base : `${base}-${n}`;
      const { text, taken } = await skills.read(slug, name);
      if (text === null && !taken) return name;
    }
    throw failure("There are too many skills with that name.", 409, "name-taken");
  }

  return {
    /**
     * A bot offers. `known`: what of the declined ones it said are different work. `quietly`: it answers people, so nothing of what the
     * owner declined may be told to it, and what looks alike at all isn't offered.
     */
    offer: (
      wanted: NewOffer,
      { known = [], quietly = false }: { known?: readonly string[]; quietly?: boolean } = {},
    ): Promise<{ offer: SkillOffer } | { refused: OfferRefusal }> =>
      exclusive(async () => {
        const { offers, off } = await current();
        const own = offers.filter((one) => one.bot.slug === wanted.bot.slug && !one.change && !one.replaced);
        // What the owner asks for isn't held back by what they said, or didn't, to what the bot thought of.
        if (wanted.asked)
          return {
            offer: await add(
              wanted,
              own.find((one) => one.state === "open"),
            ),
          };
        if (off.includes(wanted.bot.slug)) return refused({ reason: "off" });
        if (own.some((one) => one.state === "open")) return refused({ reason: "waiting" });
        const work = workOf(wanted);
        const declined = own.filter((one) => one.state === "declined" || one.state === "undone");
        if (declined.some((one) => sameWork(workOf(one), work))) return refused({ reason: "declined" });
        const quiet = own.some(
          (one) =>
            one.state === "expired" &&
            now() - Date.parse(one.decidedAt ?? one.expiresAt) < QUIET_MS &&
            sameWork(workOf(one), work),
        );
        if (quiet) return refused({ reason: "quiet" });
        if (declined.some((one) => one.state === "declined" && now() - Date.parse(one.decidedAt ?? "") < REST_MS))
          return refused({ reason: "resting" });
        const lastTwo = own.slice(-2);
        if (
          lastTwo.length === 2 &&
          lastTwo.every((one) => one.state === "expired") &&
          now() - Date.parse(lastTwo[1]!.decidedAt ?? lastTwo[1]!.expiresAt) < QUIET_MS
        )
          return refused({ reason: "unanswered" });
        const unsaid = declined.filter((one) => !known.includes(one.id));
        if (quietly) {
          if (declined.some((one) => mayBeSameWork(workOf(one), work))) return refused({ reason: "declined" });
        } else if (unsaid.length)
          return refused({
            reason: "ask",
            declined: unsaid.map((one) => ({ id: one.id, title: one.text.title, when: one.text.when })),
          });
        return { offer: await add(wanted) };
      }),

    /**
     * A change to the instructions of a bot others reach: it waits for the owner as an offer does. One a bot; a newer one from the same
     * conversation takes the place of the one that waits.
     */
    instruct: (wanted: NewInstructions): Promise<{ offer: SkillOffer } | { refused: "same" | "waiting" | "resting" }> =>
      exclusive(async () => {
        const { summary, detail, after, asked, ...rest } = wanted;
        const { offers } = await current();
        const waits = offers.find((one) => one.change && one.state === "open" && one.bot.slug === wanted.bot.slug);
        if (waits && waits.place.threadId !== wanted.place.threadId) return { refused: "waiting" };
        const no = offers.findLast((one) => one.change && one.state === "declined" && one.bot.slug === wanted.bot.slug);
        if (!asked && no && now() - Date.parse(no.decidedAt ?? "") < DAY) return { refused: "resting" };
        const before = await skills.instructions(wanted.bot.slug);
        const problem =
          refusedInstructions(before, after, mask) ?? (await skills.instructionsProblem(wanted.bot.slug, after));
        if (problem) throw failure(problem, 400, "text");
        const { diff } = shortDiff(before, after, Number.POSITIVE_INFINITY);
        if (!diff.length) return { refused: "same" }; // but for blank lines
        const offer = await add(
          {
            ...rest,
            text: { title: summary, when: detail, steps: [] },
            gist: "",
            times: 1,
            since: null,
            similar: null,
            change: { before, after },
            instructions: { diff: diff.map((line) => ({ ...line, text: mask(line.text) })) },
          },
          waits,
        );
        return { offer };
      }),

    /** What the page draws: what waits, what was decided a moment ago, and every "no", to change one's mind about. */
    list: (): Promise<OffersAnswer> =>
      exclusive(async () => {
        const { offers, off } = await current();
        const shown = offers.filter(
          (one) =>
            one.state === "open" ||
            (one.state === "declined" && !one.change) ||
            (one.state !== "expired" && now() - Date.parse(one.decidedAt ?? "") < RECEIPT_MS),
        );
        const open = [...new Set(shown.filter((one) => one.state === "open").map((one) => one.bot.slug))];
        const heard = await Promise.all(open.map(isHeard));
        return { offers: shown.map(shownOf), off, heard: open.filter((_, index) => heard[index]) };
      }),

    async preview(id: string): Promise<OfferPreview> {
      const offer = await exclusive(() => find(id));
      const { slug } = offer.bot;
      const similar = offer.similar ? await skills.read(slug, offer.similar.name) : null;
      return {
        offer: shownOf(offer),
        name: await freeName(slug, offer.text.title),
        bots: await Promise.all(
          (await botsFor(slug)).map(async (bot) => ({ ...bot, heard: !bot.remote && (await isHeard(bot.slug)) })),
        ),
        current: offer.similar && similar?.text ? { name: offer.similar.name, text: similar.text } : null,
      };
    },

    /** The owner's yes, once: the skill is written in each bot chosen, or nothing is and it says why. */
    accept: (id: string, body: OfferAccept): Promise<SkillOffer> =>
      exclusive(async () => {
        const offer = await find(id);
        if (offer.state !== "open") throw failure("That offer was already answered.", 409, "answered");
        if (body.hash !== offer.hash)
          throw failure("The offer changed since you opened it. Read it again.", 409, "changed");
        if (offer.change) {
          const { slug, name } = offer.bot;
          if (!(body.heard ?? []).includes(slug) && (await isHeard(slug)))
            throw failure("Other people talk with this bot. Read it again.", 409, "heard");
          const changeId = await skills.instruct(slug, offer.change, {
            summary: offer.text.title,
            detail: offer.text.when,
          });
          if (!changeId) throw failure("The instructions changed since, so nothing was saved.", 409, "instructions");
          const decidedAt = new Date(now()).toISOString();
          const done = await put({ ...offer, state: "learned", decidedAt, learned: [{ slug, name, changeId }] });
          onSettled(done);
          return done;
        }
        const shown = typeof body.file === "string";
        // From the card alone: its words as the bot wrote them, for this bot only. What came from outside is read first.
        if (!shown && (offer.outside.length || (await isHeard(offer.bot.slug))))
          throw failure("Read the steps before you say yes.", 409, "read-first");
        if (!shown && (body.text || body.name || body.bots || body.mode === "improve"))
          throw failure("Send the text you were shown.", 400, "file");
        const text = shown ? cleanSkillText(body.text) : offer.text;
        const problem = refusedText(text, mask);
        if (problem) throw failure("Those words can't be saved as a skill.", 400, problem);
        const improve = body.mode === "improve";
        if (improve && !offer.similar) throw failure("There is no skill to improve.", 400, "mode");
        const { slug } = offer.bot;
        const name = improve ? offer.similar!.name : shown ? String(body.name ?? "") : await freeName(slug, text.title);
        if (!SKILL_NAME.test(name)) throw failure("That skill's name isn't one Kinbot can use.", 400, "name");
        const written = safeSkillFile(name, text);
        if (shown && body.file !== written)
          throw failure("What you were shown isn't what would be saved, so nothing was.", 409, "changed");

        const may = await botsFor(slug);
        const wanted = [...new Set(shown && Array.isArray(body.bots) ? body.bots : [slug])];
        const chosen = wanted.map((one) => may.find((bot) => bot.slug === one));
        if (!chosen.length || chosen.some((bot) => !bot)) throw failure("Pick at least one bot.", 400, "bots");
        // Who can hear it was said when it was read; somebody who came since is said first.
        if (shown)
          for (const bot of chosen as OfferBot[])
            if (!bot.remote && !(body.heard ?? []).includes(bot.slug) && (await isHeard(bot.slug)))
              throw failure("Other people talk with a bot you chose. Read it again.", 409, "heard");
        const learned: SkillOffer["learned"] = [];
        const missed: SkillOffer["missed"] = [];
        for (const bot of chosen as OfferBot[]) {
          const as = { slug: bot.slug, name: bot.name };
          if (bot.remote) {
            missed.push({ ...as, reason: "remote" });
            continue;
          }
          try {
            const there = await skills.read(bot.slug, name);
            // Only the skill it said it would improve is written over, and only in the bot that has it.
            if (there.taken || (there.text !== null && !(improve && bot.slug === slug)))
              missed.push({ ...as, reason: "name-taken" });
            else
              learned.push({
                ...as,
                changeId: await skills.write(bot.slug, name, written, words(offer, text.title, improve)),
              });
          } catch (error) {
            log(`skill offer: ${bot.slug} didn't get ${offer.id}: ${(error as Error).message}`);
            missed.push({ ...as, reason: "failed" });
          }
        }
        if (!learned.length)
          throw failure(
            missed[0]?.reason === "name-taken"
              ? "There is already a skill with that name."
              : missed[0]?.reason === "remote"
                ? "Skills for bots on another machine come later."
                : "The skill couldn't be saved. Nothing changed.",
            409,
            missed[0]?.reason ?? "failed",
          );
        const done = await put({
          ...offer,
          text,
          state: "learned",
          decidedAt: new Date(now()).toISOString(),
          learned,
          missed,
        });
        onSettled(done);
        return done;
      }),

    decline: (id: string): Promise<SkillOffer> =>
      exclusive(async () => {
        const offer = await find(id);
        if (offer.state === "declined") return shownOf(offer);
        if (offer.state !== "open") throw failure("That offer was already answered.", 409, "answered");
        const done = await put({ ...offer, state: "declined", decidedAt: new Date(now()).toISOString() });
        onSettled(done);
        return done;
      }),

    /** "I changed my mind": the offer waits again, as it was. */
    reopen: (id: string): Promise<SkillOffer> =>
      exclusive(async () => {
        const offer = await find(id);
        if (offer.state === "open") return shownOf(offer);
        if (offer.state !== "declined" && offer.state !== "undone")
          throw failure("That offer was already answered.", 409, "answered");
        // One of each kind waits at a time, as when a bot makes them.
        const waits = (one: Kept) =>
          one.state === "open" && one.bot.slug === offer.bot.slug && Boolean(one.change) === Boolean(offer.change);
        if ((await current()).offers.some(waits))
          throw failure("Another one from this bot is waiting. Answer it first.", 409, "waiting");
        return put({
          ...offer,
          state: "open",
          hash: offerHash(offer),
          decidedAt: null,
          learned: [],
          missed: [],
          expiresAt: new Date(now() + OFFER_DAYS * DAY).toISOString(),
        });
      }),

    /** Takes it back from every bot that learned it; one that changed since stays, and stays on the card. */
    undo: (id: string): Promise<SkillOffer> =>
      exclusive(async () => {
        const offer = await find(id);
        if (offer.state === "undone") return shownOf(offer);
        if (offer.state !== "learned") throw failure("There is nothing to undo.", 409, "answered");
        const left: SkillOffer["learned"] = [];
        for (const one of offer.learned) if (!(await skills.undo(one.slug, one.changeId))) left.push(one);
        const undone = await put({
          ...offer,
          learned: left,
          state: left.length ? "learned" : "undone",
          decidedAt: new Date(now()).toISOString(),
        });
        if (left.length)
          throw offer.change
            ? failure("The instructions changed since, so they stay.", 409, "stale-instructions")
            : failure("The skill changed since, so it stays.", 409, "stale");
        return undone;
      }),

    offers: async (slug: string) => !(await load()).off.includes(slug),
    setOffers: (slug: string, on: boolean) =>
      exclusive(async () => {
        const held = await current();
        if (held.off.includes(slug) === !on) return;
        const rest = held.off.filter((one) => one !== slug);
        await save({ ...held, off: on ? rest : [...rest, slug] });
      }),

    /** A bot that goes takes its offers and its answers with it. */
    forget: (slug: string) =>
      exclusive(async () => {
        const held = await load();
        const offers = held.offers.filter((one) => one.bot.slug !== slug);
        const off = held.off.filter((one) => one !== slug);
        if (offers.length === held.offers.length && off.length === held.off.length) return;
        await save({ version: 1, offers, off });
      }),
  };
}
export type SkillOffers = ReturnType<typeof createSkillOffers>;
