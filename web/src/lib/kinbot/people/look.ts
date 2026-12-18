// How the app looks for a person: the owner's look is a setting of the install, which a person can't read, so theirs is this
// device's own (light, dark, or the system's). The text size and the language are the device's already (textSize.ts, i18n.ts).
import { create } from "zustand";

export type PersonTheme = "system" | "light" | "dark";
export const PERSON_THEMES: readonly PersonTheme[] = ["system", "light", "dark"];
const KEY = "kinbot.person.theme";

function read(): PersonTheme {
  try {
    const value = localStorage.getItem(KEY);
    return PERSON_THEMES.includes(value as PersonTheme) ? (value as PersonTheme) : "system";
  } catch {
    return "system";
  }
}

export const usePersonTheme = create<{ theme: PersonTheme }>(() => ({ theme: read() }));

export function setPersonTheme(theme: PersonTheme) {
  usePersonTheme.setState({ theme });
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    /* it holds for this visit */
  }
}
