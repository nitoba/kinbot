// (#303) What a tap on a location card becomes: one chat message from the person, with an id the card gives it, so a reload (or
// a second device) finds the card answered and draws its receipt instead of the bubble. The id says which choice it was; the
// coordinates are only in the message's text, the one place they go. Nothing else keeps them: no storage in the page, no copy in
// the gateway, and the words tell the bot not to save them.

export type LocationChoice = "precise" | "approximate" | "no";
export type Position = { latitude: number; longitude: number; accuracy?: number };

export const LOCATION_ANSWER_PREFIX = "location-answer:";
const CHOICES: readonly LocationChoice[] = ["precise", "approximate", "no"];

/** `location-answer:<card>:<choice>`, then `~2` for a second try after the first was taken out of the queue. */
export const locationAnswerMessageId = (cardId: string, choice: LocationChoice, attempt = 1) =>
  `${LOCATION_ANSWER_PREFIX}${cardId}:${choice}${attempt > 1 ? `~${attempt}` : ""}`;

/** The card and the choice a message answers, or null when it isn't a location answer. */
export function readLocationAnswerId(messageId: unknown): { cardId: string; choice: LocationChoice } | null {
  if (typeof messageId !== "string" || !messageId.startsWith(LOCATION_ANSWER_PREFIX)) return null;
  const body = messageId.slice(LOCATION_ANSWER_PREFIX.length).replace(/~\d{1,3}$/, "");
  const cut = body.lastIndexOf(":");
  const cardId = body.slice(0, cut);
  const choice = body.slice(cut + 1) as LocationChoice;
  return cut > 0 && CHOICES.includes(choice) ? { cardId, choice } : null;
}

const round = (value: number, places: number) => Number(value.toFixed(places));

/**
 * What leaves the device. Approximate is the position rounded to 0.01° (about 1 km), with no accuracy figure; precise is 5
 * places (about 1 m) and the accuracy the browser gave, rounded up to 10 m. A value that isn't a place on Earth is null.
 */
export function shareable(position: Position, choice: Exclude<LocationChoice, "no">): Position | null {
  const { latitude, longitude, accuracy } = position;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180)
    return null;
  if (choice === "approximate") return { latitude: round(latitude, 2), longitude: round(longitude, 2) };
  const metres = typeof accuracy === "number" && Number.isFinite(accuracy) && accuracy > 0 ? accuracy : undefined;
  return {
    latitude: round(latitude, 5),
    longitude: round(longitude, 5),
    ...(metres === undefined ? {} : { accuracy: Math.ceil(metres / 10) * 10 }),
  };
}

/** "-22.95, -43.18": always a point and a comma, whatever the language, so the bot and a map read it alike. */
export const coordinates = (position: Position, places: number) =>
  `${position.latitude.toFixed(places)}, ${position.longitude.toFixed(places)}`;

/** The coordinates a sent answer carries, for its receipt; null for "no" or a text that carries none. */
export function coordinatesIn(text: string): Position | null {
  const found = /(-?\d{1,2}\.\d{1,6}), (-?\d{1,3}\.\d{1,6})/.exec(text);
  if (!found) return null;
  const position = { latitude: Number(found[1]), longitude: Number(found[2]) };
  return Math.abs(position.latitude) <= 90 && Math.abs(position.longitude) <= 180 ? position : null;
}
