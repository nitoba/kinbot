// fork: the files a bot SAYS it made (issue #64). "What I did" checks the turn's own events; this is the other half: a path the
// final answer names as what it made is a claim, and a claim with no event and no file on disk is the warning the block exists
// for. False positives are worse than misses here (a warning that cries wolf is ignored), so a path counts only when it is the
// thing a first-person verb of making made:
//   - the verb has the bot as its subject: "I created", "I've saved", "we wrote", the Portuguese first person ("criei",
//     "salvei"), or a sentence that starts with it ("Saved notes/plan.md"). "The upstream project added README.md" is not one;
//   - the path is the verb's object ("I created src/app.ts", "I created the file src/app.ts") or where it went ("I wrote the
//     report to reports/x.pdf", "salvei em saida.csv"). "I wrote a summary of what config.yaml does", "Saved 3 hours; see
//     notes.md" and "Created a PR that adds docs/setup.md" name a path that is not what was made;
//   - nothing in the sentence makes it a promise, an offer, a question or a denial (will, can, "want me to", not, ?);
//   - a path needs an extension, and either a folder part or an extension of a kind of file people save;
//   - code blocks are not prose, and links to the web are not files.
// A claim is `sure` when its verb is one that only means making a file (created, wrote, saved, generated, exported); a softer
// one (added, stored, put) is a claim the block shows as "not confirmed" rather than as a warning.

/** What the final answer says it made: the path as written, the sentence it was in (for the row's note), and how sure. */
export type ClaimedFile = { path: string; sentence: string; sure: boolean };

/** Promises, offers, questions and denials: the sentence is not a claim that something exists. */
const NOT_A_CLAIM =
  /(?<![\p{L}\p{N}_])(?:will|would|could|can|should|shall|might|may|want me to|if you|let me|going to|vou|posso|poderia|quer que|se quiser|não|nao|never|nunca|unable|failed to|couldn't|didn't|did not|can't|cannot|without|instead of)(?![\p{L}\p{N}_])|n't(?![\p{L}])|\?/iu;

const SURE_VERBS =
  "created|wrote|written|saved|generated|exported|criei|salvei|escrevi|gerei|exportei|made a new file|made the file|made a file";
const SOFT_VERBS = "added|stored|dumped|produced|rendered|put|placed|left|adicionei|coloquei|deixei";
const SURE = new RegExp(`^(?:${SURE_VERBS})$`, "i");
/** The bot as the subject, right before the verb: "I", "I've", "I have", "I just", "we", "and then"… */
const SUBJECT = /(?:^|[\s(])(?:i|i've|i have|we|we've|we have)(?:\s+(?:just|also|then|now|already))?\s+$/i;
const CHAIN = /(?:,|\band|\bthen|\be|\bdepois)\s*(?:then\s+|also\s+)?$/i;
const PORTUGUESE_FIRST_PERSON = /^(?:criei|salvei|escrevi|gerei|exportei|adicionei|coloquei|deixei)$/i;
const VERB = new RegExp(`(?<![\\p{L}\\p{N}_'])(${SURE_VERBS}|${SOFT_VERBS})(?![\\p{L}\\p{N}_])`, "giu");
/** Words between the verb and its object that are not the object: "the new file", "o arquivo". */
const FILLER = /^(?:the|a|an|new|file|files|this|that|it|them|my|your|o|a|os|as|um|uma|arquivo|arquivos|novo|nova)$/i;
/** Words that say where the thing went: "to reports/x.pdf", "em saida.csv". */
const WHERE = /^(?:to|into|in|at|as|under|inside|em|no|na|para|como)$/i;

const KNOWN_EXTENSIONS = new Set(
  (
    "md txt pdf json jsonl csv tsv yml yaml toml ini env log sql html htm css scss js mjs cjs jsx ts tsx mts cts py rb go rs java kt " +
    "swift c h cpp sh bash zsh fish ps1 xml svg png jpg jpeg gif webp avif mp3 mp4 wav mov webm zip tar gz tgz docx xlsx pptx odt ods " +
    "ipynb lock conf cfg diff patch"
  ).split(" "),
);
const HOSTLIKE_FIRST_SEGMENT = /\.(com|org|net|io|dev|app|co|ai|br|edu|gov|me|info|xyz|tech|cloud)$/i;
/** A token longer than this is not a path anyone writes in prose (base64, a minified line): it is skipped unread. */
const MAX_TOKEN = 512;
/** Anchored and over a capped token, so it can't take more than a linear pass. */
const PATH = /^(?:~\/|\.{1,2}\/|\/)?(?:[\w@%+=,.-]+\/)*[\w@%+=,-][\w@%+=,.-]*\.[A-Za-z0-9]{1,8}$/;

function looksLikeFile(token: string): boolean {
  if (token.length > MAX_TOKEN || !PATH.test(token)) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(token) || (token.includes("@") && !token.includes("/"))) return false;
  const parts = token.split("/").filter(Boolean);
  const last = parts.at(-1) ?? "";
  const dot = last.lastIndexOf(".");
  if (dot <= 0 || dot === last.length - 1) return false;
  const extension = last.slice(dot + 1).toLowerCase();
  if (/^\d+$/.test(extension)) return false; // "v1.2", "3.14": a number
  if (parts.length > 1 && !/^(\.{1,2}|~)$/.test(parts[0]!) && HOSTLIKE_FIRST_SEGMENT.test(parts[0]!)) return false; // "github.com/x/y.md"
  if (token.startsWith("www.")) return false;
  return parts.length > 1 || KNOWN_EXTENSIONS.has(extension);
}

/** Prose only: a fence's body is dropped; a link is its target ("[the report](reports/q4.xlsx)" names reports/q4.xlsx). */
function prose(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/~~~[\s\S]*?~~~/g, " ")
    .replace(/\[[^\]\n]{0,200}\]\(([^)\s]{1,600})\)/g, " $1 ");
}

const trimPath = (value: string) => value.replace(/[.,;:!)\]}'"`*]+$/, "").replace(/^[('"`[{*]+/, "");

/** The object of a verb: the first path among the words after it, past filler words or one "to"/"em" phrase. */
function objectOf(after: string): string | null {
  const words = after.split(/\s+/, 9).filter(Boolean).slice(0, 8);
  let skipped = 0;
  for (const raw of words) {
    const word = trimPath(raw);
    if (looksLikeFile(word)) return word;
    if (WHERE.test(word)) continue; // "to", "em": the next word is where it went
    if (FILLER.test(word) && skipped < 4) {
      skipped++;
      continue;
    }
    // A noun before the "to" ("the incident report to …"): allowed only when a "to"/"em" follows soon.
    const rest = words.slice(words.indexOf(raw) + 1, words.indexOf(raw) + 4).map(trimPath);
    const to = rest.findIndex((next) => WHERE.test(next));
    if (skipped < 4 && to >= 0 && /^[\p{L}-]+$/u.test(word) && rest.slice(0, to).every((w) => /^[\p{L}-]+$/u.test(w))) {
      skipped++;
      continue;
    }
    return null;
  }
  return null;
}

function claimsIn(sentence: string): { path: string; sure: boolean }[] {
  const out: { path: string; sure: boolean }[] = [];
  let anchored = false;
  for (const match of sentence.matchAll(VERB)) {
    const verb = match[1]!;
    // Only the few characters before the verb are read, and only a few words after it: each verb costs the same however
    // long the sentence is.
    const before = sentence.slice(Math.max(0, match.index - 40), match.index);
    const opens = match.index < 40 && /^[^\p{L}\p{N}]*(?:\p{L}+:\s*)?$/u.test(before); // "Saved …", "Done: saved …"
    const subject =
      SUBJECT.test(before) || PORTUGUESE_FIRST_PERSON.test(verb) || opens || (anchored && CHAIN.test(before));
    if (!subject) continue;
    anchored = true;
    const path = objectOf(sentence.slice(match.index + verb.length, match.index + verb.length + 8 * (MAX_TOKEN + 1)));
    if (path) out.push({ path, sure: SURE.test(verb) });
  }
  return out;
}

/** The files the answer says it made, once each, in the order it names them. */
function readClaims(answer: string): ClaimedFile[] {
  const found = new Map<string, ClaimedFile>();
  // A sentence ends at . ! ? or a line break followed by space, so "report.pdf and" is not cut after "report.".
  for (const raw of prose(answer).split(/(?<=[.!?;])\s+|\n+/)) {
    const sentence = raw.replace(/\s+/g, " ").trim();
    if (!sentence || NOT_A_CLAIM.test(sentence)) continue;
    for (const claim of claimsIn(sentence)) {
      const key = claim.path.replace(/^\.\//, "");
      const held = found.get(key);
      if (!held)
        found.set(key, {
          path: key,
          sentence: sentence.length > 240 ? `${sentence.slice(0, 239)}…` : sentence,
          sure: claim.sure,
        });
      else if (claim.sure && !held.sure) found.set(key, { ...held, sure: true });
    }
  }
  return [...found.values()];
}

// The block reads each answer more than once per frame (the paths to check, then the rows): one reading per answer text.
const memo = new Map<string, ClaimedFile[]>();
const MEMO_SIZE = 300;

/** The files the answer says it made, once each, in the order it names them. */
export function claimedFiles(answer: string): ClaimedFile[] {
  const held = memo.get(answer);
  if (held) return held;
  const claims = readClaims(answer);
  if (memo.size >= MEMO_SIZE) memo.delete(memo.keys().next().value!);
  memo.set(answer, claims);
  return claims;
}

/** Whether a claimed path is one the turn's events already name (same file, whatever the folder it was written from). */
export function sameFile(claimed: string, evidence: string): boolean {
  const a = claimed.replace(/^\.\//, "").replace(/^~\//, "");
  const b = evidence;
  if (a === b) return true;
  if (b.endsWith(`/${a}`)) return true;
  // A bare name ("report.pdf") matches the same name wherever it was written.
  return !a.includes("/") && b.split("/").at(-1) === a;
}
