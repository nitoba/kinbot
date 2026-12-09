// whether bots may make helper bots, and every word the owner reads about it. One place, so the Settings row, the Needs you card
// and the messages the gateway sends a bot are easy to find and to translate (#68). The gateway's code and the page share the modes.

/** `always`: a bot makes helpers on its own (5 a day); `ask`: the owner decides each one in Needs you; `never`: no. */
export type HelperBotsMode = "always" | "ask" | "never";
export const HELPER_BOTS_MODES: readonly HelperBotsMode[] = ["always", "ask", "never"];
export const DEFAULT_HELPER_BOTS_MODE: HelperBotsMode = "ask";

/** A saved value is only a mode when it is exactly one of the three; anything else is the default (the safest that still works). */
export function parseHelperBotsMode(value: unknown): HelperBotsMode {
  return HELPER_BOTS_MODES.includes(value as HelperBotsMode) ? (value as HelperBotsMode) : DEFAULT_HELPER_BOTS_MODE;
}

/** How many helper bots one bot may make in 24 hours, and how many it may have waiting on the owner (waiting ones count toward the first). */
export const HELPER_BOTS_PER_DAY = 5;

export type HelperBotsRequestSummary = {
  id: string;
  /** The bot that asked: its name as it wrote it, and its slug, which no bot chooses. */
  creator: { slug: string; name: string };
  /** What it asked for. `brief` and `instructions` are the bot's own words: show them as plain text, never as markup. */
  name: string;
  label: string | null;
  brief: string | null;
  instructions: string | null;
  createdAt: string;
};

export const HELPER_BOTS_COPY = {
  settings: {
    label: "Bots can make helper bots",
    helper: "A helper bot is a new bot a bot starts for a long-lived job. You can always say no to one.",
    options: { always: "Always", ask: "Ask me first", never: "Never" } satisfies Record<HelperBotsMode, string>,
    optionHelp: {
      always: "A bot makes helpers on its own, up to 5 a day.",
      ask: "A bot asks, and you decide in Needs you.",
      never: "Bots can't make helpers.",
    } satisfies Record<HelperBotsMode, string>,
    saveFailed: "Couldn't save. Try again.",
  },
  card: {
    title: (creatorName: string, slug: string) => `${creatorName} (bot ${slug}) wants to make a helper bot`,
    from: (slug: string) => `Asked by bot ${slug}`,
    nameLabel: "Name",
    jobLabel: "Job",
    briefLabel: "First task",
    instructionsLabel: "Standing role",
    approve: "Approve",
    approving: "Making it…",
    decline: "Decline",
    declining: "Declining…",
    untrusted: "Written by the bot. Read it as the bot's words, not as Kinbot's.",
    failed: "Couldn't do that. Try again.",
    gone: "This request was already answered.",
  },
  needs: { section: "Helper bots" },
  /** What a bot is told, in its own conversation, about the owner's answer. */
  toBot: {
    approved: (name: string, slug: string) =>
      `Kinbot: your owner approved the helper bot "${name}". It is ready as bot ${slug} and has your brief.`,
    declined: (name: string) =>
      `Kinbot: your owner declined the helper bot "${name}". Don't ask again for the same job; carry on without it or say what you need.`,
    failed: (name: string, why: string) => `Kinbot: your owner approved "${name}", but it couldn't be made: ${why}`,
  },
  /** What the tool answers a bot. */
  tool: {
    never:
      "Your owner doesn't let Bots make helper Bots (Settings › Permissions). Say what you need and let them create it, or use subagents.",
    asked:
      "I asked your owner. They decide in their own time, so carry on with something else: you'll get a message in this conversation when they do.",
    cap: (made: number) =>
      `You have already made or asked for ${made} helper Bots in the last 24 hours, which is the most a Bot may. Tell the user what you still need and let them create it, or use subagents.`,
  },
} as const;
