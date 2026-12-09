// fork (#120): the Store tab's search. What is typed waits 350 ms before it is asked (skills.sh limits by IP, and the gateway
// caches), a newer search cancels the older one, and what came back last stays on screen while the next loads, so the grid
// reflows with a cross-fade and never jumps to empty.
import { useCallback, useEffect, useRef, useState } from "react";
import { failureOf, searchStore, type Hit, type SearchOutcome, type StoreFailure } from "./skillsStore";

export const SEARCH_DEBOUNCE_MS = 350;

export type Search = {
  /** `loading` has nothing to show yet; `ready` shows `hits`; `failed` has nothing saved and says why. */
  status: "loading" | "ready" | "failed";
  hits: Hit[];
  stale: SearchOutcome["stale"];
  failure: StoreFailure | null;
  /** True while a newer answer is on its way and the grid still shows the older one. */
  refreshing: boolean;
  retry: () => void;
};

const keyOf = (query: string, tab: string, category: string, attempt: number) =>
  `${query.trim()}|${tab}|${category}|${attempt}`;

export function useSkillsSearch(query: string, tab: "popular" | "official", category: string): Search {
  const [answer, setAnswer] = useState<{ key: string; state: Omit<Search, "retry" | "refreshing"> } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const first = useRef(true);
  useEffect(() => {
    const controller = new AbortController();
    // The first look is not delayed: nothing was typed.
    const wait = first.current || query.trim() === "" ? 0 : SEARCH_DEBOUNCE_MS;
    first.current = false;
    const timer = window.setTimeout(() => {
      searchStore({ q: query.trim(), tab, category }, controller.signal).then(
        (outcome) => {
          if (!controller.signal.aborted)
            setAnswer({
              key: keyOf(query, tab, category, attempt),
              state: { status: "ready", hits: outcome.hits, stale: outcome.stale, failure: null },
            });
        },
        (error) => {
          if (!controller.signal.aborted)
            setAnswer({
              key: keyOf(query, tab, category, attempt),
              state: { status: "failed", hits: [], stale: null, failure: failureOf(error) },
            });
        },
      );
    }, wait);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, tab, category, attempt]);
  const retry = useCallback(() => {
    setAnswer(null);
    setAttempt((n) => n + 1);
  }, []);
  // What came back last stays up while the next search is out: `refreshing` is "the answer is for another search".
  const state = answer?.state ?? { status: "loading" as const, hits: [], stale: null, failure: null };
  return { ...state, refreshing: answer !== null && answer.key !== keyOf(query, tab, category, attempt), retry };
}
