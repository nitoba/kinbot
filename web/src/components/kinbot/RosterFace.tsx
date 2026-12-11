// a bot's face in the sidebar (the BOTS row, the rail, the hover card). Its pose and its badge are told the roster's
// one status (lib/kinbot/sidebar.ts), the same one the row's line says, so face, badge and line never disagree.
import { botRole } from "../../lib/botRoles";
import { rosterFace, rosterState, type BotRoster } from "../../lib/kinbot/sidebar";
import type { Bot } from "../../lib/types";
import { ActivityAvatar } from "../ActivityAvatar";

export function RosterFace({
  bot,
  roster,
  size,
  surface = "sidebar",
}: {
  bot: Bot;
  roster: BotRoster;
  size: number;
  surface?: "sidebar" | "elevated";
}) {
  return (
    <ActivityAvatar
      threadId={bot.mainThreadId}
      status={rosterFace(rosterState(roster))}
      shape={bot.shape}
      color={bot.color}
      material={bot.material}
      picture={bot.avatarImage}
      size={size}
      role={botRole(bot)}
      stuck={roster.stuck === true}
      workPose // the engine folds work into a few dots, which at this size reads as a face that is missing
      badge
      badgeSurface={surface}
    />
  );
}
