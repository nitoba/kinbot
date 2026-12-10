// The routes behind the Memory tab's search (issue #112). The caller has already checked the user is signed in.
//   GET /api/memory/status                                   -> MemorySearchStatus
//   GET /api/bots/:slug/memory/search?q=…&scope=all|bot|shared -> MemorySearchResult
//   GET /api/bots/:slug/memory/page?scope=bot|shared&path=…   -> MemoryPage (404 when the page isn't there)
// Read-only, and the bot is the one in the URL: a question goes out with that bot's key, so the answer is its own memory and
// the shared one, as for the bot itself. Nothing here exposes the store's address, a key or another bot.
import type { ServerResponse } from "node:http";
import type { MemoryHitScope, MemorySearchResult } from "../shared/memory.mts";
import { MemoryQueryError, type MemorySearch } from "./memory-search.mts";
import { createRouter, type SendFn } from "./routes/router.mts";

export function createMemoryRoutes({
  search,
  botExists,
  send,
  mask = (value) => value,
  maskSnippet = (text) => text,
}: {
  search: MemorySearch;
  botExists: (slug: string) => Promise<boolean>;
  send: SendFn;
  /** (#180) What a hit or a page may show: a secret a bot wrote in its memory comes out as a mark. */
  mask?: <T>(value: T) => T;
  /** The same for a hit's snippet, which may be cut inside a secret. */
  maskSnippet?: (text: string) => string;
}) {
  /** A snippet comes in pieces around the words that were found, which can split a secret: it is masked whole, or left as it is. */
  const maskHits = (result: MemorySearchResult): MemorySearchResult =>
    mask({
      ...result,
      hits: result.hits.map((hit) => {
        const text = hit.snippet.map((part) => part.text).join("");
        const masked = maskSnippet(text);
        return masked === text ? hit : { ...hit, snippet: [{ text: masked, hit: false }] };
      }),
    });
  const router = createRouter();
  const noStore = { "cache-control": "no-store" };
  const fail = (res: ServerResponse, error: unknown) => {
    if (error instanceof MemoryQueryError) return send(res, 400, { error: error.message }, noStore);
    return send(res, 502, { error: "Memory search couldn't answer." }, noStore);
  };

  router.get("/api/memory/status", async ({ res }) => send(res, 200, await search.status(), noStore));

  router.get(/^\/api\/bots\/([^/]+)\/memory\/search$/u, async ({ res, url, match }) => {
    const slug = decodeURIComponent(match![1]);
    if (!(await botExists(slug))) return send(res, 404, { error: "No such bot." }, noStore);
    const scopeParam = url.searchParams.get("scope");
    const scope: "all" | MemoryHitScope = scopeParam === "bot" || scopeParam === "shared" ? scopeParam : "all";
    try {
      return send(res, 200, maskHits(await search.search(slug, url.searchParams.get("q") ?? "", { scope })), noStore);
    } catch (error) {
      return fail(res, error);
    }
  });

  router.get(/^\/api\/bots\/([^/]+)\/memory\/page$/u, async ({ res, url, match }) => {
    const slug = decodeURIComponent(match![1]);
    if (!(await botExists(slug))) return send(res, 404, { error: "No such bot." }, noStore);
    try {
      const page = await search.read(slug, url.searchParams.get("scope"), url.searchParams.get("path"));
      return page
        ? send(res, 200, mask(page), noStore)
        : send(res, 404, { error: "That page isn't in memory." }, noStore);
    } catch (error) {
      return fail(res, error);
    }
  });

  return router;
}
