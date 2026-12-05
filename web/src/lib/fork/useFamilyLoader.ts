// fork: keeps each wanted root's thread family loaded (the Needs you page and the work overview read them). The loader
// is made inside the effect, so every setup, including the one React replays after a cleanup, gets a live one: a
// loader that was stopped by a cleanup is never reused.
import { useEffect, useRef } from "react";
import { createFamilyLoader } from "./needsYou";

/**
 * `load` must be a stable function (a module-level one). `open` is whether the T3 connection is up: a drop forgets what
 * was loaded, so the next connection loads it all again. `familyIds` is the wanted roots, one per line. `delay` (a
 * stable function) is the wait after a root's n-th failure in a row; tests pass a short one.
 */
export function useFamilyLoader(
  load: (id: string) => Promise<boolean>,
  open: boolean,
  familyIds: string,
  delay?: (failures: number) => number,
) {
  const loader = useRef<ReturnType<typeof createFamilyLoader> | null>(null);
  /** What the loader should be keeping loaded now; a retry reads it when its timer fires. */
  const wanted = useRef({ open: false, ids: [] as string[] });
  useEffect(() => {
    const mine = createFamilyLoader({
      load,
      retry: () => {
        if (wanted.current.open) mine.sync(wanted.current.ids);
      },
      delay,
    });
    loader.current = mine;
    return () => {
      mine.stop();
      if (loader.current === mine) loader.current = null;
    };
  }, [load, delay]);
  // Declared after the effect above, so on every setup the loader exists before it syncs.
  useEffect(() => {
    wanted.current = { open, ids: familyIds ? familyIds.split("\n") : [] };
    if (open) loader.current?.sync(wanted.current.ids);
    else loader.current?.reset();
  }, [open, familyIds]);
}
