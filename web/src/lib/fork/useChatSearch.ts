// fork: runs the shared chat search (chatSearch.ts) for a typed query, for the All chats page. Messages and files are
// asked at once; whichever answers first shows first, and an answer to an older query is dropped.
import { useCallback, useEffect, useRef, useState } from "react";
import { t3 } from "../t3";
import {
  foldHits,
  searchFiles,
  searchMessages,
  searchQuery,
  type ChatHit,
  type FileHit,
  type SearchCall,
  type SearchFailure,
  type SearchWorkspace,
} from "./chatSearch";

/** The browser's way to T3, in the shape the search source takes. */
export const t3Search: SearchCall = (tag, payload, options) => t3.call(tag, payload, options);

export type ChatSearch = {
  /** The query being searched (trimmed), or null while the box holds too little. */
  query: string | null;
  hits: ChatHit[];
  files: FileHit[];
  failures: SearchFailure[];
  /** Some source hasn't answered yet. */
  loading: boolean;
  retry: () => void;
};

const DEBOUNCE_MS = 250;

export function useChatSearch(text: string, workspaces: readonly SearchWorkspace[]): ChatSearch {
  const query = searchQuery(text);
  const [state, setState] = useState<Omit<ChatSearch, "query" | "retry">>({ hits: [], files: [], failures: [], loading: false });
  const [attempt, setAttempt] = useState(0);
  // The bots' folders as text: a new bots object with the same folders must not search again.
  const folders = JSON.stringify(workspaces.map((bot) => [bot.slug, bot.name, bot.workspaceRoot]));
  const latest = useRef(workspaces);
  latest.current = workspaces;

  useEffect(() => {
    if (!query) {
      setState({ hits: [], files: [], failures: [], loading: false });
      return;
    }
    let current = true;
    setState((was) => ({ ...was, loading: true, failures: [] }));
    const timer = window.setTimeout(() => {
      let pending = 2;
      const failures: SearchFailure[] = [];
      const settle = () => {
        if (--pending === 0 && current) setState((was) => ({ ...was, loading: false }));
      };
      void searchMessages(t3Search, query).then(({ matches, failures: failed }) => {
        if (!current) return;
        failures.push(...failed);
        setState((was) => ({ ...was, hits: foldHits(matches), failures: [...failures] }));
        settle();
      });
      void searchFiles(t3Search, latest.current, query).then(({ files, failures: failed }) => {
        if (!current) return;
        failures.push(...failed);
        setState((was) => ({ ...was, files, failures: [...failures] }));
        settle();
      });
    }, DEBOUNCE_MS);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [query, folders, attempt]);

  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  return { query, ...state, retry };
}
