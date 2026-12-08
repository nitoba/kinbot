// fork: what the Memory tab's search and the Health row share with the gateway (issue #112). The gateway runs Kinbot's own
// ai-memory and fronts it: the app and the bots never see its address or a key, only these shapes.

/** Why memory search isn't answering, in the order the gateway finds out. */
export type MemorySearchState =
  /** Switched off on purpose (`KINBOT_MEMORY=off`) or not supported on this system. Bots keep the Markdown files. */
  | "off"
  /** The pinned ai-memory isn't installed (offline install, a failed download). Bots keep the Markdown files. */
  | "not-installed"
  | "installing"
  | "starting"
  | "ready"
  | "failed";

export type MemorySearchStatus = {
  state: MemorySearchState;
  /** One plain sentence for the person. */
  message: string;
  /** The ai-memory release that runs (or is pinned). */
  version?: string;
  /** Bytes the store takes on disk. */
  bytes?: number;
  /** Pages in the store (the files, mirrored). */
  pages?: number;
  /** The process's resident memory, in bytes, when it could be read. */
  rss?: number;
  /** The first import finished, so every bot's files are searchable. */
  imported?: boolean;
  /** Lines left out of the copy because they looked like a secret, or something a person removed (the files keep them). */
  skippedLines?: number;
};

/** A snippet cut into parts, so the page never has to put markup from the store into the document. */
export type MemorySnippetPart = { text: string; hit: boolean };

/** `bot` is this bot's own memory; `shared` is what every bot knows. */
export type MemoryHitScope = "bot" | "shared";

export type MemoryHit = {
  scope: MemoryHitScope;
  /** The page's path in the store, as `memory_read` takes it back. */
  path: string;
  title: string;
  snippet: MemorySnippetPart[];
};

export type MemorySearchResult = {
  /** False while search can't answer: the hits are empty and `status.message` says why. */
  available: boolean;
  status: MemorySearchStatus;
  query: string;
  hits: MemoryHit[];
};

export type MemoryPage = { scope: MemoryHitScope; path: string; title: string; body: string };

/** The longest query the gateway takes. */
export const MEMORY_QUERY_MAX = 200;

/** `memory/MEMORY.md` is `memory/main.md` in the store, the diary `memory/log.md`, a topic note `notes/<name>.md`. */
export const MEMORY_PAGES = Object.freeze({ main: "memory/main.md", log: "memory/log.md", shared: "memory/shared.md" });
export const memoryNotePath = (name: string) => `notes/${name}`;

/** A page path the store holds: the three fixed ones, or a note. Never a `..` or a leading slash. */
export function isMemoryPagePath(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 300) return false;
  if (value.startsWith("/") || value.includes("\\") || value.split("/").some((part) => part === ".." || part === "."))
    return false;
  // oxlint-disable-next-line no-control-regex -- control characters are exactly what is refused here
  if (/[\u0000-\u001f\u007f]/u.test(value)) return false;
  return (
    value === MEMORY_PAGES.main ||
    value === MEMORY_PAGES.log ||
    value === MEMORY_PAGES.shared ||
    /^notes\/[^/]+\.md$/u.test(value)
  );
}

/** A friendly name for a page, from its path: what the person sees instead of `notes/…`. */
export function memoryPageLabel(scope: MemoryHitScope, pagePath: string): string {
  if (pagePath === MEMORY_PAGES.main) return "Main memory";
  if (pagePath === MEMORY_PAGES.shared) return "Shared memory";
  if (pagePath === MEMORY_PAGES.log) return "Work log";
  if (pagePath.startsWith("notes/")) return `Note · ${pagePath.slice("notes/".length).replace(/\.md$/u, "")}`;
  return scope === "shared" ? "Shared memory" : pagePath;
}
