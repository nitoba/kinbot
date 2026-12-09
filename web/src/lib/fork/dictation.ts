// fork (#75): the parts of dictation that don't need React: setting up the browser's recogniser for the chosen mode,
// reading what it heard (keeping the English terms), the live text as plain and term segments, and the words for a
// microphone that can't be used.
//
// What the Web Speech API can do for "Português + English terms" (the only engine every browser has): it listens in ONE
// language, so `pt-BR` is set and an English term comes back as Portuguese-sounding letters. Two things help where the
// browser supports them: `maxAlternatives` (the alternative that holds a known term is picked) and `phrases` (Chrome's
// contextual biasing, a list of words to favour; ignored elsewhere). What is left is put right after the fact, by the
// curated glossary and the words of the bot's recent replies (shared/fork-voice.mts).
import {
  bestAlternative,
  DICTATION_SHORT,
  dictationLanguage,
  fixTerms,
  hintPhrases,
  markTerms,
  type DictationMode,
  type Segment,
} from "../../../../shared/fork-voice.mts";
import { voiceLanguage } from "./languageNames.ts";

type Alternatives = ArrayLike<{ transcript?: string }>;
export type RecognitionResults = ArrayLike<Alternatives>;

/** Boost for a phrase Chrome is told to favour (its range is 0 to 10, 1 being neutral). */
const PHRASE_BOOST = 5;

/** Language, interim results and, for mixed speech, alternatives and phrase hints, on a recogniser. */
export function setupRecognition(
  recognition: Record<string, unknown>,
  { lang, mode, context }: { lang: string; mode: DictationMode; context: readonly string[] },
) {
  recognition.continuous = false;
  recognition.interimResults = true;
  recognition.lang = lang;
  if (mode !== "mixed") return;
  recognition.maxAlternatives = 3;
  try {
    const Phrase = (globalThis as { SpeechRecognitionPhrase?: new (phrase: string, boost: number) => unknown })
      .SpeechRecognitionPhrase;
    if (Phrase && "phrases" in recognition)
      recognition.phrases = hintPhrases(context).map((phrase) => new Phrase(phrase, PHRASE_BOOST));
  } catch {
    /* A browser that has the name but not the feature: the glossary still works after the fact. */
  }
}

/** What the recogniser has heard so far, as one string: mixed speech picks, per result, the alternative with the most terms. */
export function heardFrom(
  results: RecognitionResults | undefined,
  mode: DictationMode,
  context: readonly string[] = [],
): string {
  const parts = Array.from(results ?? []).map((result) => {
    const alternatives = Array.from(result ?? []).map((alternative) => alternative?.transcript ?? "");
    return (mode === "mixed" ? bestAlternative(alternatives, context) : (alternatives[0] ?? "")).trim();
  });
  const heard = parts.filter(Boolean).join(" ").trim();
  return mode === "mixed" ? fixTerms(heard, context) : heard;
}

/** The text as the live bar draws it: English terms are chips in mixed mode, nothing is in the other two. */
export function liveSegments(text: string, mode: DictationMode, context: readonly string[] = []): Segment[] {
  return mode === "mixed" ? markTerms(text, context) : text ? [{ text, term: false }] : [];
}

// ── which language, which mode ───────────────────────────────────────────────────────────────────────────────────

/**
 * What dictation listens in. The mode chosen in Settings › Voice decides, with the region the browser (or the older
 * General › Voice language) has. One exception keeps what worked before: a General › Voice language that is neither
 * Portuguese nor English (Español, say) is still what the microphone listens in, with no term handling, and Voice says so.
 */
export function dictationSetup(
  mode: DictationMode,
  legacyLang: string,
  browser: string | undefined,
): { mode: DictationMode; lang: string; other: string | null; label: string } {
  const base = legacyLang.split(/[-_]/)[0]!.toLowerCase();
  if (legacyLang && base !== "pt" && base !== "en")
    return { mode: "pt", lang: legacyLang, other: legacyLang, label: voiceLanguage(legacyLang) };
  return { mode, lang: dictationLanguage(mode, legacyLang || browser), other: null, label: DICTATION_SHORT[mode] };
}

/** `recognition.addEventListener`, or the `on…` property of a recogniser that only has those. */
export function onRecognition(recognition: any, type: "result" | "error" | "end", handler: (event: any) => void) {
  if (typeof recognition.addEventListener === "function") recognition.addEventListener(type, handler);
  else recognition[`on${type}`] = handler;
}

// ── the microphone ───────────────────────────────────────────────────────────────────────────────────────────────

export type DictationNotice = {
  kind: "no-mic" | "fallback" | "error";
  text: string;
};

export const HOW_TO_ALLOW =
  "In the address bar, open the site's settings (the icon beside the address) and set Microphone to Allow. On a phone: the browser's menu › Settings › Site settings › Microphone. Then try again.";

/** What the browser says about the microphone for this site, without asking for it: "denied" is the one worth acting on. */
export async function microphonePermission(): Promise<"granted" | "prompt" | "denied" | "unknown"> {
  try {
    const status = await navigator.permissions?.query({ name: "microphone" as PermissionName });
    return status ? status.state : "unknown";
  } catch {
    return "unknown";
  }
}

export const NO_MIC: DictationNotice = {
  kind: "no-mic",
  text: "Kinbot can't use the microphone. Allow it for this site in the browser's settings.",
};

/** A refusal from `requestMicrophone()` as a notice: a blocked microphone is the permission banner; the rest say why. */
export function micNotice(problem: string): DictationNotice {
  return /blocked|Microphone access/i.test(problem)
    ? NO_MIC
    : { kind: "error", text: problem.replace(/\s*\([A-Za-z]*Error:.*\)\s*$/, "") };
}
