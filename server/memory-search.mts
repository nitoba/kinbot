// Search and read over one bot's memory (issue #112), the one door the bot tools and the Memory tab both use. The bot is
// never an argument: the caller says which bot is asking (the gateway took it from the bearer or the route), and the question
// goes out with THAT bot's own key, over its own project and `shared` only. There is no way here to name another project,
// a workspace, `_global` or `global=true`; and the key itself can read nothing else (the store refuses), so a bug in this file
// still can't reach another bot.
import {
  MEMORY_QUERY_MAX,
  isMemoryPagePath,
  type MemoryHit,
  type MemoryHitScope,
  type MemoryPage,
  type MemorySearchResult,
  type MemorySearchStatus,
  type MemorySnippetPart,
} from "../shared/memory.mts";
import { MemoryError, type RawHit } from "./memory-client.mts";
import { SHARED_PROJECT, botProject, type MemoryStore } from "./memory-store.mts";

const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** A refusal the caller can show as is (a 400), never a crash. */
export class MemoryQueryError extends Error {
  status = 400;
}

/** Plain words in, an FTS expression out: every word quoted, so punctuation and operators in a question can't break it. */
export function ftsTerms(query: string): string[] {
  return [...new Set(query.normalize("NFC").match(/[\p{L}\p{N}][\p{L}\p{N}_'’-]*/gu) ?? [])]
    .map((word) => word.replace(/['’-]+$/u, ""))
    .filter(Boolean)
    .slice(0, 12);
}
const quoted = (terms: string[]) => terms.map((term) => `"${term.replaceAll('"', "")}"`);

/** A piece of a Markdown snippet as a line of words: no heading or bullet marks, no tags, one line. */
const plain = (piece: string) =>
  piece
    .replace(/<[^>]*>/gu, "")
    .replace(/^[ \t]*(?:#{1,6}|[-*+]|\d+\.)[ \t]+/gmu, "")
    .replace(/\s*\n\s*/gu, " ")
    .replace(/[ \t]{2,}/gu, " ");

/**
 * The page's own title line leaves the snippet (the result already names the page, so "Invoices Invoices go out" read as a
 * stutter), unless it is where the match is, or all there is.
 */
function withoutTitle(snippet: string): string {
  const rest = snippet.replace(/^\s*#{1,6}[ \t]+[^\n]*(?:\n|$)\s*/u, "");
  if (!rest.trim()) return snippet;
  return snippet.includes("<mark>") && !rest.includes("<mark>") ? snippet : rest;
}

/** `<mark>` markers in a snippet become parts: no markup from the store ever reaches the page. */
export function snippetParts(raw: string): MemorySnippetPart[] {
  const snippet = withoutTitle(raw);
  const parts: MemorySnippetPart[] = [];
  let inside = false;
  for (const piece of snippet.split(/(<mark>|<\/mark>)/u)) {
    if (piece === "<mark>") inside = true;
    else if (piece === "</mark>") inside = false;
    else if (piece) parts.push({ text: plain(piece), hit: inside });
  }
  return parts.slice(0, 40);
}

const scopeOf = (project: string): MemoryHitScope => (project === SHARED_PROJECT ? "shared" : "bot");

export function createMemorySearch({
  store,
  sharedFor = () => true,
}: {
  store: MemoryStore;
  /** (#306) Whether the searchable shared memory (the first organization's) is the bot's organization's. */
  sharedFor?: (slug: string) => boolean;
}) {
  async function unavailable(query: string): Promise<MemorySearchResult> {
    const status = await store.status();
    return { available: false, status, query, hits: [] };
  }

  async function keyFor(slug: string): Promise<string | null> {
    if (!SLUG.test(slug) || !store.ready()) return null;
    return store.tokenFor(slug);
  }

  async function search(
    slug: string,
    rawQuery: unknown,
    { scope = "all", limit = 10 }: { scope?: "all" | MemoryHitScope; limit?: number } = {},
  ): Promise<MemorySearchResult> {
    if (typeof rawQuery !== "string") throw new MemoryQueryError("Say what to look for.");
    const query = rawQuery.trim();
    if (!query) throw new MemoryQueryError("Say what to look for.");
    if (query.length > MEMORY_QUERY_MAX)
      throw new MemoryQueryError(`Keep the question under ${MEMORY_QUERY_MAX} characters.`);
    const terms = ftsTerms(query);
    if (!terms.length) throw new MemoryQueryError("Use some words to look for.");
    const token = await keyFor(slug);
    if (!token || !(await store.alive())) return unavailable(query);
    // (#306) The searchable shared memory is the first organization's: a bot of another doesn't search it.
    const shared = sharedFor(slug);
    if (scope === "shared" && !shared) return { available: true, status: await store.status(), query, hits: [] };
    const projects =
      scope === "shared"
        ? [SHARED_PROJECT]
        : scope === "bot" || !shared
          ? [botProject(slug)]
          : [botProject(slug), SHARED_PROJECT];
    const size = Math.max(1, Math.min(25, Math.trunc(limit) || 10));
    let raw: RawHit[];
    try {
      raw = await store.client.search(token, { q: quoted(terms).join(" "), projects, limit: size });
      // Every word at once is the precise question; when nothing has them all, any of them is the useful one.
      if (!raw.length && terms.length > 1) {
        const loose = terms.filter((term) => [...term].length > 2);
        if (loose.length)
          raw = await store.client.search(token, { q: quoted(loose).join(" OR "), projects, limit: size });
      }
    } catch (error) {
      if (error instanceof MemoryError && error.status === 0) return unavailable(query); // the store isn't answering
      throw error;
    }
    const allowed = new Set(projects);
    const hits: MemoryHit[] = raw
      .filter((hit) => allowed.has(hit.project) && isMemoryPagePath(hit.path)) // belt and braces: the key can't read others, and nothing else is shown
      .map((hit) => ({
        scope: scopeOf(hit.project),
        path: hit.path,
        title: hit.title || hit.path,
        snippet: snippetParts(hit.snippet),
      }));
    return { available: true, status: await store.status(), query, hits };
  }

  /** One page; null when there is none, or (but for `answered`, which throws) when the store doesn't answer. */
  async function read(
    slug: string,
    scope: unknown,
    pagePath: unknown,
    { answered = false }: { answered?: boolean } = {},
  ): Promise<MemoryPage | null> {
    const silent = () => {
      if (answered) throw new MemoryError("Memory search isn't answering.", 0);
      return null;
    };
    if (scope !== "bot" && scope !== "shared") throw new MemoryQueryError("Which memory: yours, or the shared one?");
    if (!isMemoryPagePath(pagePath)) throw new MemoryQueryError("That isn't a memory page. Use a path from a search.");
    if (scope === "shared" && !sharedFor(slug)) return null;
    const token = await keyFor(slug);
    if (!token || !(await store.alive())) return silent();
    try {
      const page = await store.client.readPage(token, scope === "shared" ? SHARED_PROJECT : botProject(slug), pagePath);
      return { scope, path: pagePath, title: page.title || pagePath, body: String(page.body_markdown ?? "") };
    } catch (error) {
      if (error instanceof MemoryError && error.status === 404) return null;
      if (error instanceof MemoryError && error.status === 0) return silent();
      throw error;
    }
  }

  return { search, read, status: (): Promise<MemorySearchStatus> => store.status() };
}

export type MemorySearch = ReturnType<typeof createMemorySearch>;
