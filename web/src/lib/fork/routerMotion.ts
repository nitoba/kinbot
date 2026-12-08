// fork (#125): the router is invisible; only its effect moves (`16 · Router · Motion`). While it decides, the presence bar's
// faces glance at the new message (no text). When it has chosen, the chosen bot perks up and starts its working animation,
// and the others settle. When it chose nobody ("thanks"), nobody moves but a small shrug. The phase is derived from the
// room's own turn (a running turn with no member started yet, in a room on the router, naming nobody): the router adds no
// state of its own to the conversation.
import { useEffect, useRef, useState } from "react";
import { isPicking, type Responder } from "./router";

export type PickPhase = "picking" | "chosen" | "nobody" | null;

type Turn = { id: string; status: string; text: string; mentions: string[]; runs: readonly { slug: string }[] };

export const CHOSEN_MS = 600;
export const SHRUG_MS = 700;

/** The phase and, once chosen, who was chosen. */
export function usePickPhase(input: {
  responder: Responder | string;
  turn: Turn | null | undefined;
  names: readonly string[];
}): { phase: PickPhase; chosen: readonly string[] } {
  const picking = isPicking({ responder: input.responder as Responder, turn: input.turn, names: input.names });
  const [after, setAfter] = useState<{ phase: "chosen" | "nobody"; chosen: string[]; turn: string } | null>(null);
  const was = useRef<{ turn: string } | null>(null);
  const turn = input.turn;
  useEffect(() => {
    if (picking && turn) {
      was.current = { turn: turn.id };
      return;
    }
    const mine = was.current;
    if (!mine || !turn || turn.id !== mine.turn) {
      if (!picking) was.current = null;
      return;
    }
    // The turn left the picking state: a member started (chosen), or it ended with nobody.
    was.current = null;
    const phase = turn.runs.length > 0 ? "chosen" : "nobody";
    setAfter({ phase, chosen: turn.runs.map((run) => run.slug), turn: turn.id });
    const timer = window.setTimeout(() => setAfter(null), phase === "chosen" ? CHOSEN_MS : SHRUG_MS);
    return () => window.clearTimeout(timer);
  }, [picking, turn]);
  if (picking) return { phase: "picking", chosen: [] };
  return after ? { phase: after.phase, chosen: after.chosen } : { phase: null, chosen: [] };
}
