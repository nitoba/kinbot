// The hooks that tell a surface whether a bot is paused, by the owner or by its spending limit. One question, one answer: a face, a
// row and a header never keep a copy of their own.
import { useSyncExternalStore } from "react";
import { pauseLine } from "./pause";
import { usePauses } from "./pauseStore";
import { pausedLine } from "./spend";
import { useBudgetPausedBot } from "./spendHooks";

/** "Tomorrow, 8:00" turns into "today, 8:00" by itself. */
const minute = (listen: () => void) => {
  const timer = setInterval(listen, 30_000);
  return () => clearInterval(timer);
};
export const useMinute = () => useSyncExternalStore(minute, () => Math.floor(Date.now() / 60_000)) * 60_000;

export const usePauseOf = (slug: string | null | undefined) => usePauses((s) => (slug ? s.bots[slug] : undefined));

/** The line of a bot that is held: the pause before the spending limit, since only the pause has an end to say. */
export function useHeldLine(slug: string | null | undefined): { text: string; tone: "waiting" } | null {
  const now = useMinute();
  const pause = usePauseOf(slug);
  const cap = useBudgetPausedBot(slug);
  return pauseLine(pause, now) ?? pausedLine(cap);
}
