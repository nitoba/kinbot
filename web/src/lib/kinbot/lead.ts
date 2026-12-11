// The colour of the app's main button (`--action`, finish.css): the main bot's, unless the accent is Neutral, and then the
// theme's own. It is set once, on <html>, so a dialog and a toast, which live in <body>, wear the page's colour too.
import { useEffect } from "react";
import { botColor } from "../character";
import type { Bot, Settings } from "../types";

/** The colour, or null when the theme's own button colour is the one to wear. */
export function leadColor(
  bots: Record<string, Pick<Bot, "primary" | "color">>,
  accent: Settings["accent"] | undefined,
) {
  if (accent === "black") return null;
  const lead = Object.values(bots).find((bot) => bot.primary);
  return lead ? botColor(lead.color) : null;
}

export function useLead(colour: string | null) {
  useEffect(() => {
    const { style } = document.documentElement;
    if (colour) style.setProperty("--lead", colour);
    else style.removeProperty("--lead");
  }, [colour]);
}
