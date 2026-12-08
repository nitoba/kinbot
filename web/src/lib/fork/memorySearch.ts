// fork (#112): the Memory tab's search, as the app asks the gateway for it. Read-only: the gateway copies the bot's memory
// files into its own searchable store and answers for the one bot in the URL (FORK.md, "Memory search"). The page never
// sees the store, its address or a key, and a hit carries no markup, only parts to draw.
import type {
  MemoryHitScope,
  MemoryPage,
  MemorySearchResult,
  MemorySearchStatus,
} from "../../../../shared/fork-memory.mts";
import { apiRequest } from "../api";

export type {
  MemoryHit,
  MemoryHitScope,
  MemoryPage,
  MemorySearchResult,
  MemorySearchStatus,
} from "../../../../shared/fork-memory.mts";
export type MemorySearchScope = "all" | MemoryHitScope;

export const memorySearchApi = {
  status: () => apiRequest<MemorySearchStatus>("/api/memory/status"),
  search: (slug: string, query: string, scope: MemorySearchScope) =>
    apiRequest<MemorySearchResult>(
      `/api/bots/${encodeURIComponent(slug)}/memory/search?q=${encodeURIComponent(query)}&scope=${scope}`,
    ),
  page: (slug: string, scope: MemoryHitScope, path: string) =>
    apiRequest<MemoryPage>(
      `/api/bots/${encodeURIComponent(slug)}/memory/page?scope=${scope}&path=${encodeURIComponent(path)}`,
    ),
};

/** What to say while search can't answer: null when it can. Plain words, never the name of what runs underneath. */
export function unavailableNote(status: MemorySearchStatus | null): { text: string; live: boolean } | null {
  if (!status) return null;
  switch (status.state) {
    case "ready":
      return status.imported === false ? { text: "Getting everything ready to search…", live: true } : null;
    case "starting":
    case "installing":
      return { text: "Getting search ready…", live: true };
    case "off":
    case "not-installed":
      return {
        text: "Search isn't available right now. Your bots still read their memory files as before.",
        live: false,
      };
    default:
      return { text: "Search stopped for now. Your bots still read their memory files as before.", live: false };
  }
}
