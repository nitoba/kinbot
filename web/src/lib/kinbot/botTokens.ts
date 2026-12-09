// The inline style that gives a surface its bot's colour. foundations.css derives --bot, --bot-bg,
// --bot-ring and --bot-text from these two values, so any element inside reads the bot's tokens.
import type { CSSProperties } from "react";
import { botColor, botTextColor } from "../character";

export type BotTokenStyle = CSSProperties & { "--bot-fill": string; "--bot-ink": string };

/** `style` for a bot's surface (its chat, its pane, its card). The ink stays readable on both themes. */
export function botTokens(color: string | undefined): BotTokenStyle {
  return { "--bot-fill": botColor(color), "--bot-ink": botTextColor(color) };
}
