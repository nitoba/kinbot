// (#303) The browser's position, asked only after the person tapped Precise or Approximate on a bot's location card, never on
// opening the app. Nothing is kept: no watch, no cache of ours, the position goes into the one message and is gone.
import type { LocationChoice, Position } from "../../../../shared/location-answer.mts";

/** Why there is no position: the person or the browser said no, this page can't ask (no https), or it took too long. */
export type LocateProblem = "blocked" | "unavailable" | "timeout";

/** Whether the browser already says no for this site, so the card can say so before a tap. */
export async function locationBlocked(): Promise<boolean> {
  try {
    const status = await navigator.permissions?.query({ name: "geolocation" as PermissionName });
    return status?.state === "denied";
  } catch {
    return false;
  }
}

export function locate(choice: Exclude<LocationChoice, "no">): Promise<Position> {
  return new Promise((resolve, reject) => {
    // Geolocation exists only on a secure page (https, or localhost): a phone on http://192.168… has none.
    if (
      typeof navigator === "undefined" ||
      !navigator.geolocation ||
      (typeof isSecureContext === "boolean" && !isSecureContext)
    )
      return reject("unavailable" satisfies LocateProblem);
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ latitude: coords.latitude, longitude: coords.longitude, accuracy: coords.accuracy }),
      (error) =>
        reject(
          (error.code === error.PERMISSION_DENIED
            ? "blocked"
            : error.code === error.TIMEOUT
              ? "timeout"
              : "unavailable") satisfies LocateProblem,
        ),
      // Approximate doesn't wake the GPS: the network's guess is enough for a 1 km answer.
      { enableHighAccuracy: choice === "precise", timeout: 15_000, maximumAge: choice === "precise" ? 0 : 600_000 },
    );
  });
}
