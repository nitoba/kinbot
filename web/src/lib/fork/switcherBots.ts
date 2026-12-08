// fork: the faces on the phone sheet's top row ("Switching bot", frame RJavt): the bots the sidebar lists, in its order
// (the main bot, the Bot Creator and pinned bots first, then the most recently active), none of them hidden or archived.
import { comparePinnedBots, isPinnedBot } from "../botRoles.ts";
import type { Bot, ProjectShell } from "../types.ts";

export function switcherBots(
  bots: Readonly<Record<string, Bot>>,
  projects: Readonly<Record<string, Pick<ProjectShell, "archivedAt"> | undefined>>,
  activity: (bot: Bot) => string = () => "",
): Bot[] {
  const shown = Object.values(bots).filter(
    (bot) => !bot.hidden && (bot.primary || !bot.projectId || !projects[bot.projectId]?.archivedAt),
  );
  const pinned = shown.filter(isPinnedBot).toSorted(comparePinnedBots);
  const rest = shown.filter((bot) => !isPinnedBot(bot)).toSorted((a, b) => activity(b).localeCompare(activity(a)));
  return [...pinned, ...rest];
}
