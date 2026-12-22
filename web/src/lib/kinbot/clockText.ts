import { getLocale } from "../i18n.ts";

/** "7:30 AM" from "07:30" in English, "7:30" in Portuguese (24 hours, the glossary's way). Written by hand: Intl puts a narrow no-break space before AM and PM. */
export function clockText(timeOfDay: string) {
  const [h = 0, m = 0] = timeOfDay.split(":").map(Number);
  const minutes = String(m).padStart(2, "0");
  return getLocale() === "pt-BR" ? `${h}:${minutes}` : `${h % 12 || 12}:${minutes} ${h < 12 ? "AM" : "PM"}`;
}
