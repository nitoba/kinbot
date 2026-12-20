// The link to the spend gate (organizations stage 3). The team's usage and limits are another piece of work (`spend-gate.mts`, which
// exposes `spendGate.allows(attribution)`); a person's private-chat turn asks it here before it runs and is refused when a limit is
// reached. A room's turns are not gated through this link: the usage-and-limits work gates them itself, in the rooms' own routes.
// The two pieces are merged in either order: this finds the gate when its file is there, and without it nothing is limited, which is
// how an install behaved before limits existed. A gate that is there but throws refuses (the caller says so plainly): a limit that
// can't be checked is not a limit that was passed.
import type { SpendAnswer, TurnAttribution } from "../shared/room-people.mts";

export type SpendAllows = (attribution: TurnAttribution) => SpendAnswer;
const OPEN: SpendAllows = () => ({ ok: true });

/** What a module that has the gate exports: `spendGate.allows`. Anything else is no gate. */
const gateOf = (module: unknown): SpendAllows | null => {
  const found = (module as { spendGate?: { allows?: unknown } } | null)?.spendGate;
  return typeof found?.allows === "function" ? (attribution) => (found.allows as SpendAllows)(attribution) : null;
};

/** The gate when `spend-gate.mts` is part of this version; else one that lets every turn through. A gate that throws throws to the caller (said once here). */
export async function loadSpendGate(
  log: (line: string) => void = () => {},
  specifier: string = new URL("./spend-gate.mts", import.meta.url).href,
): Promise<SpendAllows> {
  const gate = gateOf(await import(/* @vite-ignore */ specifier).catch(() => null));
  if (!gate) return OPEN;
  let told = false;
  return (attribution) => {
    try {
      return gate(attribution);
    } catch (error) {
      if (!told) log(`spend gate: ${(error as Error).message}`);
      told = true;
      throw error;
    }
  };
}
