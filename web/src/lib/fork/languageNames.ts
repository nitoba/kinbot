// fork (#75): a language as a person reads it in its own words, for the voice list and for what a failure says.
// Pure, so dictation's setup and the Listen engine share it.

/** The language's own name with a capital: "Português", "English". */
export function languageName(tag: string): string {
  const base = tag.split(/[-_]/)[0]!.toLowerCase();
  try {
    const name = new Intl.DisplayNames([base], { type: "language" }).of(base) ?? base;
    return name.charAt(0).toLocaleUpperCase(base) + name.slice(1);
  } catch {
    return base;
  }
}

/** A voice's language as its list entry shows it: "Português (Brasil)", "English (United States)". */
export function voiceLanguage(tag: string): string {
  const clean = tag.replace("_", "-");
  const base = clean.split("-")[0]!.toLowerCase();
  try {
    const name = new Intl.DisplayNames([base], { type: "language" }).of(clean) ?? clean;
    return name.charAt(0).toLocaleUpperCase(base) + name.slice(1);
  } catch {
    return clean;
  }
}
