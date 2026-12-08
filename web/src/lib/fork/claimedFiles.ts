// fork: the files a bot SAYS it made (issue #64). "What I did" checks the turn's own events; this is the other half: a path the
// final answer names next to "created", "wrote" or "saved" is a claim, and a claim with no event and no file on disk is the
// warning the block exists for. False positives are worse than misses here (a warning that cries wolf is ignored), so a path
// counts only when it looks like a file and its sentence says, in the past, that the bot made it.
//   - a path needs an extension, and either a folder part or an extension of a kind of file people save (a bare "v1.2" or
//     "status.hetzner.com" is not one);
//   - the sentence needs a verb of making (created, wrote, saved, generated, exported… and the Portuguese the owner writes in)
//     and nothing that makes it a promise, an offer, a question or a denial (will, can, "want me to", not, ?);
//   - code blocks are not prose, and links to the web are not files.

/** What the final answer says it made: the path as written, and the sentence it was in (for the row's note). */
export type ClaimedFile = { path: string; sentence: string };

const MADE =
  /\b(created|wrote|written|saved|generated|exported|produced|added|stored|dumped|rendered|criei|criado|criada|salvei|salvo|salva|escrevi|escrito|gerei|gerado|gerada|exportei|exportado|exportada|adicionei)\b|\b(?:put|placed|left)\b[^.\n]{0,40}\b(?:in|at|into|under)\b/i;
/** Promises, offers, questions and denials: the sentence is not a claim that something exists. */
const NOT_A_CLAIM =
  /(?<![\p{L}\p{N}_])(?:will|would|could|can|should|shall|might|may|want me to|if you|let me|going to|vou|posso|poderia|quer que|se quiser|não|nao|never|nunca|unable|failed to|couldn't|didn't|did not|can't|cannot|without|instead of)(?![\p{L}\p{N}_])|n't(?![\p{L}])|\?/iu;

const KNOWN_EXTENSIONS = new Set(
  (
    "md txt pdf json jsonl csv tsv yml yaml toml ini env log sql html htm css scss js mjs cjs jsx ts tsx mts cts py rb go rs java kt " +
    "swift c h cpp sh bash zsh fish ps1 xml svg png jpg jpeg gif webp avif mp3 mp4 wav mov webm zip tar gz tgz docx xlsx pptx odt ods " +
    "ipynb lock conf cfg diff patch"
  ).split(" "),
);
const HOSTLIKE_FIRST_SEGMENT = /\.(com|org|net|io|dev|app|co|ai|br|edu|gov|me|info|xyz|tech|cloud)$/i;
const PATH = /(?:~\/|\.{1,2}\/|\/)?(?:[\w@%+=,.-]+\/)*[\w@%+=,-][\w@%+=,.-]*\.[A-Za-z0-9]{1,8}\b/g;

function looksLikeFile(token: string): boolean {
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

/** Prose only: fenced and inline-code spans keep their text (a path is usually in backticks) but a fence's body is dropped. */
function prose(text: string): string {
  return text.replace(/```[\s\S]*?```/g, " ").replace(/~~~[\s\S]*?~~~/g, " ");
}

const trimPath = (value: string) => value.replace(/[.,;:!)\]}'"`]+$/, "").replace(/^[('"`[{]+/, "");

/** The files the answer says it made, once each, in the order it names them. */
export function claimedFiles(answer: string): ClaimedFile[] {
  const found = new Map<string, ClaimedFile>();
  // A sentence ends at . ! ? or a line break followed by space, so "report.pdf and" is not cut after "report.".
  for (const raw of prose(answer).split(/(?<=[.!?])\s+|\n+/)) {
    const sentence = raw.replace(/\s+/g, " ").trim();
    if (!sentence || !MADE.test(sentence) || NOT_A_CLAIM.test(sentence)) continue;
    // Link targets are paths too: [report](reports/x.pdf). Link text and bare words are scanned the same way.
    for (const match of sentence.matchAll(PATH)) {
      const path = trimPath(match[0]);
      if (!looksLikeFile(path)) continue;
      const key = path.replace(/^\.\//, "");
      if (!found.has(key))
        found.set(key, { path: key, sentence: sentence.length > 240 ? `${sentence.slice(0, 239)}…` : sentence });
    }
  }
  return [...found.values()];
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
