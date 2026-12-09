// The colour palette's one-time move to Kinbot's own. Kinbot's default, AMOLED, is pure black; the design is
// graphite, so a new install starts on "kinbot". An install that never chose a palette on purpose moves once. The saved
// settings can't tell a chosen AMOLED from the old default (every save writes the defaults too), so a marker records that
// the move was made: after it, an AMOLED in settings.json is the person's choice and sticks.
import type { SavedSettings } from "./beta.mts";

/** Bumped when the default palette changes again. */
export const PALETTE_VERSION = 1;
export const DEFAULT_PALETTE = "kinbot";

/** The settings to save, or null when the move was already made. */
export function settlePalette(saved: SavedSettings | null | undefined): SavedSettings | null {
  if (saved?.paletteVersion === PALETTE_VERSION) return null;
  const palette = saved?.palette;
  return {
    ...(saved ?? {}),
    paletteVersion: PALETTE_VERSION,
    palette: !palette || palette === "amoled" ? DEFAULT_PALETTE : palette,
  };
}
