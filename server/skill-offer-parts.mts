// The skills bots offer to learn, for a bot whose memory is in two parts (own-memory.mts). A skill is in the bot's folder, which every
// conversation reads, the ones with people too; an offer made in the owner's own chat may come from what only the owner is to know.
// So: such a bot's offers are always read first, with who may hear them; and only the owner's own conversations, shown by their
// key, are told what was declined or which chats there are. A room is common even while the owner is alone in it.
import type { LedgerBot, MemoryLedger } from "./memory-ledger.mts";
import type { OutsideSource } from "./memory-evidence.mts";
import type { MemorySources } from "./skill-offer-memory.mts";
import type { OwnMemory } from "./own-memory.mts";

type Parts = Pick<OwnMemory, "apart" | "phase" | "conversation" | "mine" | "ownBot">;

export function createOfferParts({
  own,
  common,
  botOf,
  peopleTalk,
}: {
  own: () => Parts;
  common: () => Pick<MemoryLedger, "sources" | "snapshot">;
  botOf: (slug: string) => Promise<LedgerBot | null>;
  /** Whether other people talk with the bot now. */
  peopleTalk: (slug: string) => Promise<boolean>;
}) {
  /** Each ledger that keeps what this bot remembers; it throws when one can't be told, which the offer then says. */
  async function ledgers(slug: string) {
    const bot = await botOf(slug);
    if (!bot) throw new Error("Bot not found");
    const parts = own();
    if (parts.phase(slug) === "unreadable") throw new Error("the memory's two parts can't be read");
    return [[common(), bot] as const, ...(parts.apart(slug) ? [[parts.mine, parts.ownBot(slug)] as const] : [])];
  }

  return {
    /** While the memory is in two parts what is in the bot's folder is for whoever comes, also with nobody there now. */
    heardBy: async (slug: string) => own().apart(slug) || (await peopleTalk(slug)),
    /** Whether a call may be from a conversation that isn't to hear of the owner's part. */
    commonOnly: async (auth: { botSlug: string; conversation?: string | null }) =>
      own().apart(auth.botSlug) && !(await own().conversation(auth.botSlug, auth.conversation)),
    async memory(slug: string): Promise<MemorySources> {
      const all = await Promise.all((await ledgers(slug)).map(([ledger, bot]) => ledger.sources(bot)));
      return { lines: all.flatMap((one) => one.lines), blocks: new Set(all.flatMap((one) => [...one.blocks])) };
    },
    async flags(slug: string): Promise<Record<string, { outside?: OutsideSource[] }>> {
      const flags: Record<string, { outside: OutsideSource[] }> = {};
      for (const [ledger, bot] of await ledgers(slug))
        for (const [id, flag] of Object.entries((await ledger.snapshot(bot)).threads))
          flags[id] = { outside: [...(flags[id]?.outside ?? []), ...(flag.outside ?? [])] };
      return flags;
    },
  };
}
