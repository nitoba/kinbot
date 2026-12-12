// What "Edit sections" and dragging a bot into a section do (delivery 7). Both go through the routes the sidebar
// already uses: a bot's section is `PATCH /api/bots/:slug { section }` (store `updateBot`) and the section names and
// their order are `PUT /api/settings { sections }` (store `changeSettings`, which works the list out inside the settings
// queue). No new field, no new route.
import { changeSettings, ensureBotSection, updateBot } from "../../store";
import type { Bot } from "../types";

/** Puts a bot in a team (its name), or in no section (null). The same call as the sidebar's "Move to". */
export const moveBot = (slug: string, section: string | null) => updateBot(slug, { section, pinned: false });

/** A new empty team at the end. Names are matched without regard to case, like the sidebar's "New section…". */
export const addSection = (name: string) => ensureBotSection(name);

/**
 * The teams in the map's order as saved when the change runs: the saved sections, then the ones the page showed that
 * only a bot names. Read inside the settings queue, so a section added a moment ago and still saving is not lost.
 */
const teamsNow = (saved: readonly string[] | undefined, shown: readonly string[]) => [
  ...(saved ?? []),
  ...shown.filter((name) => !saved?.includes(name)),
];

/** Moves a team one place earlier (-1) or later (+1) among the saved sections. */
export function moveSection(shown: readonly string[], name: string, offset: -1 | 1) {
  return changeSettings((settings) => {
    const names = teamsNow(settings?.sections, shown);
    const index = names.indexOf(name);
    const target = index + offset;
    if (index < 0 || target < 0 || target >= names.length) return null;
    [names[index], names[target]] = [names[target], names[index]];
    return { sections: names };
  });
}

/**
 * A section is organization only: deleting one sends its bots to no section and never deletes them. Only the saved list
 * changes, so a section that only a bot names is never saved and can't outlive that bot moving away.
 */
export async function deleteSection(name: string, members: readonly Pick<Bot, "slug">[]) {
  for (const bot of members) await updateBot(bot.slug, { section: null });
  await changeSettings((settings) => ({
    sections: (settings?.sections ?? []).filter((entry) => entry !== name),
  }));
}

/**
 * Renames a section (#293): its bots go to the new name and the saved list keeps the section where it was. A name another
 * section already has (without regard to case) is that section: the two become one, and the saved list keeps the other's place.
 */
export async function renameSection(from: string, to: string, members: readonly Pick<Bot, "slug">[]) {
  const name = to.replace(/\s+/g, " ").trim();
  if (!name || name === from) return;
  const taken = (entry: string) => entry.toLowerCase() === name.toLowerCase();
  let target = name;
  await changeSettings((settings) => {
    const saved = settings?.sections ?? [];
    target = saved.find((entry) => entry !== from && taken(entry)) ?? name;
    const renamed = saved.flatMap((entry) => (entry === from ? (saved.includes(target) ? [] : [target]) : [entry]));
    return { sections: renamed.includes(target) ? renamed : [...renamed, target] };
  });
  for (const bot of members) await updateBot(bot.slug, { section: target });
}
