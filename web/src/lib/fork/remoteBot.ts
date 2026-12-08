// fork (#120): whether a bot lives on another machine: the skills store can't write into its folder from here.
import type { Bot } from "../types";

export const isRemoteBot = (bot: Pick<Bot, "environmentId">): boolean =>
  Boolean(bot.environmentId) && bot.environmentId !== "local";
