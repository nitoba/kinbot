// fork: runs the shared chat search (chatSearch.ts) for a typed query, for the All chats page. Messages and files are
// asked at once; whichever answers first shows first, and an answer to an older query is dropped.
import { useCallback, useEffect, useState } from "react";
import { useApp } from "../../store";
import { t3 } from "../t3";
import {
  foldHits,
  roomThreadsOf,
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
/** What has come back so far, and for which search (query, bots and attempt) it came. Anything else is stale. */
type Answers = { key: string; hits: ChatHit[]; files: FileHit[]; failures: SearchFailure[]; pending: number };
const NONE: Answers = { key: "", hits: [], files: [], failures: [], pending: 0 };

export function useChatSearch(text: string, workspaces: readonly SearchWorkspace[]): ChatSearch {
  const query = searchQuery(text);
  const [answers, setAnswers] = useState<Answers>(NONE);
  const [attempt, setAttempt] = useState(0);
  // The bots' folders as text: a new bots object with the same folders must not search again.
  const folders = JSON.stringify(workspaces.map((bot) => [bot.slug, bot.name, bot.workspaceRoot]));
  const key = `${attempt}\n${folders}\n${query}`;

  useEffect(() => {
    if (!query) return;
    let current = true;
    const bots = (JSON.parse(folders) as [string, string, string][]).map(([slug, name, workspaceRoot]) => ({
      slug,
      name,
      workspaceRoot,
    }));
    const arrive = (patch: (was: Answers) => Partial<Answers>) =>
      current &&
      setAnswers((was) => {
        const base = was.key === key ? was : { ...NONE, key, pending: 2 };
        const next = { ...base, ...patch(base) };
        return { ...next, pending: base.pending - 1 };
      });
    const timer = window.setTimeout(() => {
      void searchMessages(t3Search, query, roomThreadsOf(useApp.getState().rooms)).then(({ matches, failures }) =>
        arrive((was) => ({ hits: foldHits(matches), failures: [...was.failures, ...failures] })),
      );
      void searchFiles(t3Search, bots, query).then(({ files, failures }) =>
        arrive((was) => ({ files, failures: [...was.failures, ...failures] })),
      );
    }, DEBOUNCE_MS);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [query, folders, key]);

  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  const fresh = answers.key === key;
  return {
    query,
    hits: fresh ? answers.hits : [],
    files: fresh ? answers.files : [],
    failures: fresh ? answers.failures : [],
    loading: !!query && !(fresh && answers.pending === 0),
    retry,
  };
}
