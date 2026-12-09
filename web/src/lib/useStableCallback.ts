import { useCallback, useLayoutEffect, useRef } from "react";

/** A function whose identity never changes and which always runs the latest one given: for props of memoized rows. */
export function useStableCallback<Args extends unknown[], Result>(
  fn: (...args: Args) => Result,
): (...args: Args) => Result {
  const latest = useRef(fn);
  useLayoutEffect(() => {
    latest.current = fn;
  });
  return useCallback((...args: Args) => latest.current(...args), []);
}
