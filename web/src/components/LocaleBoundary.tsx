// the app speaks the owner's language. The locale follows Settings → Language (the browser's when it is "auto"),
// and a change remounts everything under it, so each screen re-reads its words without subscribing to anything.
// The gateway can't see the browser's language, so the page tells it once (`detectedLanguage`): that is what push
// notifications and approval cards use for an owner who left the choice on "auto".
import { Fragment, useEffect, type ReactNode } from "react";
import { saveSettings, useApp } from "../store";
import { browserLocale, localeOfLanguage, setLocale, useLocale } from "../lib/i18n";
import { takeDoorLanguage } from "../lib/kinbot/account/doorLanguage";

export function LocaleBoundary({ children }: { children: ReactNode }) {
  const locale = useLocale();
  const loaded = useApp((state) => state.settings !== null);
  const language = useApp((state) => state.settings?.language);
  const detected = useApp((state) => state.settings?.detectedLanguage);
  useEffect(() => {
    if (!loaded) return;
    // Picked at the door, before there was anyone to save it for: it is the owner's choice from here on.
    const chosen = takeDoorLanguage();
    if (chosen && chosen !== language)
      void saveSettings({ language: chosen, detectedLanguage: browserLocale() }).catch(() => {});
    setLocale(chosen ?? localeOfLanguage(language));
  }, [loaded, language]);
  useEffect(() => {
    // First time only: two devices that speak differently must not keep rewriting each other's guess.
    if (loaded && !detected) void saveSettings({ detectedLanguage: browserLocale() }).catch(() => {});
  }, [loaded, detected]);
  return <Fragment key={locale}>{children}</Fragment>;
}
