// fork (#75): "Listen", a reply read aloud by the browser's own speech synthesis (free, on this device, works offline).
// One reply plays at a time: starting another stops this one. The state is one small store that every Listen pill, the
// "reading aloud" bar and Settings' preview read, so they all agree on what is playing.
//
//   idle -> loading ("Getting ready…": waiting for the browser's voices and for the first word)
//        -> playing (elapsed / estimated total; the browser doesn't say how long speech will take, so the total is an
//           estimate that sharpens as words are spoken)
//        -> idle, or failed (no voice for the language; the browser can't speak; it stopped)
//
// Speech goes to the browser a sentence or two at a time (`speechChunks`): long utterances get cut off by several browsers.
import { useSyncExternalStore } from "react";
import { pickVoice, readVoiceSettings, speakableText, speechChunks, type VoiceSettings } from "../voiceChat";
import { languageName, voiceLanguage } from "./languageNames.ts";

export { languageName, voiceLanguage };

export type ListenFailure = "no-voice" | "unsupported" | "error";
export type ListenState = {
  id: string | null;
  phase: "idle" | "loading" | "playing" | "failed";
  /** Seconds spoken so far, and an estimate of the whole reply. */
  elapsed: number;
  total: number;
  failure: ListenFailure | null;
  /** The language the reply is in, for a failure's words: "Português". */
  language: string | null;
  /** Started by "Read new replies aloud", not by a tap: it gets its own bar above the composer. */
  auto: boolean;
  /** Whose reply, for that bar: "Atlas". */
  label: string | null;
};

export const IDLE: ListenState = {
  id: null,
  phase: "idle",
  elapsed: 0,
  total: 0,
  failure: null,
  language: null,
  auto: false,
  label: null,
};

// ── what language a reply is in ──────────────────────────────────────────────────────────────────────────────────

const PT = new Set(
  "de que não nao para com uma os as um em por mais foi como mas se está esta isso você voce então entao já ja também tambem são sao tem pelo pela dos das no na ao seu sua ele ela nos quando muito só so até ate sobre fazer feito vai ser".split(
    " ",
  ),
);
const EN = new Set(
  "the and to of is in that it for with as was on are this be by at or from an have not but you your will can if so what when which there their they we our been has had its into than then them these those would could should".split(
    " ",
  ),
);

/** "pt" or "en" when the text clearly is, null when it can't tell (code, names, a few words): the settings decide then. */
export function guessLanguage(text: string): "pt" | "en" | null {
  let pt = 0;
  let en = 0;
  for (const word of text.toLowerCase().match(/[\p{L}]+/gu) ?? []) {
    if (PT.has(word)) pt++;
    if (EN.has(word)) en++;
  }
  if (pt + en < 3) return null;
  if (pt >= en * 1.5) return "pt";
  if (en >= pt * 1.5) return "en";
  return null;
}

type VoiceLike = { voiceURI: string; lang: string; default: boolean; name: string };

/** The language tag a reply is read in: its own language when clear (in the browser's regional form), else the saved one. */
export function replyLanguage(text: string, settings: Pick<VoiceSettings, "lang">, browser: string): string {
  const guess = guessLanguage(text);
  const own = browser.replace("_", "-");
  if (guess === "pt") return /^pt-/i.test(own) ? own : /^pt-/i.test(settings.lang) ? settings.lang : "pt-BR";
  if (guess === "en") return /^en-/i.test(own) ? own : /^en-/i.test(settings.lang) ? settings.lang : "en-US";
  return settings.lang || own || "en-US";
}

/**
 * The voice for a reply, or null when the browser has none for its language. The saved voice is used only when it speaks
 * the reply's language: an English reply isn't read with a Portuguese voice.
 */
export function voiceFor<T extends VoiceLike>(voices: readonly T[], saved: string | null, lang: string): T | null {
  const base = lang.split(/[-_]/)[0]!.toLowerCase();
  const speaks = (voice: T) => voice.lang.replace("_", "-").split("-")[0]!.toLowerCase() === base;
  const keep = voices.find((voice) => voice.voiceURI === saved && speaks(voice));
  if (keep) return keep;
  const found = pickVoice(voices, null, lang);
  return found && speaks(found) ? found : null;
}

// ── the engine ───────────────────────────────────────────────────────────────────────────────────────────────────

type UtteranceLike = {
  rate: number;
  lang: string;
  voice: unknown;
  addEventListener(type: "start" | "end", listener: () => void): void;
  addEventListener(type: "error", listener: (event: { error?: string }) => void): void;
  addEventListener(type: "boundary", listener: (event: { charIndex: number }) => void): void;
};
export type SynthLike = {
  speak(utterance: UtteranceLike): void;
  cancel(): void;
  getVoices(): VoiceLike[];
  addEventListener?(type: "voiceschanged", listener: () => void): void;
  removeEventListener?(type: "voiceschanged", listener: () => void): void;
};
export type ListenDeps = {
  synth: SynthLike | null;
  utterance: (text: string) => UtteranceLike;
  settings: () => Pick<VoiceSettings, "voice" | "rate" | "lang">;
  browserLanguage: () => string;
  now?: () => number;
  setTimeout?: (run: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
  setInterval?: (run: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
};

/** Speech at normal speed runs about this many characters a second; the estimate starts here. */
const CHARS_PER_SECOND = 14;
export const VOICES_WAIT_MS = 1500;
export const MAX_SPEAKABLE = 60_000;
export const START_WAIT_MS = 6000;

export function createListen(deps: ListenDeps) {
  const now = deps.now ?? Date.now;
  const later = deps.setTimeout ?? ((run, ms) => globalThis.setTimeout(run, ms));
  const unlater = deps.clearTimeout ?? ((handle) => globalThis.clearTimeout(handle as never));
  const every = deps.setInterval ?? ((run, ms) => globalThis.setInterval(run, ms));
  const unevery = deps.clearInterval ?? ((handle) => globalThis.clearInterval(handle as never));
  let state: ListenState = IDLE;
  let generation = 0;
  let timers: unknown[] = [];
  let ticker: unknown = null;
  const watchers = new Set<() => void>();
  const set = (next: ListenState) => {
    state = next;
    watchers.forEach((watcher) => watcher());
  };
  const clearTimers = () => {
    timers.forEach(unlater);
    timers = [];
    if (ticker !== null) unevery(ticker);
    ticker = null;
  };

  /** Waits for the browser's voice list: it is often empty until `voiceschanged`. */
  function voices(synth: SynthLike): Promise<VoiceLike[]> {
    const ready = synth.getVoices();
    if (ready.length) return Promise.resolve(ready);
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        synth.removeEventListener?.("voiceschanged", finish);
        resolve(synth.getVoices());
      };
      synth.addEventListener?.("voiceschanged", finish);
      timers.push(later(finish, VOICES_WAIT_MS));
    });
  }

  const fail = (mine: number, failure: ListenFailure, language: string | null = null) => {
    if (mine !== generation) return;
    clearTimers();
    deps.synth?.cancel();
    set({ ...state, phase: "failed", failure, language, elapsed: 0, total: 0 });
  };

  /** Plays a reply (Markdown); whatever played before stops. */
  async function play({
    id,
    text,
    auto = false,
    label = null,
  }: {
    id: string;
    text: string;
    auto?: boolean;
    label?: string | null;
  }) {
    const mine = ++generation;
    clearTimers();
    deps.synth?.cancel();
    set({ ...IDLE, id, phase: "loading", auto, label });
    const synth = deps.synth;
    if (!synth) return fail(mine, "unsupported");
    // The whole reply, a few sentences at a time; only a reply of a book's length is cut.
    const speakable = speakableText(text, MAX_SPEAKABLE);
    if (!speakable) return fail(mine, "error");
    const settings = deps.settings();
    const lang = replyLanguage(speakable, settings, deps.browserLanguage());
    const found = await voices(synth);
    if (mine !== generation) return;
    const voice = voiceFor(found, settings.voice, lang);
    if (!voice) return fail(mine, "no-voice", languageName(lang));

    const chunks = speechChunks(speakable);
    const rate = settings.rate;
    const full = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    let offset = 0;
    let startedAt = 0;
    const estimate = () => Math.max(1, full / (CHARS_PER_SECOND * rate));
    const tick = () => {
      if (mine !== generation || state.phase !== "playing") return;
      const elapsed = (now() - startedAt) / 1000;
      set({ ...state, elapsed, total: Math.max(state.total, elapsed + 1) });
    };
    // No word in a few seconds: the voice never started (some are downloaded when first used).
    const give = later(() => fail(mine, "error", languageName(lang)), START_WAIT_MS);
    timers.push(give);
    const next = () => {
      if (mine !== generation) return;
      const chunk = chunks.shift();
      if (chunk === undefined) {
        clearTimers();
        return set({ ...IDLE });
      }
      const utterance = deps.utterance(chunk);
      utterance.rate = rate;
      utterance.lang = voice.lang;
      utterance.voice = voice;
      const base = offset;
      offset += chunk.length;
      utterance.addEventListener("start", () => {
        if (mine !== generation) return;
        if (state.phase === "loading") {
          unlater(give);
          startedAt = now();
          set({ ...state, phase: "playing", elapsed: 0, total: estimate() });
          ticker = every(tick, 250);
        }
      });
      utterance.addEventListener("boundary", (event) => {
        if (mine !== generation || state.phase !== "playing") return;
        const spoken = base + event.charIndex;
        const elapsed = (now() - startedAt) / 1000;
        // A few words in, the pace is known: the whole is what is spoken scaled up to the whole text.
        if (spoken > 60 && elapsed > 2)
          set({ ...state, elapsed, total: Math.max(elapsed + 1, (elapsed * full) / spoken) });
      });
      utterance.addEventListener("end", next);
      utterance.addEventListener("error", (event) => {
        // Our own cancel (a Stop, or another reply) is not a failure.
        if (event.error === "interrupted" || event.error === "canceled") return;
        fail(mine, "error", languageName(lang));
      });
      synth.speak(utterance);
    };
    next();
  }

  function stop() {
    generation++;
    clearTimers();
    deps.synth?.cancel();
    if (state.phase !== "idle") set({ ...IDLE });
  }

  return {
    play,
    stop,
    /** Only a failed or finished pill is dismissed: nothing is spoken. */
    clear() {
      if (state.phase === "failed") set({ ...IDLE });
    },
    getSnapshot: () => state,
    subscribe(watcher: () => void) {
      watchers.add(watcher);
      return () => void watchers.delete(watcher);
    },
  };
}
export type Listen = ReturnType<typeof createListen>;

// ── the one the page uses ────────────────────────────────────────────────────────────────────────────────────────

let shared: Listen | null = null;
/** The page's own: bound to the browser's `speechSynthesis` and to the voice and speed saved in Settings › Voice. */
export function listen(): Listen {
  if (shared) return shared;
  const synth =
    typeof window !== "undefined" && "speechSynthesis" in window
      ? (window.speechSynthesis as unknown as SynthLike)
      : null;
  shared = createListen({
    synth,
    utterance: (text) => new SpeechSynthesisUtterance(text) as unknown as UtteranceLike,
    settings: () => readVoiceSettings(),
    browserLanguage: () => (typeof navigator !== "undefined" && navigator.language) || "en-US",
  });
  return shared;
}
/** For tests. */
export function resetListen(replacement: Listen | null = null) {
  shared?.stop();
  shared = replacement;
}

/** What a Listen pill reads: the state, and null for a reply that isn't the one playing. */
export function useListen(id: string | null): ListenState | null {
  const engine = listen();
  const state = useSyncExternalStore(engine.subscribe, engine.getSnapshot, engine.getSnapshot);
  return id !== null && state.id === id ? state : null;
}
/** Whatever is playing now, for the bar above the composer. */
export function useListening(): ListenState {
  const engine = listen();
  return useSyncExternalStore(engine.subscribe, engine.getSnapshot, engine.getSnapshot);
}

export const clock = (seconds: number) => {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
};
