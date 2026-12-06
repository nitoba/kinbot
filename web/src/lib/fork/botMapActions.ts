// fork: what "Edit sections" and dragging a bot into a section do (delivery 7). Both go through the routes the sidebar
// already uses: a bot's section is `PATCH /api/bots/:slug { section }` (store `updateBot`) and the section names and
// their order are `PUT /api/settings { sections }` (store `saveSettings`). No new field, no new route.
import { ensureBotSection, saveSettings, updateBot } from "../../store";
import type { Bot } from "../types";

/** Puts a bot in a team (its name), or in no section (null). The same call as the sidebar's "Move to". */
export const moveBot = (slug: string, section: string | null) => updateBot(slug, { section, pinned: false });

/** A new empty team at the end. Names are matched without regard to case, like the sidebar's "New section…". */
export const addSection = (name: string) => ensureBotSection(name);

/** Moves a team one place earlier (-1) or later (+1) among the saved sections. */
export function moveSection(names: readonly string[], name: string, offset: -1 | 1) {
  const index = names.indexOf(name);
  const target = index + offset;
  if (index < 0 || target < 0 || target >= names.length) return Promise.resolve();
  const next = [...names];
  [next[index], next[target]] = [next[target], next[index]];
  return saveSettings({ sections: next });
}

/** A section is organization only: deleting one sends its bots to no section and never deletes them. */
export async function deleteSection(names: readonly string[], name: string, members: readonly Pick<Bot, "slug">[]) {
  for (const bot of members) await updateBot(bot.slug, { section: null });
  await saveSettings({ sections: names.filter((entry) => entry !== name) });
}
