// fork (#71): the model and effort a bot starts a new chat on. It is the bot's own default (the T3 project's, which the
// bot's Details sets), never the model its main chat happens to be using at the moment: someone who tried a bigger
// model in one chat doesn't want every new chat to cost that. A bot with no default falls back to what it was made with.
import { useApp } from "../../store";
import type { Bot, ModelSelection } from "../types";
import { chatModelSelection } from "../routines";

export function botDefaultModel(bot: Bot): ModelSelection | null {
  const project = bot.projectId ? useApp.getState().projects[bot.projectId] : undefined;
  return project?.defaultModelSelection ?? bot.model ?? chatModelSelection(bot);
}
