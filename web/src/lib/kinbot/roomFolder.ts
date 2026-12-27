// A room's project folder on the screen (beta, shared/room-folder.mts): how its path is said, and the files a reply names in it.
import { FOLDER_FILE_EXTENSIONS, MAX_NAMED_FILES } from "../../../../shared/room-folder.mts";

const parts = (path: string) => path.split(/[/\\]+/).filter(Boolean);

export const folderName = (path: string) => parts(path).at(-1) ?? path;

/** Where the folder is, from the person's own folder down: "Documents › video". */
export const folderPlace = (path: string) =>
  parts(path.replace(/^((\/var)?\/home|\/Users|[A-Za-z]:\\Users)[/\\][^/\\]+(?=[/\\])/, "")).join(" › ");

/** What was typed is a path, not words to look for. */
export const isPath = (text: string) => /^([/~\\]|[A-Za-z]:[/\\])/.test(text.trim());

/** The search box's words, without accents or case. */
const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
export const matches = (words: string, ...texts: string[]) => {
  const found = plain(texts.join(" "));
  return plain(words)
    .split(/\s+/)
    .every((word) => found.includes(word));
};

const NAMED = `[^\\s\`"'“”‘’<>()\\[\\]|*:;,]+\\.(?:${FOLDER_FILE_EXTENSIONS.join("|")})`;
const ALONE = new RegExp(`^.*\\.(?:${FOLDER_FILE_EXTENSIONS.join("|")})$`, "i");
/** `code`, a link's address, or bare in the text, in that order. */
const FILE = new RegExp(
  `\`([^\`\\n]+)\`|\\]\\(<?([^)>\\n]+)>?\\)|(?<![\\p{L}\\p{N}_/.-])(${NAMED})(?![\\p{L}\\p{N}_/-])`,
  "giu",
);

const decoded = (path: string) => {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
};

/** The files a reply names, as it writes them. Which of them exist is the gateway's to say. */
export function namedFiles(text: string): string[] {
  const said = text.replace(/(^|\n)[ \t]*(```+|~~~+)[\s\S]*?(\n[ \t]*\2[ \t]*(?=\n|$)|$)/g, "\n");
  const files = new Set<string>();
  for (const [, code, link, bare] of said.matchAll(FILE)) {
    const file = (code ?? (link === undefined ? bare! : decoded(link.replace(/^file:\/\//, "")))).trim();
    if (ALONE.test(file) && !/^[a-z][a-z\d+.-]*:\/\//i.test(file)) files.add(file);
  }
  return [...files].slice(0, MAX_NAMED_FILES);
}
