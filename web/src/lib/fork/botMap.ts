// fork: the Bot map as an org chart in sections (delivery 7; "06 · Bot map" in docs/design). This is the structure:
// who leads, which team each bot is in, and who has no team. It is a pure function of the roster and the saved section
// names, built the way Threebot's map already grouped them (leads by `botRole`, teams by `settings.sections` and
// `bot.section`), so the sidebar and the map never disagree. Who talks to whom is `botTalk.ts`; where lines go is
// `botMapLayout.ts`.
import { botRole, comparePinnedBots } from "../botRoles.ts";
import type { Bot } from "../types.ts";

/** A team: a saved or inferred section and the bots in it, by name. `name` is null for bots with no section. */
export type Team<B extends Bot = Bot> = { name: string | null; bots: B[] };

export type BotMapModel<B extends Bot = Bot> = {
  /** The Main Bot and the Bot Creator, pinned order: the top row. */
  leads: B[];
  /** Every named section in its saved order (then sections only a bot names, in the bots' order), empty ones too. */
  teams: Team<B>[];
  /** Bots with no section, or one nobody has saved. They are not a team. */
  unsectioned: B[];
  /** What every bot reports to: the first lead. Absent when the roster has no lead. */
  head: B | null;
};

const byName = (a: Bot, b: Bot) => a.name.localeCompare(b.name);
const clean = (name: string | null | undefined) => name?.trim() || null;

/**
 * The map's structure. A bot with a role is a lead wherever its section says; every other bot is in the team named by
 * its section, or in `unsectioned`. A section that only a bot names (not yet saved in settings) is a team too, after the
 * saved ones, so the chart never hides a bot the sidebar shows.
 */
export function buildBotMapModel<B extends Bot>(bots: readonly B[], sections: readonly string[] = []): BotMapModel<B> {
  const leads = bots
    .filter((bot) => botRole(bot as unknown as Bot))
    .toSorted(comparePinnedBots as (a: B, b: B) => number);
  const members = bots.filter((bot) => !leads.includes(bot)).toSorted(byName);
  const teams = new Map<string, B[]>();
  for (const name of sections) {
    const section = clean(name);
    if (section && !teams.has(section)) teams.set(section, []);
  }
  const unsectioned: B[] = [];
  for (const bot of members) {
    const section = clean(bot.section);
    if (!section) unsectioned.push(bot);
    else if (teams.has(section)) teams.get(section)!.push(bot);
    else teams.set(section, [bot]);
  }
  return {
    leads,
    teams: [...teams].map(([name, list]) => ({ name, bots: list })),
    unsectioned,
    head: leads[0] ?? null,
  };
}

/** Everyone the chart shows, top to bottom: the leads, then each team, then the bots with no team. */
export const modelBots = <B extends Bot>(model: BotMapModel<B>): B[] => [
  ...model.leads,
  ...model.teams.flatMap((team) => team.bots),
  ...model.unsectioned,
];

/** The "reports to" lines: the head to every bot in a team. Bots with no team have none, and a map with no lead has none. */
export function reportLines<B extends Bot>(model: BotMapModel<B>): { from: string; to: string }[] {
  const head = model.head?.slug;
  return head ? model.teams.flatMap((team) => team.bots).map((bot) => ({ from: head, to: bot.slug })) : [];
}
