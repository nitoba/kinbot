// A change a bot wants to make to its own instructions, when what they say reaches somebody besides the owner: it isn't written. The
// owner gets a card with every line that goes and comes, where it may have come from and who may hear it, among what the bot offers to
// learn (skill-offers.mts); the yes writes it as the bot's own change, with Undo.
import { cleanMemoryText } from "../shared/memory-review.mts";
import type { InstructionsAsk } from "./self-change-mcp.mts";
import type { OfferEvidence } from "./skill-offer-evidence.mts";
import type { SkillOffers } from "./skill-offers.mts";

type ToolResult = Awaited<ReturnType<InstructionsAsk>>;
const json = (value: unknown): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(value) }] });
const no = (note: string) => json({ changed: false, note });

export function createInstructionsAsk({
  offers,
  look,
  bot: botOf,
  answersPeople,
  commonOnly,
}: {
  offers: Pick<SkillOffers, "instruct">;
  look: OfferEvidence;
  bot: (slug: string) => Promise<{ slug: string; name: string } | null>;
  answersPeople: (auth: { botSlug: string }) => Promise<boolean>;
  commonOnly: (auth: { botSlug: string; conversation?: string | null }) => Promise<boolean>;
}): InstructionsAsk {
  return async (slug, { text, summary, detail, threadId }, auth) => {
    const bot = await botOf(slug);
    if (!bot) return no("Your folder isn't on this computer.");
    const people = await answersPeople(auth);
    const found = await look(slug, {
      title: summary,
      words: [summary, detail, text].join("\n"),
      threadId,
      conversations: [],
      times: 0,
      call: {
        name: "self_change_instructions",
        matches: (input) => cleanMemoryText(input?.text) === cleanMemoryText(text),
      },
    });
    // A person's private chat, or one nobody can say whose it is: nothing of it goes to the owner.
    if ("refuse" in found)
      return no("Nothing changed: your instructions can't be changed from this conversation. Say only that.");
    const { outside, place, sources } = found;
    const spoke = people && !outside.some((one) => one.kind === "person");
    const made = await offers.instruct({
      bot,
      summary,
      detail,
      after: text,
      sources,
      place,
      outside: spoke ? [{ kind: "person", label: "" }, ...outside] : outside,
    });
    const quietly = people || place.people || place.roomId !== null || (await commonOnly(auth));
    if ("refused" in made)
      return no(
        made.refused === "same"
          ? "That is already how it is: nothing changed."
          : "Nothing changed: another change of yours to your instructions waits for the owner. Don't ask again until it is answered.",
      );
    return json({
      changed: false,
      waiting: true,
      offerId: made.offer.id,
      note: `Nothing changed yet: the owner has a card with every line, and says yes or no. ${
        quietly ? "Say only that it waits for the owner, not what it says." : "Don't describe it again at length."
      } End your turn.`,
    });
  };
}
