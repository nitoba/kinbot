// the language of what the gateway writes for the owner: push notifications, the words of an approval, the errors
// the pages show. Kinbot has one owner, so it is one value: Settings → Language when they chose one, else what their browser said
// the first time it opened Kinbot (`detectedLanguage`), else English. The gateway sets it at start and after every settings save.
import {
  FALLBACK_LOCALE,
  resolveLocale,
  translate,
  type Locale,
  type MessageKey,
  type Params,
} from "../shared/i18n/index.mts";

let current: Locale = FALLBACK_LOCALE;

/** Settings in, locale out: `{ language, detectedLanguage }` as the settings file keeps them. */
export function setOwnerLanguage(
  settings: { language?: unknown; detectedLanguage?: unknown } | null | undefined,
): Locale {
  return (current = resolveLocale(settings?.language, settings?.detectedLanguage));
}

export const ownerLocale = (): Locale => current;

/** A message in the owner's language. */
export const tr = (key: MessageKey, params?: Params): string => translate(current, key, params);
