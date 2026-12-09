// fork (#75): what the gateway and the page both know about mixed Portuguese/English dictation. Pure: no DOM, no Node.
//
//   - the three dictation modes and the language each one listens in;
//   - a small curated glossary of English technical terms, the respellings a Portuguese recogniser tends to give them
//     ("brenche" for "branch"), and the words that appear in the bot's recent replies (a file, a branch or a tool the
//     person is likely to say next);
//   - `markTerms`, which turns a transcript into plain and term segments (the live text shows the terms as chips);
//   - `dictationPrompt`, the sentence an OpenAI-compatible service gets so it keeps the English terms.
//
// The respellings are a best guess at what `pt-BR` recognition returns: they are conservative on purpose (a spelling that
// is also a real Portuguese word, such as "puxe" or "comitê", is not in the table) and meant to grow.

export const DICTATION_MODES = ["mixed", "en", "pt"] as const;
export type DictationMode = (typeof DICTATION_MODES)[number];

export const DICTATION_LABELS: Record<DictationMode, string> = {
  mixed: "Português + English terms",
  en: "English",
  pt: "Português",
};

/** The short name the dictation bar shows next to the clock: "Português + English". */
export const DICTATION_SHORT: Record<DictationMode, string> = {
  mixed: "Português + English",
  en: "English",
  pt: "Português",
};

export const isDictationMode = (value: unknown): value is DictationMode =>
  DICTATION_MODES.includes(value as DictationMode);

/** The mode a new device starts in: Portuguese with English terms for a Portuguese browser, English otherwise. */
export function defaultDictationMode(browserLanguage: string | undefined): DictationMode {
  return /^pt\b/i.test(browserLanguage ?? "") ? "mixed" : "en";
}

/** The BCP-47 tag the recogniser listens in. A browser's own `pt-PT` or `en-GB` is kept; the rest are `pt-BR` and `en-US`. */
export function dictationLanguage(mode: DictationMode, browserLanguage: string | undefined): string {
  const own = (browserLanguage ?? "").replace("_", "-");
  if (mode === "en") return /^en-[A-Za-z]{2}$/.test(own) ? own : "en-US";
  return /^pt-[A-Za-z]{2}$/.test(own) ? own : "pt-BR";
}

// ── the glossary ────────────────────────────────────────────────────────────────────────────────────────────────

/** English technical terms a Portuguese speaker keeps in English. One or two words, lower case. */
export const GLOSSARY: readonly string[] = [
  "deploy",
  "branch",
  "main",
  "master",
  "commit",
  "push",
  "pull request",
  "merge",
  "rebase",
  "checkout",
  "stash",
  "repo",
  "issue",
  "bug",
  "hotfix",
  "build",
  "release",
  "rollback",
  "staging",
  "production",
  "backend",
  "frontend",
  "api",
  "endpoint",
  "webhook",
  "token",
  "timeout",
  "cache",
  "debug",
  "lint",
  "script",
  "docker",
  "container",
  "cluster",
  "pipeline",
  "workflow",
  "feature",
  "flag",
  "refactor",
  "review",
  "log",
  "logs",
  "query",
  "database",
  "schema",
  "migration",
  "server",
  "dashboard",
  "login",
  "logout",
  "callback",
  "payload",
  "worker",
  "queue",
  "thread",
  "prompt",
  "bot",
  "agent",
  "repository",
  "pull",
  "fork",
  "tag",
  "diff",
  "patch",
  "config",
  "env",
  "dev",
  "prod",
];

/** What a Portuguese recogniser tends to write for a term. A key is one to three words; none is a real Portuguese word. */
export const RESPELLINGS: Readonly<Record<string, string>> = {
  deploi: "deploy",
  diploi: "deploy",
  "de ploy": "deploy",
  "de ploi": "deploy",
  deploya: "deploy",
  brenche: "branch",
  branche: "branch",
  brench: "branch",
  brainch: "branch",
  mein: "main",
  commite: "commit",
  comiti: "commit",
  comit: "commit",
  "pul request": "pull request",
  "pul requeste": "pull request",
  "pull requeste": "pull request",
  "pu request": "pull request",
  merja: "merge",
  merji: "merge",
  mergi: "merge",
  pushe: "push",
  pushi: "push",
  puche: "push",
  ribase: "rebase",
  ribeise: "rebase",
  rebeise: "rebase",
  "roll back": "rollback",
  rolbeque: "rollback",
  bagui: "bug",
  bugue: "bug",
  bequende: "backend",
  "back end": "backend",
  frontende: "frontend",
  "front end": "frontend",
  endpoite: "endpoint",
  "end point": "endpoint",
  "web hook": "webhook",
  uebruque: "webhook",
  taimaute: "timeout",
  "time out": "timeout",
  doquer: "docker",
  fitchur: "feature",
  relise: "release",
  rilize: "release",
};

// ── reading a transcript ────────────────────────────────────────────────────────────────────────────────────────

/** Lower case, no accents: "Comitê" and "comite" are the same key. */
export const fold = (text: string) => text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

const TOKEN = /[\p{L}\p{N}_][\p{L}\p{N}_'’-]*/gu;
const clean = (word: string) => word.replace(/^[-'’]+|[-'’]+$/g, "");

/** The longest key of the glossary, respellings or context in words. */
const MAX_WORDS = 3;

/** `fixed` marks a term that was put right (a respelling, a slip of a letter) rather than heard as it is. */
export type Segment = { text: string; term: boolean; fixed?: true };

/** A word of the bot's recent replies that the person is likely to say: an identifier, a code span, an acronym. */
export function contextTerms(recent: string, limit = 40): string[] {
  const found = new Map<string, string>();
  const add = (word: string) => {
    const term = clean(word);
    if (term.length < 3 || term.length > 40 || /^\d+$/.test(term)) return;
    const key = fold(term);
    if (!found.has(key) && !GLOSSARY.includes(key)) found.set(key, term);
  };
  // Code spans and fenced blocks: every word in them.
  for (const code of recent.matchAll(/`([^`\n]{1,80})`/g)) for (const word of code[1]!.match(TOKEN) ?? []) add(word);
  const plain = recent.replace(/```[\s\S]*?```/g, " ").replace(/`[^`\n]*`/g, " ");
  for (const word of plain.match(TOKEN) ?? []) {
    // snake_case, kebab-case, camelCase / PascalCase and ACRONYMS read as names, not as Portuguese.
    if (
      word.includes("_") ||
      /[a-z][A-Z]/.test(word) ||
      /^[A-Z]{3,}$/.test(word) ||
      /^[a-z0-9]+(?:-[a-z0-9]+)+$/i.test(word)
    )
      add(word);
  }
  return [...found.values()].slice(0, limit);
}

/** One edit apart: a substitution, an insertion or a deletion. The context's spelling is the surer one. */
function oneEditApart(a: string, b: string) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1);
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

type Token = { raw: string; at: number; end: number };

/**
 * The transcript as segments: runs of ordinary words and the English terms in them. A term is a glossary word, a word of
 * the bot's recent replies (`context`, spelled as there and, from six letters, matched one edit apart), or a respelling
 * a Portuguese recogniser gives a term, which is replaced by the term. Nothing else about the text changes.
 */
export function markTerms(text: string, context: readonly string[] = []): Segment[] {
  const tokens: Token[] = [];
  for (const match of text.matchAll(TOKEN))
    tokens.push({ raw: match[0], at: match.index!, end: match.index! + match[0].length });
  const ctx = new Map(context.map((term) => [fold(term), term]));
  const out: Segment[] = [];
  let cursor = 0;
  const plain = (to: number) => {
    if (to > cursor) out.push({ text: text.slice(cursor, to), term: false });
    cursor = to;
  };
  for (let i = 0; i < tokens.length;) {
    let replaced: { words: number; term: string; fixed: boolean } | null = null;
    for (let words = Math.min(MAX_WORDS, tokens.length - i); words >= 1 && !replaced; words--) {
      const span = tokens.slice(i, i + words);
      // Only words with a plain space between them make a phrase.
      if (span.some((token, k) => k > 0 && !/^[ \t]+$/.test(text.slice(span[k - 1]!.end, token.at)))) continue;
      // A term has no accent ("cachê" is a Portuguese word, "cache" is the term): the glossary and the respellings are
      // read as written, only in lower case. The bot's own words are matched without accents, as it spelled them.
      const joined = span.map((token) => clean(token.raw)).join(" ");
      const key = joined.toLowerCase();
      const loose = fold(joined);
      const respelled = RESPELLINGS[key];
      if (respelled) replaced = { words, term: respelled, fixed: true };
      else if (GLOSSARY.includes(key)) replaced = { words, term: joined, fixed: false };
      else if (words === 1 && ctx.has(loose))
        replaced = { words, term: ctx.get(loose)!, fixed: ctx.get(loose) !== joined };
      else if (words === 1 && loose.length >= 6) {
        for (const [known, spelled] of ctx)
          if (known.length >= 6 && oneEditApart(loose, known)) {
            replaced = { words, term: spelled, fixed: true };
            break;
          }
      }
    }
    if (!replaced) {
      i++;
      continue;
    }
    const last = tokens[i + replaced.words - 1]!;
    plain(tokens[i]!.at);
    out.push(replaced.fixed ? { text: replaced.term, term: true, fixed: true } : { text: replaced.term, term: true });
    cursor = last.end;
    i += replaced.words;
  }
  plain(text.length);
  return out;
}

/** The transcript with each respelling put right: the text that goes into the draft. */
export const fixTerms = (text: string, context: readonly string[] = []) =>
  markTerms(text, context)
    .map((segment) => segment.text)
    .join("");

/**
 * How much an alternative looks like what was said: a term heard as it is counts twice, one that had to be put right
 * once. The recogniser that heard "deploy" outranks the one that heard "dê ploi", even if both end up as the same term.
 */
const worth = (text: string, context: readonly string[]) =>
  markTerms(text, context).reduce((sum, segment) => sum + (segment.term ? (segment.fixed ? 1 : 2) : 0), 0);

/** The recogniser's alternatives for one result: the most term-like, the first when none has any. */
export function bestAlternative(alternatives: readonly string[], context: readonly string[] = []): string {
  let best = alternatives[0] ?? "";
  let score = worth(best, context);
  for (const candidate of alternatives.slice(1)) {
    const value = worth(candidate, context);
    if (value > score) [best, score] = [candidate, value];
  }
  return best;
}

// ── what the recogniser and the service are told ────────────────────────────────────────────────────────────────

/** The phrases a recogniser that takes hints (Chrome's `phrases`) is biased toward: the context first, then the glossary. */
export const hintPhrases = (context: readonly string[], limit = 60) =>
  [...new Set([...context.map((term) => term), ...GLOSSARY])].slice(0, limit);

/** The text hint an OpenAI-compatible service gets (`prompt`). Kept short: Whisper-style models read about 224 tokens. */
export function dictationPrompt(mode: DictationMode, context: readonly string[] = []): string {
  const terms = [...new Set([...context, ...GLOSSARY.slice(0, 24)])].join(", ");
  if (mode === "en") return "";
  if (mode === "pt") return "Transcrição em português do Brasil.";
  return `Transcrição em português do Brasil, com termos técnicos em inglês mantidos em inglês: ${terms}. Ex.: "faz o deploy do branch main".`.slice(
    0,
    700,
  );
}

/** The ISO language a service is told to expect; mixed speech is mostly Portuguese, and the prompt carries the rest. */
export const serviceLanguage = (mode: DictationMode) => (mode === "en" ? "en" : "pt");

// ── the service's settings, as the page and the gateway agree on them ────────────────────────────────────────────

/** What the page may read of the OpenAI-compatible service: the key only as its last four characters. */
export type VoiceServiceView = {
  configured: boolean;
  /** Dictation uses it. Off keeps the setup (and its key) and goes back to this device. */
  enabled: boolean;
  url: string | null;
  host: string | null;
  model: string | null;
  /** The key's last four characters, never more. */
  keyLast4: string | null;
  lastTest: { ms: number; at: string } | null;
};

export type ServiceTestResult =
  { ok: true; ms: number } | { ok: false; kind: ServiceFailure; message: string; status?: number };

export type ServiceFailure =
  | "address"
  | "unreachable"
  | "timeout"
  | "redirect"
  | "key"
  | "not-found"
  | "model"
  | "limit"
  | "server"
  | "format"
  | "key-missing"
  | "too-large";

export const SERVICE_DEFAULT_MODEL = "whisper-1";
