// the language choice where a person first meets Kinbot: a two-way switch on the onboarding page. The choice is
// the owner's setting (`language`), saved with the others, so the gateway writes push and approval text in it too. It shows
// at once: the locale changes before the save comes back, and a save that fails leaves the choice for this visit.
import { LANGUAGE_NAMES, type Locale } from "../../../shared/i18n/index.mts";
import { browserLocale, setLocale, t, useLocale } from "../lib/i18n";
import { saveSettings } from "../store";
import { Segmented } from "./kinbot/Segmented";

const CHOICES: readonly { id: Locale; label: string }[] = [
  { id: "pt-BR", label: LANGUAGE_NAMES["pt-BR"] },
  { id: "en", label: LANGUAGE_NAMES.en },
];
/** On a phone the top bar has no room for the names: the codes say the same. */
const CODES: readonly { id: Locale; label: string }[] = [
  { id: "pt-BR", label: "PT" },
  { id: "en", label: "EN" },
];

/** Picks a language: shown now, then kept in the settings (with what the browser speaks, for "Automatic" later). */
export function chooseLanguage(language: Locale | "auto") {
  if (language !== "auto") setLocale(language);
  return saveSettings({ language, detectedLanguage: browserLocale() });
}

export function LanguagePicker({
  className,
  short = false,
  onChoose = (locale) => void chooseLanguage(locale).catch(() => {}),
}: {
  className?: string;
  short?: boolean;
  /** Where there is nobody signed in to save it for, the page keeps the choice its own way. */
  onChoose?: (locale: Locale) => void;
}) {
  const locale = useLocale();
  return (
    <Segmented
      className={className}
      label={t("language.label")}
      items={short ? CODES : CHOICES}
      value={locale}
      onChange={onChoose}
    />
  );
}
